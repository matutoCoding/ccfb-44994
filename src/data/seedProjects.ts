/**
 * Demo projects. Both are "the old drawing minus the missing photo": a window
 * outline plus the lead lines reconstructed from the photograph, ready for the
 * designer to trace over.
 */
import type { Glass, Project, SketchStroke, Vec2, WindowKind } from '../core/model';
import { SEED_GLASSES } from './seedGlasses';
import { offsetPaths, JOIN_ROUND } from '../core/clipper';
import { signedArea } from '../core/vec';

const id = (p: string) => `${p}-${Math.random().toString(36).slice(2, 8)}`;

export function newId(prefix: string): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? `${prefix}-${crypto.randomUUID()}`
    : id(prefix);
}

/**
 * A lancet: two straight jambs, a two-centred pointed arch, flat sill.
 *
 * Each half is a circular arc centred on the springing line, at the opposite
 * jamb. The right springer is (widthMm, springY) and the apex (half, heightMm),
 * both on a circle of radius r, so with centre (widthMm − r, springY):
 *   (half − (widthMm − r))² + rise² = r²  →  r = (half² + rise²) / (2·half)
 */
export function lancetOutline(widthMm: number, heightMm: number): Vec2[] {
  const half = widthMm / 2;
  const springY = heightMm - widthMm; // heel of the arch
  const rise = heightMm - springY; // apex height above the springing
  const r = (half * half + rise * rise) / (2 * half);
  const cxR = widthMm - r;

  const pts: Vec2[] = [
    { x: 0, y: 0 },
    { x: widthMm, y: 0 },
    { x: widthMm, y: springY },
  ];

  const n = Math.max(12, Math.round(r / 70));
  const right: Vec2[] = [];
  // sweep from the right springer (angle 0) up to the apex
  const a1 = Math.atan2(rise, half - cxR);
  for (let i = 1; i <= n; i++) {
    const a = (a1 * i) / n;
    right.push({ x: cxR + Math.cos(a) * r, y: springY + Math.sin(a) * r });
  }
  pts.push(...right);
  // mirror the right arc back down to the left springer, skipping the shared apex
  for (let i = right.length - 2; i >= 0; i--) {
    pts.push({ x: widthMm - right[i].x, y: right[i].y });
  }
  pts.push({ x: 0, y: springY });
  return dedupe(pts);
}

/** A rose window: a circle, optionally with a ring of cusps. */
export function roseOutline(radiusMm: number, points = 72): Vec2[] {
  return Array.from({ length: points }, (_, i) => {
    const t = (i / points) * Math.PI * 2;
    return { x: radiusMm + Math.cos(t) * radiusMm, y: radiusMm + Math.sin(t) * radiusMm };
  });
}

function dedupe(pts: Vec2[]): Vec2[] {
  const out: Vec2[] = [];
  for (const p of pts) {
    if (!out.length || Math.hypot(out[out.length - 1].x - p.x, out[out.length - 1].y - p.y) > 0.05) out.push(p);
  }
  return out;
}

export function circleStroke(cx: number, cy: number, r: number, n = 40): Vec2[] {
  return Array.from({ length: n }, (_, i) => {
    const t = (i / n) * Math.PI * 2;
    return { x: cx + Math.cos(t) * r, y: cy + Math.sin(t) * r };
  });
}

function stroke(kind: 'lead', pts: Vec2[], closed: boolean): SketchStroke {
  return { id: newId('stroke'), kind, pts, closed };
}

