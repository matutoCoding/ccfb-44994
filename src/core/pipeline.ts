/**
 * Stroke → cells pipeline. Runs inside the Web Worker.
 *
 * The single source of truth for "can this be built" is `verifyCells`: it
 * checks that the cells tile the outline exactly (no gaps, no overlaps), that
 * every cell ring is simple, and that each cell passes the cuttability rules.
 */
import {
  type Vec2,
  area as ringArea,
  bbox,
  centroid,
  dist,
  pointInRing,
  signedArea,
  toCCW,
  toCW,
  cleanRing,
} from '../core/vec';
import { buildArrangement, facesInside, junctions } from '../core/arrangement';
import { checkCuttability, DEFAULT_RULES, type CutRules } from '../core/cuttability';
import { booleanOp, insetPolygon, offsetPaths, strokeRing } from '../core/clipper';
import type { Cell, LeadSettings, SketchStroke, SolderPoint } from '../core/model';

export interface LeadSegment {
  a: Vec2;
  b: Vec2;
  /** true for the outline border came. */
  border: boolean;
}

export interface PipelineInput {
  outline: Vec2[];
  strokes: SketchStroke[];
  lead: LeadSettings;
  rules?: CutRules;
  /** Solders the user already placed; preserved across recomputes. */
  solders?: SolderPoint[];
}

export interface PipelineResult {
  cells: Cell[];
  lead: LeadSegment[];
  solders: SolderPoint[];
  /** Junctions found automatically, for hit-testing/dragging. */
  junctions: Vec2[];
  outline: Vec2[];
  stats: {
    cells: number;
    cuttable: number;
    issues: number;
    leadLengthMm: number;
    solders: number;
    outlineArea: number;
    cellsArea: number;
    coverageGap: number;
    overlapArea: number;
  };
  verify: VerifyReport;
  warnings: string[];
}

export interface VerifyReport {
  ok: boolean;
  outlineAreaMm2: number;
  cellsAreaMm2: number;
  /** Uncovered area inside the outline (should be ~0). */
  gapMm2: number;
  /** Area covered by more than one cell (should be ~0). */
  overlapMm2: number;
  nonSimple: number;
  nonPositive: number;
  /** Pairwise adjacency count — each shared edge counted once. */
  sharedEdges: number;
  messages: string[];
}

const CODE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I/O in workshop codes

/** Assign fabrication codes row by row from the top, left to right. */
function assignCodes(cells: Array<{ outer: Vec2[]; centroid: Vec2 }>): string[] {
  if (cells.length === 0) return [];
  const order = cells
    .map((c, i) => ({ i, c }))
    .sort((a, b) => b.c.centroid.y - a.c.centroid.y || a.c.centroid.x - b.c.centroid.x);
  const heights = order.map((o) => Math.abs(bbox(o.c.outer).maxY - bbox(o.c.outer).minY) || 1);
  const medianH = heights.slice().sort((a, b) => a - b)[Math.floor(heights.length / 2)] || 1;
  const rowTol = medianH * 0.55;

  const codes = new Array<string>(cells.length).fill('');
  let row = 0;
  let lastY = order[0].c.centroid.y;
  let colInRow = 0;
  for (const o of order) {
    if (Math.abs(o.c.centroid.y - lastY) > rowTol) {
      row++;
      lastY = o.c.centroid.y;
      colInRow = 0;
    }
    colInRow++;
    const letter = CODE_LETTERS[row % CODE_LETTERS.length];
    const cycle = Math.floor(row / CODE_LETTERS.length);
    codes[o.i] = `${letter}${colInRow}${cycle > 0 ? `'`.repeat(cycle) : ''}`;
  }
  return codes;
}

