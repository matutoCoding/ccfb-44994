import { describe, expect, it } from 'vitest';
import {
  type Vec2,
  area,
  isSimpleRing,
  signedArea,
} from '../src/core/vec';
import { buildArrangement, facesInside } from '../src/core/arrangement';
import { runPipeline, verifyCells } from '../src/core/pipeline';
import { checkCuttability, minWidth } from '../src/core/cuttability';
import { booleanOp, offsetPaths } from '../src/core/clipper';
import { lancetOutline, roseOutline, makeDemoProject } from '../src/data/seedProjects';

const rect = (x: number, y: number, w: number, h: number): Vec2[] => [
  { x, y },
  { x: x + w, y },
  { x: x + w, y: y + h },
  { x, y: y + h },
];

const circle = (cx: number, cy: number, r: number, n = 32): Vec2[] =>
  Array.from({ length: n }, (_, i) => {
    const t = (i / n) * Math.PI * 2;
    return { x: cx + Math.cos(t) * r, y: cy + Math.sin(t) * r };
  });

const line = (a: Vec2, b: Vec2) => [a, b];

function totalFaceArea(faces: Array<{ area: number }>): number {
  return faces.reduce((s, f) => s + f.area, 0);
}

describe('arrangement: faces tile the outline exactly', () => {
  it('splits a square by its diagonal into two equal triangles', () => {
    const arr = buildArrangement([
      { pts: rect(0, 0, 100, 100), closed: true },
      { pts: line({ x: 0, y: 0 }, { x: 100, y: 100 }), closed: false },
    ]);
    expect(arr.faces).toHaveLength(2);
    for (const f of arr.faces) expect(f.area).toBeCloseTo(5000, 3);
    expect(totalFaceArea(arr.faces)).toBeCloseTo(10000, 3);
  });

  it('handles a T-junction (a lead ending on another lead) without a gap', () => {
    const arr = buildArrangement([
      { pts: rect(0, 0, 100, 100), closed: true },
      { pts: line({ x: 0, y: 50 }, { x: 100, y: 50 }), closed: false },
      { pts: line({ x: 50, y: 50 }, { x: 50, y: 100 }), closed: false },
    ]);
    expect(totalFaceArea(arr.faces)).toBeCloseTo(10000, 3);
    expect(arr.dangling).toHaveLength(0);
  });

  it('handles nested disconnected rings (rose-window rings)', () => {
    const arr = buildArrangement([
      { pts: circle(0, 0, 100, 48), closed: true },
      { pts: circle(0, 0, 50, 32), closed: true },
      { pts: circle(0, 0, 22, 20), closed: true },
    ]);
    // outer annulus + middle annulus + disc, all bounded
    expect(arr.faces).toHaveLength(3);
    const total = totalFaceArea(arr.faces);
    // polygonal areas of the 48/32/20-gons
    expect(total).toBeGreaterThan(0);
    const b = Math.abs(signedArea(circle(0, 0, 100, 48)));
    expect(total).toBeCloseTo(b, 0);
    expect(arr.faces.some((f) => f.holes.length > 0)).toBe(true);
  });

  it('reports dangling lead ends instead of silently closing them', () => {
    const arr = buildArrangement([
      { pts: rect(0, 0, 100, 100), closed: true },
      { pts: line({ x: 10, y: 10 }, { x: 30, y: 30 }), closed: false },
    ]);
    expect(arr.dangling.length).toBeGreaterThan(0);
  });

  it('keeps all faces simple and inside the outline', () => {
    const outline = rect(0, 0, 300, 200);
    const arr = buildArrangement([
      { pts: outline, closed: true },
      { pts: line({ x: 100, y: 0 }, { x: 100, y: 200 }), closed: false },
      { pts: line({ x: 200, y: 0 }, { x: 200, y: 200 }), closed: false },
      { pts: line({ x: 0, y: 100 }, { x: 300, y: 100 }), closed: false },
      { pts: circle(150, 100, 40, 24), closed: true },
    ]);
    const faces = facesInside(arr.faces, outline);
    for (const f of faces) {
      expect(isSimpleRing(f.outer)).toBe(true);
    }
    expect(totalFaceArea(faces)).toBeCloseTo(300 * 200, 1);
  });
});