/** Lead design for the lancet: three lights, quarries, two medallions. */
export function lancetStrokes(widthMm: number, heightMm: number): SketchStroke[] {
  const half = widthMm / 2;
  const springY = heightMm - widthMm * 0.95;
  const strokes: SketchStroke[] = [];

  // Three vertical lights. In real tracery the mullions run only up to the
  // springing of the arch; above that the head is filled with quarries. Running
  // them to the apex would split the cusp at the centre, which is both wrong
  // and uncuttable.
  for (const f of [0.25, 0.5, 0.75]) {
    strokes.push(stroke('lead', [{ x: widthMm * f, y: 0 }, { x: widthMm * f, y: springY }], false));
  }
  // Two horizontal bands across the lights. They are placed in the gaps between
  // medallions: a band that grazes a medallion circle tangentially creates a
  // pinch point where the cell ring touches itself, which is uncuttable and
  // which the validator correctly rejects.
  const band1 = springY * 0.42;
  const band2 = springY * 0.78;
  for (const y of [band1, band2]) {
    strokes.push(stroke('lead', [{ x: 0, y }, { x: widthMm, y }], false));
  }
  // centre medallion and roundels, each fully inside a band cell (clear of both
  // horizontals by more than their radius)
  const medallion = (cy: number, r: number): void => {
    strokes.push(stroke('lead', circleStroke(half, cy, r, 32), true));
  };
  medallion((band2 + heightMm * 0.9) * 0.5, widthMm * 0.105); // head
  medallion((band1 + band2) / 2, widthMm * 0.14); // centre of the middle band
  medallion(band1 / 2, widthMm * 0.1); // low centre

  // Arch head: a border band plus a fan of leads radiating from the apex down
  // to the springing line, a classic and reliably cuttable Gothic head. Radial
  // leads meet the border at healthy angles, so no slivers are produced.
  const border = offsetOutline(lancetOutline(widthMm, heightMm), Math.max(70, widthMm * 0.1));
  strokes.push(stroke('lead', border, true));

  // The rays must not converge on the apex: lines meeting in a cusp make
  // 6° slivers. Instead they stop on a small boss arc near the apex, leaving a
  // star-shaped cap — the usual solution, and cuttable.
  const apex = { x: half, y: heightMm };
  const bossR = widthMm * 0.16;
  const bossY = heightMm - widthMm * 0.24;
  strokes.push(stroke('lead', circleStroke(half, bossY, bossR, 20), true));
  const fanBase = springY + widthMm * 0.14;
  const rays = 12;
  // Odd number of rays, none exactly vertical: a ray aimed straight down would
  // overlap the boss circle at a single point and create a degenerate ring.
  for (let k = 0; k <= rays; k++) {
    if (k === rays / 2) continue; // skip the dead-centre vertical ray
    const t = (k + 0.5) / (rays + 1);
    const bx = widthMm * (0.08 + 0.84 * t);
    const by = fanBase;
    const dx = bx - half;
    const dy = by - bossY;
    const l = Math.hypot(dx, dy) || 1;
    const start = { x: half + (dx / l) * bossR, y: bossY + (dy / l) * bossR };
    strokes.push(stroke('lead', [start, { x: bx, y: by }], false));
  }
  void apex;
  return strokes;
}

/**
 * Offset a closed outline inward by `d` millimetres (a border band). Uses the
 * Clipper offsetter so the arch's curve stays smooth, and returns the largest
 * resulting ring, which is the inset silhouette.
 */
function offsetOutline(ring: Vec2[], d: number): Vec2[] {
  const out = offsetPaths([ring], -d, JOIN_ROUND);
  let best: Vec2[] = ring;
  let bestArea = 0;
  for (const r of out) {
    const a = Math.abs(signedArea(r));
    if (a > bestArea) {
      bestArea = a;
      best = r;
    }
  }
  return best;
}

/**
 * Lead design for the rose window: concentric rings cut by radial spokes, with
 * a ring of free-standing roundels in the second band.
 *
 * Every stroke either crosses the strokes it meets or ends exactly on a ring.
 * Nothing is allowed to graze another stroke tangentially: a tangential touch
 * produces a zero-width sliver that no glass cutter can cut, and the validator
 * is right to reject it.
 */