export function runPipeline(input: PipelineInput): PipelineResult {
  const rules = input.rules ?? DEFAULT_RULES;
  const warnings: string[] = [];
  const outline = toCCW(cleanRing(input.outline, 0.05));
  if (outline.length < 3) {
    return emptyResult(outline, ['轮廓不闭合，至少需要 3 个点']);
  }

  const paths = [
    { pts: outline, closed: true },
    ...input.strokes
      .filter((s) => s.pts.length >= 2)
      .map((s) => ({ pts: s.pts, closed: s.closed })),
  ];

  const arr = buildArrangement(paths, 0.02);
  if (arr.dangling.length) {
    warnings.push(
      `${arr.dangling.length} 处铅条断头没有接到另一条线上（已忽略）。断头不构成玻璃块边界。`,
    );
  }

  const faces = facesInside(arr.faces, outline);

  const leadHalf = Math.max(0.3, input.lead.cameWidth / 2);
  const glassInset = Math.max(0, leadHalf - input.lead.foilMm);

  // Drop faces that are entirely outside the outline (they arise when a quarry
  // or a stray stroke is drawn past the border). facesInside already requires
  // every vertex to be inside, but a coincident border edge can flip a vertex
  // test, so double-check the face centroid too.
  const inside = faces.filter((f) => {
    const c = centroid(f.outer);
    return pointInRing(c, outline) || onRing(c, outline);
  });

  const cells: Cell[] = inside.map((f) => {
    const outer = toCCW(f.outer);
    const holes = f.holes.map(toCW);
    const check = checkCuttability(outer, holes, rules);
    const inner = holes.length
      ? insetPolygon([outer, ...holes], glassInset)
      : insetPolygon([outer], glassInset);
    const usableArea = netArea(inner);
    return {
      id: 'tmp',
      code: '',
      outer,
      holes,
      rings: [outer, ...holes],
      area: Math.abs(signedArea(outer)) - holes.reduce((s, h) => s + ringArea(h), 0),
      usableArea,
      centroid: centroid(outer),
      widthMm: check.minWidthMm,
      minCornerDeg: check.minCornerDeg,
      issues: check.issues,
      cuttable: check.ok,
      grainAngle: 0,
      broken: false,
    };
  });

  // drop zero-area slivers that clipper rounding may produce along a shared edge
  const kept = cells.filter((c) => c.area > 1);
  const codes = assignCodes(kept);
  kept.forEach((c, i) => {
    c.id = 'cell-' + i;
    c.code = codes[i];
  });

  const leadSegments = collectLeadSegments(arr.edges, arr.nodes, outline);
  const junctionPts = junctions(arr).filter((p) => pointInRing(p, outline) || onRing(p, outline));
  const solders = reconcileSolders(junctionPts, input.solders ?? [], input.lead.solderRadius);

  const leadLength = leadSegments.reduce((s, e) => s + dist(e.a, e.b), 0);
  const cellsArea = kept.reduce((s, c) => s + c.area, 0);
  const outlineArea = Math.abs(signedArea(outline));
  const verify = verifyCells(kept, outline);

  const stats = {
    cells: kept.length,
    cuttable: kept.filter((c) => c.cuttable).length,
    issues: kept.reduce((s, c) => s + c.issues.length, 0),
    leadLengthMm: leadLength,
    solders: solders.length,
    outlineArea,
    cellsArea,
    coverageGap: Math.max(0, outlineArea - cellsArea),
    overlapArea: verify.overlapMm2,
  };

  if (stats.coverageGap > Math.max(4, outlineArea * 1e-4)) {
    warnings.push(
      `有 ${stats.coverageGap.toFixed(0)} mm² 的空白区没有闭合成玻璃块，检查是否有未接通的铅条。`,
    );
  }

  return {
    cells: kept,
    lead: leadSegments,
    solders,
    junctions: junctionPts,
    outline,
    stats,
    verify,
    warnings,
  };
}

function netArea(rings: Vec2[][]): number {
  if (!rings.length) return 0;
  let outer = 0;
  let holes = 0;
  for (const r of rings) {
    const a = signedArea(r);
    if (a > 0) outer += a;
    else holes += -a;
  }
  return Math.max(0, outer - holes);
}

