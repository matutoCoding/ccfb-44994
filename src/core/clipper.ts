/**
 * Thin typed wrapper around clipper-lib (Angus Johnson's Clipper 6.4.2).
 *
 * All geometry entering this module must be in millimetres. We scale by S so
 * clipper's integer coordinates keep 1/1000 mm precision, which is far finer
 * than a leading knife width (1.6–6 mm) and a cutting tolerance (0.3 mm).
 */
import ClipperLib from 'clipper-lib';
import type { Vec2 } from './vec';

export const S = 1000; // clipper integer scale: 1 unit = 0.001 mm

type IntPoint = { X: number; Y: number };
export type IntPath = IntPoint[];
export type IntPaths = IntPath[];

export const toInt = (ring: Vec2[]): IntPath =>
  ring.map((p) => ({ X: Math.round(p.x * S), Y: Math.round(p.y * S) }));

export const fromInt = (path: IntPath): Vec2[] => path.map((p) => ({ x: p.X / S, y: p.Y / S }));

export const JOIN_ROUND = 1;

/** Offset a set of closed rings, returning disjoint outer rings + hole rings. */
export function offsetPaths(rings: Vec2[][], delta: number, _joinType: number = JOIN_ROUND, miterLimit = 2): Vec2[][] {
  const co = new ClipperLib.ClipperOffset(miterLimit, 0.25 * S);
  for (const r of rings) {
    co.AddPath(toInt(r), ClipperLib.JoinType.jtRound, ClipperLib.EndType.etClosedPolygon);
  }
  const tree = new ClipperLib.PolyTree();
  co.Execute(tree, delta * S);
  return polyTreeToPaths(tree as unknown as IntPolyTree);
}

export function polyTreeToPaths(tree: IntPolyTree): Vec2[][] {
  const out: Vec2[][] = [];
  const walk = (node: IntPolyNode) => {
    const pts = node.Contour();
    if (pts && pts.length >= 3) out.push(fromInt(pts));
    for (const c of node.Childs()) walk(c);
  };
  for (const c of tree.Childs()) walk(c);
  // PolyTree is root-first: outer contours even depth, holes odd depth. We keep
  // the contour list order but tag orientation via signed area downstream.
  return out;
}

type IntPolyNode = InstanceType<typeof ClipperLib.PolyNode>;
type IntPolyTree = InstanceType<typeof ClipperLib.PolyTree>;

export type ClipOp = 'intersection' | 'union' | 'difference' | 'xor';

const opMap: Record<ClipOp, number> = {
  intersection: 0,
  union: 1,
  difference: 2,
  xor: 3,
};

export function booleanOp(subject: Vec2[][], clip: Vec2[][], op: ClipOp): Vec2[][] {
  const c = new ClipperLib.Clipper();
  c.AddPaths(subject.map(toInt), ClipperLib.PolyType.ptSubject, true);
  if (clip.length) c.AddPaths(clip.map(toInt), ClipperLib.PolyType.ptClip, true);
  const solution = new ClipperLib.Paths();
  c.Execute(
    opMap[op],
    solution,
    ClipperLib.PolyFillType.pftNonZero,
    ClipperLib.PolyFillType.pftNonZero,
  );
  return (solution as IntPath[]).map(fromInt);
}

/** Resolve self-intersections and overlapping rings into clean disjoint rings. */
export function cleanPolygon(rings: Vec2[][]): Vec2[][] {
  return booleanOp(rings, [], 'union');
}

/** Signed polygon area in mm² (positive = CCW). */
export function clipperArea(ring: Vec2[]): number {
  return ClipperLib.Clipper.Area(toInt(ring)) / (S * S);
}

/** Union of subject with clip using EvenOdd fill (so holes stay holes). */
export function booleanEvenOdd(subject: Vec2[][], clip: Vec2[][], op: ClipOp): Vec2[][] {
  const c = new ClipperLib.Clipper();
  c.AddPaths(subject.map(toInt), ClipperLib.PolyType.ptSubject, true);
  if (clip.length) c.AddPaths(clip.map(toInt), ClipperLib.PolyType.ptClip, true);
  const solution = new ClipperLib.Paths();
  c.Execute(opMap[op], solution, ClipperLib.PolyFillType.pftEvenOdd, ClipperLib.PolyFillType.pftEvenOdd);
  return (solution as IntPath[]).map(fromInt);
}

/**
 * Inset all rings by `r` (negative delta = shrink), keeping holes as holes.
 * Useful for the usable-glass-inside-lead area.
 */
export function insetPolygon(rings: Vec2[][], r: number): Vec2[][] {
  if (rings.length === 0) return [];
  return offsetPaths(rings, -Math.abs(r));
}

/**
 * Stroke a closed polyline with half-width `hw`, producing the region covered
 * by a lead came of full width 2*hw centred on the ring.
 */
export function strokeRing(ring: Vec2[], hw: number): Vec2[][] {
  const co = new ClipperLib.ClipperOffset(2, 0.25 * S);
  co.AddPath(toInt(ring), ClipperLib.JoinType.jtRound, ClipperLib.EndType.etClosedLine);
  const tree = new ClipperLib.PolyTree();
  co.Execute(tree, hw * S);
  return polyTreeToPaths(tree as unknown as IntPolyTree);
}

/** Simplify a path (collinear cleanup) at a tolerance in mm. */
export function simplifyPath(ring: Vec2[], tol: number): Vec2[] {
  const out = ClipperLib.JS.Lighten(toInt(ring), Math.max(0, tol) * S);
  return out.length >= 3 ? fromInt(out) : ring;
}

/** Intersect with a rectangle. */
export function clipToRect(
  rings: Vec2[][],
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): Vec2[][] {
  const rect: Vec2[] = [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ];
  return booleanOp(rings, [rect], 'intersection');
}

export { ClipperLib };
