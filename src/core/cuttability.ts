/**
 * Cuttability ("能真切吗") checks for one glass cell.
 *
 * Real constraints from the workshop:
 *  - a leading knife cannot cut a corner sharper than ~30°, and a glass cutter
 *    running a score line needs a minimum radius: anything under ~8° is a
 *    cusp the glass will break along.
 *  - deeply re-entrant notches (internal corners) crack the sheet, so any
 *    re-entrant notch narrower than the cut-off tolerance is rejected.
 *  - a very narrow piece breaks when handled: every piece needs a minimum
 *    width (inscribed circle radius) and a minimum area.
 *  - a groove/peninsula narrower than the cutter cannot be followed.
 */
import {
  type Vec2,
  dist,
  signedArea,
  sub,
  cross,
  dot,
  isSimpleRing,
  pointInRing,
  area as ringArea,
} from './vec';

export type IssueCode =
  | 'self-intersect'
  | 'sharp-corner'
  | 'reentrant-notch'
  | 'min-neck'
  | 'min-width'
  | 'min-area'
  | 'hole-too-small'
  | 'duplicate-points';

export interface Issue {
  code: IssueCode;
  message: string;
  /** Where to draw the marker, in mm. */
  at?: Vec2;
  /** 0..1 severity for ranking; 1 = absolutely cannot cut. */
  severity: number;
  value?: number;
  limit?: number;
}

export interface CutRules {
  /** Minimum interior corner angle in degrees for a convex (outward) corner. */
  minConvexAngleDeg: number;
  /** Minimum interior angle for a re-entrant (reflex) corner. */
  minReflexAngleDeg: number;
  /** Minimum piece width (2 × inradius) in mm. */
  minWidthMm: number;
  /** Minimum usable glass area in mm². */
  minAreaMm2: number;
  /** Narrowest neck a cutter can follow, in mm. */
  minNeckMm: number;
  /** Tolerance: vertices closer than this are treated as one. */
  weldMm: number;
  /** A hole smaller than this cannot be cut out and must be drilled free-hand. */
  minHoleMm2: number;
}

export const DEFAULT_RULES: CutRules = {
  minConvexAngleDeg: 25,
  minReflexAngleDeg: 35,
  minWidthMm: 8,
  minAreaMm2: 120,
  minNeckMm: 4,
  weldMm: 0.3,
  minHoleMm2: 40,
};

/** Interior angle at vertex b of the polyline a-b-c, in degrees. */
function interiorAngleDeg(a: Vec2, b: Vec2, c: Vec2): number {
  const u = sub(a, b);
  const v = sub(c, b);
  const lu = Math.hypot(u.x, u.y);
  const lv = Math.hypot(v.x, v.y);
  if (lu < 1e-9 || lv < 1e-9) return 180;
  let cos = dot(u, v) / (lu * lv);
  cos = Math.max(-1, Math.min(1, cos));
  return (Math.acos(cos) * 180) / Math.PI;
}

/**
 * Classify each corner of a CCW ring as convex (outward, turns left) or reflex
 * (inward notch, turns right).
 */
function classifyCorners(ring: Vec2[]) {
  const n = ring.length;
  const out: Array<{ i: number; at: Vec2; angle: number; reflex: boolean }> = [];
  for (let i = 0; i < n; i++) {
    const a = ring[(i - 1 + n) % n];
    const b = ring[i];
    const c = ring[(i + 1) % n];
    const z = cross(sub(b, a), sub(c, b));
    out.push({ i, at: b, angle: interiorAngleDeg(a, b, c), reflex: z < 0 });
  }
  return out;
}

/**
 * Piece width = diameter of the largest inscribed circle. That is exactly what
 * matters in the workshop: a piece thinner than the cutter's comfortable
 * handling width snaps, no matter which direction it is thin in.
 *
 * Coarse-to-fine grid search: a full-resolution scan of a 300-piece window is
 * far too slow for a live drag, while a purely coarse scan under-reports thin
 * slivers. Three refinement passes converge on the true maximum to ~0.3 mm.
 */