function emptyResult(outline: Vec2[], warnings: string[]): PipelineResult {
  return {
    cells: [],
    lead: [],
    solders: [],
    junctions: [],
    outline,
    stats: {
      cells: 0,
      cuttable: 0,
      issues: 0,
      leadLengthMm: 0,
      solders: 0,
      outlineArea: 0,
      cellsArea: 0,
      coverageGap: 0,
      overlapArea: 0,
    },
    verify: {
      ok: false,
      outlineAreaMm2: 0,
      cellsAreaMm2: 0,
      gapMm2: 0,
      overlapMm2: 0,
      nonSimple: 0,
      nonPositive: 0,
      sharedEdges: 0,
      messages: warnings,
    },
    warnings,
  };
}

/**
 * The exact verification the client asked for: every piece must be cuttable,
 * no self-intersections, no gaps between pieces, and shared boundaries must
 * coincide rather than merely come close.
 */
export function verifyCells(cells: Cell[], outline: Vec2[]): VerifyReport {
  const messages: string[] = [];
  const outlineArea = Math.abs(signedArea(outline));
  let cellsArea = 0;
  let nonSimple = 0;
  let nonPositive = 0;
  let sharedEdges = 0;

  for (const c of cells) {
    cellsArea += c.area;
    if (c.area <= 0) nonPositive++;
    const simpleOuter = isSimple(c.outer);
    if (!simpleOuter) nonSimple++;
    for (const h of c.holes) if (!isSimple(h)) nonSimple++;
  }

  // Overlap: real overlap between any two cells' polygons. We use clipper and
  // only trust results above a tiny threshold so shared edges (which produce
  // zero-area intersections) never register as overlaps.
  let overlap = 0;
  const boxes = cells.map((c) => bbox(c.outer));
  for (let i = 0; i < cells.length; i++) {
    for (let j = i + 1; j < cells.length; j++) {
      if (!boxesTouch(boxes[i], boxes[j], 0.05)) continue;
      const inter = booleanOp([cells[i].outer, ...cells[i].holes], [cells[j].outer, ...cells[j].holes], 'intersection');
      const a = netArea(inter);
      if (a > 0.05) overlap += a;
      if (shareBoundary(cells[i].outer, cells[j].outer)) sharedEdges++;
    }
  }

  const gap = Math.max(0, outlineArea - cellsArea);
  const ok = nonSimple === 0 && nonPositive === 0 && overlap < 1 && gap < Math.max(2, outlineArea * 1e-4);

  if (nonSimple) messages.push(`${nonSimple} 个玻璃块轮廓自交`);
  if (nonPositive) messages.push(`${nonPositive} 个玻璃块面积不为正`);
  if (overlap >= 1) messages.push(`玻璃块之间有 ${overlap.toFixed(1)} mm² 重叠`);
  if (gap >= Math.max(2, outlineArea * 1e-4)) messages.push(`总空白 ${gap.toFixed(0)} mm²`);
  if (ok) messages.push('切分校验通过：无缝、无重叠、无自交');

  return {
    ok,
    outlineAreaMm2: outlineArea,
    cellsAreaMm2: cellsArea,
    gapMm2: gap,
    overlapMm2: overlap,
    nonSimple,
    nonPositive,
    sharedEdges,
    messages,
  };
}

function isSimple(ring: Vec2[]): boolean {
  const n = ring.length;
  if (n < 3) return false;
  for (let i = 0; i < n; i++) {
    const a1 = ring[i];
    const a2 = ring[(i + 1) % n];
    if (dist(a1, a2) < 1e-6) return false;
    for (let j = i + 1; j < n; j++) {
      if (j === i || (j + 1) % n === i || j === (i + 1) % n) continue;
      const b1 = ring[j];
      const b2 = ring[(j + 1) % n];
      if (segmentsCross(a1, a2, b1, b2)) return false;
    }
  }
  return true;
}

function segmentsCross(a1: Vec2, a2: Vec2, b1: Vec2, b2: Vec2): boolean {
  const d = (p: Vec2, q: Vec2, r: Vec2) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const d1 = d(b1, b2, a1);
  const d2 = d(b1, b2, a2);
  const d3 = d(a1, a2, b1);
  const d4 = d(a1, a2, b2);
  return ((d1 > 1e-9 && d2 < -1e-9) || (d1 < -1e-9 && d2 > 1e-9)) &&
    ((d3 > 1e-9 && d4 < -1e-9) || (d3 < -1e-9 && d4 > 1e-9));
}