export function roseStrokes(radiusMm: number): SketchStroke[] {
  const c = radiusMm;
  const strokes: SketchStroke[] = [];

  // ring radii as fractions of the window radius, with a segment count that is
  // a multiple of every spoke count that lands on the ring — otherwise a spoke
  // tip lands inside the inscribed chord instead of on a vertex, leaving a
  // sub-millimetre gap that the validator (correctly) rejects as a loose end.
  const rings: Array<[number, number]> = [
    [0.19, 16],
    [0.41, 16],
    [0.63, 32],
    [0.82, 32],
  ];
  for (const [f, segs] of rings) {
    strokes.push(stroke('lead', circleStroke(c, c, radiusMm * f, segs), true));
  }

  // spokes per band, each band offset by half a step so joints stagger
  const bands: Array<[number, number, number, number]> = [
    // [count, inner fraction, outer fraction, angular offset]
    [8, 0, 0.19, 0],
    [8, 0.19, 0.41, Math.PI / 8],
    [16, 0.41, 0.63, 0],
    [16, 0.63, 0.82, Math.PI / 16],
    [32, 0.82, 1.0, 0],
  ];
  for (const [count, r0, r1, off] of bands) {
    for (let k = 0; k < count; k++) {
      const a = (k / count) * Math.PI * 2 + off;
      strokes.push(
        stroke(
          'lead',
          [
            { x: c + Math.cos(a) * radiusMm * r0, y: c + Math.sin(a) * radiusMm * r0 },
            { x: c + Math.cos(a) * radiusMm * r1, y: c + Math.sin(a) * radiusMm * r1 },
          ],
          false,
        ),
      );
    }
  }

  // Eight roundels floating *free* inside the 0.41–0.63 band, offset by half a
  // spoke step so each sits in the middle of its own sector. They are sized to
  // clear both rings and both neighbouring spokes — a rose window's "eyes".
  const midR = radiusMm * 0.52;
  const bandLo = radiusMm * 0.41;
  const bandHi = radiusMm * 0.63;
  const spokeGap = midR * Math.sin(Math.PI / 16); // half-chord between two 16-spokes
  const roundelR = Math.min((bandHi - bandLo) * 0.5, spokeGap) * 0.62;
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * Math.PI * 2 + Math.PI / 8;
    const cx = c + Math.cos(a) * midR;
    const cy = c + Math.sin(a) * midR;
    strokes.push(stroke('lead', circleStroke(cx, cy, roundelR, 22), true));
  }
  return strokes;
}

const baseView = (): Project['view'] => ({
  preset: 'clear',
  sky: {
    // October: a south-facing window in Beijing gets warm, low afternoon sun,
    // which is exactly the light this kind of window was designed for (and it
    // is hail season, which is why the window is being remade).
    timeOfDay: 13.5,
    dayOfYear: 288,
    latitude: 39.9,
    longitude: 116.4,
    azimuth: 205,
    tilt: 0,
  },
  room: {
    depth: 7,
    width: 9,
    sillHeight: 0.85,
    headHeight: 3.6,
    wallAlbedo: 0.6,
    view: 'interior',
  },
  showPatches: true,
  exposure: 1,
});

export function makeDemoProject(kind: WindowKind): Project {
  const now = Date.now();
  const glasses: Glass[] = JSON.parse(JSON.stringify(SEED_GLASSES));
  if (kind === 'lancet') {
    const widthMm = 900;
    const heightMm = 2400;
    const outline = lancetOutline(widthMm, heightMm);
    const p: Project = {
      id: newId('proj'),
      name: '圣米迦勒教堂 · 南侧尖拱窗（冰雹补做）',
      kind,
      createdAt: now,
      updatedAt: now,
      outline,
      widthMm,
      heightMm,
      photos: [],
      strokes: lancetStrokes(widthMm, heightMm),
      lead: { cameWidth: 4.5, foilMm: 0.4, solderRadius: 3.2, minBranchAngleDeg: 25 },
      solders: [],
      cells: [],
      assignment: {},
      glasses,
      view: baseView(),
      notes: '原窗 1902 年制，2024 年 9 月冰雹击碎下三分之一。照片为仅存档案，需按原图补做。',
    };
    p.view.room.sillHeight = 0.85;
    p.view.room.headHeight = 3.6;
    p.view.room.width = 9;
    p.view.sky.azimuth = 205;
    return p;
  }
  const radiusMm = 1400;
  const outline = roseOutline(radiusMm);
  const p: Project = {
    id: newId('proj'),
    name: '圣米迦勒教堂 · 西玫瑰窗',
    kind: 'rose',
    createdAt: now,
    updatedAt: now,
    outline,
    widthMm: radiusMm * 2,
    heightMm: radiusMm * 2,
    photos: [],
    strokes: roseStrokes(radiusMm),
    lead: { cameWidth: 5, foilMm: 0.4, solderRadius: 3.5, minBranchAngleDeg: 25 },
    solders: [],
    cells: [],
    assignment: {},
    glasses,
    view: baseView(),
    notes: '西立面玫瑰窗，直径 2.8 m，12 瓣。',
  };
  p.view.room.headHeight = 8;
  p.view.room.width = 12;
  p.view.room.depth = 12;
  p.view.sky.azimuth = 245;
  p.view.sky.timeOfDay = 15;
  return p;
}