describe('pipeline: verified, cuttable cells', () => {
  it('lancet demo tiles exactly with no gap and no overlap', () => {
    const p = makeDemoProject('lancet');
    const res = runPipeline({ outline: p.outline, strokes: p.strokes, lead: p.lead });
    expect(res.verify.ok).toBe(true);
    expect(res.stats.overlapArea).toBeLessThan(0.5);
    expect(res.stats.coverageGap).toBeLessThan(Math.max(2, res.stats.outlineArea * 1e-4));
    expect(Math.abs(res.stats.cellsArea - res.stats.outlineArea)).toBeLessThan(2);
    expect(res.cells.length).toBeGreaterThan(20);
  });

  it('rose demo tiles exactly and has no uncuttable slivers', () => {
    const p = makeDemoProject('rose');
    const res = runPipeline({ outline: p.outline, strokes: p.strokes, lead: p.lead });
    expect(res.verify.ok).toBe(true);
    expect(Math.abs(res.stats.cellsArea - res.stats.outlineArea)).toBeLessThan(2);
    const bad = res.cells.filter((c) => !c.cuttable);
    expect(bad, JSON.stringify(bad.map((c) => [c.code, c.issues.map((i) => i.code)]))).toHaveLength(0);
  });

  it('every cell ring is simple and has positive area', () => {
    for (const kind of ['lancet', 'rose'] as const) {
      const p = makeDemoProject(kind);
      const res = runPipeline({ outline: p.outline, strokes: p.strokes, lead: p.lead });
      for (const c of res.cells) {
        expect(c.area).toBeGreaterThan(0);
        expect(isSimpleRing(c.outer)).toBe(true);
        for (const h of c.holes) expect(isSimpleRing(h)).toBe(true);
      }
    }
  });

  it('assigns unique fabrication codes', () => {
    const p = makeDemoProject('lancet');
    const res = runPipeline({ outline: p.outline, strokes: p.strokes, lead: p.lead });
    const codes = res.cells.map((c) => c.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const c of codes) expect(c).toMatch(/^[A-Z]\d+'*$/);
  });

  it('detects an overlap when two faces are duplicated (regression guard)', () => {
    // a self-overlapping outline must not silently pass verification
    const cell = {
      id: 'x',
      code: 'A1',
      outer: rect(0, 0, 100, 100),
      holes: [],
      rings: [rect(0, 0, 100, 100)],
      area: 10000,
      usableArea: 9000,
      centroid: { x: 50, y: 50 },
      widthMm: 100,
      minCornerDeg: 90,
      issues: [],
      cuttable: true,
      grainAngle: 0,
      broken: false,
    };
    const report = verifyCells([cell, { ...cell, id: 'y', code: 'A2' }], rect(0, 0, 100, 100));
    expect(report.ok).toBe(false);
    expect(report.overlapMm2).toBeGreaterThan(9000);
  });
});

describe('cuttability rules', () => {
  it('accepts a comfortable rectangle', () => {
    const r = checkCuttability(rect(0, 0, 40, 60), []);
    expect(r.ok).toBe(true);
    expect(r.minWidthMm).toBeGreaterThan(30);
  });

  it('rejects a sliver narrower than the minimum', () => {
    const r = checkCuttability(rect(0, 0, 100, 3), []);
    expect(r.ok).toBe(false);
    expect(r.issues.some((i) => i.code === 'min-width')).toBe(true);
  });

  it('rejects a hairline notch that no cutter can enter', () => {
    const notch: Vec2[] = [
      { x: 0, y: 0 },
      { x: 60, y: 0 },
      { x: 60, y: 40 },
      { x: 59, y: 40 },
      { x: 59, y: 10 },
      { x: 0, y: 10 },
    ];
    const r = checkCuttability(notch, []);
    expect(r.ok).toBe(false);
    expect(r.issues.some((i) => i.code === 'min-neck' || i.code === 'min-width')).toBe(true);
  });

  it('rejects a sharp spike', () => {
    // a needle: two edges meeting at ~4°
    const spike: Vec2[] = [
      { x: 0, y: 0 },
      { x: 80, y: -10 },
      { x: 80, y: 10 },
    ];
    const r = checkCuttability(spike, []);
    expect(r.ok).toBe(false);
    expect(r.issues.some((i) => i.code === 'sharp-corner')).toBe(true);
  });

  it('minWidth is the inscribed-circle diameter', () => {
    const w = minWidth(rect(0, 0, 40, 60));
    expect(w.width).toBeCloseTo(40, 0);
  });
});

describe('clipper helpers', () => {
  it('intersection is exact', () => {
    const r = booleanOp([rect(0, 0, 100, 100)], [rect(50, 50, 100, 100)], 'intersection');
    expect(r).toHaveLength(1);
    expect(area(r[0])).toBeCloseTo(2500, 1);
  });

  it('shrinking a straight-edged ring keeps holes as holes', () => {
    const outer = rect(0, 0, 100, 100);
    const hole = rect(20, 20, 60, 60).slice().reverse(); // CW = hole
    const out = offsetPaths([outer, hole], -5);
    const outerRing = out.find((r) => signedArea(r) > 0);
    const holeRing = out.find((r) => signedArea(r) < 0);
    expect(outerRing).toBeDefined();
    expect(holeRing).toBeDefined();
    // the outer ring shrinks and the hole grows; the hole still lies inside it
    expect(area(outerRing!)).toBeCloseTo(90 * 90, 0);
    expect(area(holeRing!)).toBeGreaterThan(60 * 60);
    // the grown hole still fits strictly inside the shrunk outer ring
    expect(area(outerRing!)).toBeGreaterThan(area(holeRing!));
  });
});

describe('demo outlines', () => {
  it('lancet is a simple closed ring with the right height', () => {
    const o = lancetOutline(900, 2400);
    expect(isSimpleRing(o)).toBe(true);
    const maxY = Math.max(...o.map((p) => p.y));
    expect(maxY).toBeCloseTo(2400, 0);
    expect(area(o)).toBeGreaterThan(900 * 1500);
  });

  it('rose is a simple ring approximating a circle', () => {
    const o = roseOutline(1400, 96);
    expect(isSimpleRing(o)).toBe(true);
    expect(area(o)).toBeCloseTo(Math.PI * 1400 * 1400, -4);
  });
});

describe('geometry invariants under stress', () => {
  it('random lead lines never leave a gap or an overlap', () => {
    // deterministic pseudo-random lines across a square
    let seed = 12345;
    const rnd = () => {
      seed = (seed * 1664525 + 1013904223) % 2147483648;
      return seed / 2147483648;
    };
    for (let trial = 0; trial < 6; trial++) {
      const outline = rect(0, 0, 600, 400);
      const strokes = Array.from({ length: 4 }, (_, i) => ({
        id: 's' + i,
        kind: 'lead' as const,
        pts: line({ x: rnd() * 600, y: rnd() * 400 }, { x: rnd() * 600, y: rnd() * 400 }),
        closed: false,
      }));
      const res = runPipeline({ outline, strokes, lead: { cameWidth: 4, foilMm: 0.4, solderRadius: 3, minBranchAngleDeg: 25 } });
      expect(res.verify.ok, JSON.stringify(res.verify.messages)).toBe(true);
      expect(res.stats.overlapArea).toBeLessThan(0.5);
    }
  });
});