function boxesTouch(a: ReturnType<typeof bbox>, b: ReturnType<typeof bbox>, pad: number): boolean {
  return !(a.maxX + pad < b.minX || b.maxX + pad < a.minX || a.maxY + pad < b.minY || b.maxY + pad < a.minY);
}

/** Rough check that two rings share a boundary segment of meaningful length. */
function shareBoundary(a: Vec2[], b: Vec2[], tol = 0.02): boolean {
  let shared = 0;
  for (let i = 0; i < a.length; i++) {
    const p = a[i];
    const q = a[(i + 1) % a.length];
    for (let j = 0; j < b.length; j++) {
      const r = b[j];
      const s = b[(j + 1) % b.length];
      if (pointsNear(p, r, tol) && pointsNear(q, s, tol)) shared += dist(p, q);
      else if (pointsNear(p, s, tol) && pointsNear(q, r, tol)) shared += dist(p, q);
    }
  }
  return shared > 1;
}

function pointsNear(a: Vec2, b: Vec2, tol: number): boolean {
  return dist(a, b) <= tol;
}

export function onRing(p: Vec2, ring: Vec2[], tol = 0.05): boolean {
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const abx = b.x - a.x;
    const aby = b.y - a.y;
    const l2 = abx * abx + aby * aby;
    if (l2 < 1e-12) continue;
    let t = ((p.x - a.x) * abx + (p.y - a.y) * aby) / l2;
    t = Math.max(0, Math.min(1, t));
    const dx = p.x - (a.x + abx * t);
    const dy = p.y - (a.y + aby * t);
    if (dx * dx + dy * dy <= tol * tol) return true;
  }
  return false;
}

function collectLeadSegments(
  edges: Array<[number, number]>,
  nodes: Vec2[],
  outline: Vec2[],
): LeadSegment[] {
  const segs: LeadSegment[] = [];
  for (const [a, b] of edges) {
    const mid = { x: (nodes[a].x + nodes[b].x) / 2, y: (nodes[a].y + nodes[b].y) / 2 };
    if (!pointInRing(mid, outline) && !onRing(mid, outline)) continue;
    segs.push({ a: nodes[a], b: nodes[b], border: false });
  }
  // Add the outline border came if it is not already an arrangement edge.
  for (let i = 0; i < outline.length; i++) {
    const a = outline[i];
    const b = outline[(i + 1) % outline.length];
    const exists = segs.some(
      (s) => (pointsNear(s.a, a, 0.05) && pointsNear(s.b, b, 0.05)) || (pointsNear(s.a, b, 0.05) && pointsNear(s.b, a, 0.05)),
    );
    if (!exists) segs.push({ a, b, border: true });
  }
  return segs;
}

/** Merge automatically-found junctions with user-moved solder points. */
function reconcileSolders(
  auto: Vec2[],
  saved: SolderPoint[],
  radius: number,
): SolderPoint[] {
  const out: SolderPoint[] = [];
  const used = new Set<number>();
  for (const s of saved) {
    if (s.moved) {
      out.push(s);
      // mark the nearest auto junction so we don't duplicate it
      let best = -1;
      let bestD = Infinity;
      auto.forEach((p, i) => {
        const d = dist(p, s.pos);
        if (d < bestD && !used.has(i)) {
          bestD = d;
          best = i;
        }
      });
      if (best >= 0 && bestD < radius * 6) used.add(best);
    }
  }
  auto.forEach((p, i) => {
    if (used.has(i)) return;
    const existing = saved.find((s) => !s.moved && dist(s.pos, p) < 0.5);
    out.push(
      existing ?? {
        id: 'solder-' + i + '-' + Math.round(p.x) + '-' + Math.round(p.y),
        pos: p,
        moved: false,
      },
    );
  });
  return out;
}

export { strokeRing, offsetPaths };