export function minWidth(ring: Vec2[]): { width: number; at: Vec2 | null } {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of ring) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  const W = maxX - minX;
  const H = maxY - minY;
  if (W < 1e-6 || H < 1e-6) return { width: 0, at: ring[0] ?? null };

  let x0 = minX, y0 = minY, x1 = maxX, y1 = maxY;
  let bestR = 0;
  let bestP: Vec2 | null = null;
  let grid = 14;

  for (let pass = 0; pass < 3; pass++) {
    let passR = 0;
    let passP: Vec2 | null = null;
    const w = x1 - x0;
    const h = y1 - y0;
    for (let iy = 0; iy <= grid; iy++) {
      for (let ix = 0; ix <= grid; ix++) {
        const p = { x: x0 + (w * ix) / grid, y: y0 + (h * iy) / grid };
        if (!pointInRing(p, ring)) continue;
        const d = nearestEdgeDistance(p, ring);
        if (d > passR) {
          passR = d;
          passP = p;
        }
      }
    }
    if (passP && passR >= bestR) {
      bestR = passR;
      bestP = passP;
    }
    if (!bestP) break;
    // zoom to the 2×2 grid cell around the best sample
    const cw = w / grid;
    const ch = h / grid;
    x0 = Math.max(minX, bestP.x - cw);
    y0 = Math.max(minY, bestP.y - ch);
    x1 = Math.min(maxX, bestP.x + cw);
    y1 = Math.min(maxY, bestP.y + ch);
    grid = 10;
  }
  return { width: bestR * 2, at: bestP };
}


/**
 * Width of the notch mouth at a reflex corner: the shortest distance from the
 * corner's adjacent walls to the nearest *other* wall. A silent fail here (e.g.
 * a hairline slit) is exactly what ruins a sheet of glass.
 */
function gapAcrossReflex(ring: Vec2[], reflexIndex: number): number | null {
  const n = ring.length;
  const p = ring[reflexIndex];
  const prev = ring[(reflexIndex - 1 + n) % n];
  const next = ring[(reflexIndex + 1) % n];
  let best = Infinity;
  for (let i = 0; i < n; i++) {
    if (i === reflexIndex || (i + 1) % n === reflexIndex) continue;
    if (i === (reflexIndex - 1 + n) % n) continue;
    const a = ring[i];
    const b = ring[(i + 1) % n];
    // skip the two edges that meet at the corner
    if (a === prev || b === prev || a === next || b === next) continue;
    const d = pointSegmentDist(p, a, b);
    if (d < best) best = d;
  }
  return Number.isFinite(best) ? best : null;
}

function nearestEdgeDistance(p: Vec2, ring: Vec2[], skipEdge = -1): number {  let best = Infinity;
  for (let i = 0; i < ring.length; i++) {
    if (i === skipEdge) continue;
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    best = Math.min(best, pointSegmentDist(p, a, b));
  }
  return best;
}

function pointSegmentDist(p: Vec2, a: Vec2, b: Vec2): number {
  const ab = sub(b, a);
  const l2 = dot(ab, ab);
  const t = l2 > 1e-12 ? Math.max(0, Math.min(1, dot(sub(p, a), ab) / l2)) : 0;
  const q = { x: a.x + ab.x * t, y: a.y + ab.y * t };
  return dist(p, q);
}

export interface CutCheckResult {
  ok: boolean;
  issues: Issue[];
  minWidthMm: number;
  minCornerDeg: number;
  areaMm2: number;
}

/** Validate one cell (outer ring CCW + CW holes) against the cut rules. */
export function checkCuttability(
  outer: Vec2[],
  holes: Vec2[][],
  rules: CutRules = DEFAULT_RULES,
): CutCheckResult {
  const issues: Issue[] = [];
  const areaMm2 = Math.abs(signedArea(outer)) - holes.reduce((s, h) => s + Math.abs(signedArea(h)), 0);

  // degenerate or duplicated vertices. Arrangement welding leaves points
  // within the weld tolerance on purpose (they are the same point), so this
  // only fires when the *cleaned* ring still has a genuine duplicate.
  const seen = new Map<string, Vec2>();
  for (const p of outer) {
    const key = `${Math.round(p.x * 10)}:${Math.round(p.y * 10)}`;
    const prev = seen.get(key);
    if (prev && dist(prev, p) < rules.weldMm) {
      issues.push({
        code: 'duplicate-points',
        message: `轮廓上有重复点（相距 ${dist(prev, p).toFixed(2)} mm），切出来会崩边`,
        at: p,
        severity: 1,
        value: dist(prev, p),
        limit: rules.weldMm,
      });
      break;
    }
    seen.set(key, p);
  }
  for (let i = 0; i < outer.length; i++) {
    const a = outer[i];
    const b = outer[(i + 1) % outer.length];
    if (dist(a, b) < 1e-3) {
      issues.push({
        code: 'duplicate-points',
        message: '轮廓上有重合的相邻点，无法生成闭合切割路径',
        at: a,
        severity: 1,
      });
      break;
    }
  }

  if (!isSimpleRing(outer, 1e-4)) {
    issues.push({
      code: 'self-intersect',
      message: '轮廓自交，无法生成闭合切割路径',
      at: outer[0],
      severity: 1,
    });
  }

  let minCorner = 180;
  for (const c of classifyCorners(outer)) {
    minCorner = Math.min(minCorner, c.angle);
    const limit = c.reflex ? rules.minReflexAngleDeg : rules.minConvexAngleDeg;
    if (c.angle < limit) {
      issues.push({
        code: c.reflex ? 'reentrant-notch' : 'sharp-corner',
        message: c.reflex
          ? `深内凹尖角 ${c.angle.toFixed(1)}°，小于 ${limit}°，玻璃会沿尖角裂开`
          : `尖锐外角 ${c.angle.toFixed(1)}°，小于 ${limit}°，铅条包不住尖角`,
        at: c.at,
        severity: 1,
        value: c.angle,
        limit,
      });
    }
    if (c.reflex) {
      // A reflex corner is the mouth of a notch. If the notch is narrower than
      // the cutter (the opposite wall is closer than minNeckMm) it cannot be
      // scored and snapped — flag the slit, not just its sharp bottom.
      const gap = gapAcrossReflex(outer, c.i);
      if (gap !== null && gap < rules.minNeckMm) {
        issues.push({
          code: 'min-neck',
          message: `内凹槽口仅 ${gap.toFixed(1)} mm 宽，窄于切割轮 ${rules.minNeckMm} mm，切不进去`,
          at: c.at,
          severity: 1,
          value: gap,
          limit: rules.minNeckMm,
        });
      }
    }
  }

  for (const h of holes) {
    const ha = ringArea(h);
    if (ha < rules.minHoleMm2) {
      issues.push({
        code: 'hole-too-small',
        message: `内孔面积 ${ha.toFixed(0)} mm²，小于 ${rules.minHoleMm2} mm²，需先钻孔再掏空`,
        at: h[0],
        severity: 0.5,
        value: ha,
        limit: rules.minHoleMm2,
      });
    }
    for (const c of classifyCorners(h)) {
      if (c.angle < rules.minConvexAngleDeg) {
        issues.push({
          code: 'sharp-corner',
          message: `内孔尖角 ${c.angle.toFixed(1)}°，无法打磨`,
          at: c.at,
          severity: 0.7,
          value: c.angle,
          limit: rules.minConvexAngleDeg,
        });
      }
    }
  }

  const { width, at } = minWidth(outer);
  if (width < rules.minWidthMm) {
    issues.push({
      code: 'min-width',
      message: `最窄处约 ${width.toFixed(1)} mm，小于最小 ${rules.minWidthMm} mm，搬运会断`,
      at: at ?? outer[0],
      severity: 1,
      value: width,
      limit: rules.minWidthMm,
    });
  }

  if (areaMm2 < rules.minAreaMm2) {
    issues.push({
      code: 'min-area',
      message: `净面积 ${areaMm2.toFixed(0)} mm²，小于 ${rules.minAreaMm2} mm²，太小不值得单独下料`,
      severity: 0.6,
      value: areaMm2,
      limit: rules.minAreaMm2,
    });
  }

  return {
    ok: issues.length === 0,
    issues,
    minWidthMm: width,
    minCornerDeg: minCorner,
    areaMm2,
  };
}
