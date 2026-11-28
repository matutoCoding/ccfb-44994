/** 2D vector helpers + polygon predicates. Units are millimetres throughout. */

export interface Vec2 {
  x: number;
  y: number;
}

export const v = (x: number, y: number): Vec2 => ({ x, y });
export const add = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x + b.x, y: a.y + b.y });
export const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });
export const mul = (a: Vec2, k: number): Vec2 => ({ x: a.x * k, y: a.y * k });
export const dot = (a: Vec2, b: Vec2): number => a.x * b.x + a.y * b.y;
export const cross = (a: Vec2, b: Vec2): number => a.x * b.y - a.y * b.x;
export const len = (a: Vec2): number => Math.hypot(a.x, a.y);
export const dist = (a: Vec2, b: Vec2): number => Math.hypot(a.x - b.x, a.y - b.y);
export const dist2 = (a: Vec2, b: Vec2): number => {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return dx * dx + dy * dy;
};
export const norm = (a: Vec2): Vec2 => {
  const l = Math.hypot(a.x, a.y);
  return l > 1e-12 ? { x: a.x / l, y: a.y / l } : { x: 0, y: 0 };
};
export const perp = (a: Vec2): Vec2 => ({ x: -a.y, y: a.x });
export const lerp = (a: Vec2, b: Vec2, t: number): Vec2 => ({
  x: a.x + (b.x - a.x) * t,
  y: a.y + (b.y - a.y) * t,
});
export const rot = (a: Vec2, ang: number): Vec2 => {
  const c = Math.cos(ang);
  const s = Math.sin(ang);
  return { x: a.x * c - a.y * s, y: a.x * s + a.y * c };
};
export const eq = (a: Vec2, b: Vec2, eps = 1e-6): boolean => dist2(a, b) <= eps * eps;

export const angleOf = (a: Vec2): number => Math.atan2(a.y, a.x);

/** Signed area, positive when the ring is counter-clockwise. */
export function signedArea(ring: Vec2[]): number {
  let s = 0;
  for (let i = 0, n = ring.length; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    s += a.x * b.y - b.x * a.y;
  }
  return s / 2;
}

export const area = (ring: Vec2[]): number => Math.abs(signedArea(ring));

export function perimeter(ring: Vec2[]): number {
  let s = 0;
  for (let i = 0, n = ring.length; i < n; i++) {
    s += dist(ring[i], ring[(i + 1) % n]);
  }
  return s;
}

export function centroid(ring: Vec2[]): Vec2 {
  let cx = 0;
  let cy = 0;
  let a = 0;
  for (let i = 0, n = ring.length; i < n; i++) {
    const p = ring[i];
    const q = ring[(i + 1) % n];
    const f = p.x * q.y - q.x * p.y;
    a += f;
    cx += (p.x + q.x) * f;
    cy += (p.y + q.y) * f;
  }
  if (Math.abs(a) < 1e-9) {
    // degenerate: average the vertices instead
    const s = ring.reduce((acc, p) => add(acc, p), v(0, 0));
    return mul(s, 1 / Math.max(1, ring.length));
  }
  a *= 3;
  return { x: cx / a, y: cy / a };
}

export interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function bbox(ring: Vec2[]): Box {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of ring) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

export const boxW = (b: Box): number => b.maxX - b.minX;
export const boxH = (b: Box): number => b.maxY - b.minY;
export const boxArea = (b: Box): number => boxW(b) * boxH(b);

export function boxesOverlap(a: Box, b: Box, pad = 0): boolean {
  return !(
    a.maxX + pad < b.minX ||
    b.maxX + pad < a.minX ||
    a.maxY + pad < b.minY ||
    b.maxY + pad < a.minY
  );
}

/** Ray-casting point-in-ring test. Points exactly on an edge are unreliable by design. */
export function pointInRing(p: Vec2, ring: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i];
    const b = ring[j];
    if (a.y > p.y !== b.y > p.y) {
      const x = ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x;
      if (p.x < x) inside = !inside;
    }
  }
  return inside;
}

/** Point inside a polygon with holes. */
export function pointInPolygon(p: Vec2, outer: Vec2[], holes: Vec2[][] = []): boolean {
  if (!pointInRing(p, outer)) return false;
  for (const h of holes) if (pointInRing(p, h)) return false;
  return true;
}

export function closestPointOnSegment(p: Vec2, a: Vec2, b: Vec2): { point: Vec2; t: number; d: number } {
  const ab = sub(b, a);
  const l2 = dot(ab, ab);
  let t = l2 > 1e-12 ? dot(sub(p, a), ab) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  const point = add(a, mul(ab, t));
  return { point, t, d: dist(p, point) };
}

export interface SegHit {
  t: number;
  u: number;
  point: Vec2;
}

/**
 * Proper segment intersection. Returns null when parallel/degenerate or when the
 * intersection only touches an endpoint (t or u within `eps` of 0/1) — endpoint
 * touches are already handled by node identity.
 */
export function segmentIntersect(p1: Vec2, p2: Vec2, p3: Vec2, p4: Vec2, eps = 1e-9): SegHit | null {
  const r = sub(p2, p1);
  const s = sub(p4, p3);
  const den = cross(r, s);
  const qp = sub(p3, p1);
  if (Math.abs(den) < 1e-14) {
    return null; // parallel or collinear — handled separately
  }
  const t = cross(qp, s) / den;
  const u = cross(qp, r) / den;
  if (t < -eps || t > 1 + eps || u < -eps || u > 1 + eps) return null;
  if (t < eps || t > 1 - eps || u < eps || u > 1 - eps) return null;
  return { t, u, point: add(p1, mul(r, t)) };
}

/** Distance from p to the infinite line through a,b, plus the parametric position. */
export function projectOnLine(p: Vec2, a: Vec2, b: Vec2): { t: number; d: number } {
  const ab = sub(b, a);
  const l2 = dot(ab, ab);
  if (l2 < 1e-18) return { t: 0, d: dist(p, a) };
  const t = dot(sub(p, a), ab) / l2;
  const foot = add(a, mul(ab, t));
  return { t, d: dist(p, foot) };
}

/** True when the closed ring does not intersect itself. O(n^2) but n is small per piece. */
export function isSimpleRing(ring: Vec2[], eps = 1e-7): boolean {
  const n = ring.length;
  if (n < 3) return false;
  for (let i = 0; i < n; i++) {
    const a1 = ring[i];
    const a2 = ring[(i + 1) % n];
    if (dist(a1, a2) < 1e-7) return false;
    for (let j = i + 1; j < n; j++) {
      if (j === i || (j + 1) % n === i || j === (i + 1) % n) continue;
      const b1 = ring[j];
      const b2 = ring[(j + 1) % n];
      if (ringsEdgesCross(a1, a2, b1, b2, eps)) return false;
    }
  }
  return true;
}

function ringsEdgesCross(a1: Vec2, a2: Vec2, b1: Vec2, b2: Vec2, eps: number): boolean {
  const d1 = cross(sub(a2, a1), sub(b1, a1));
  const d2 = cross(sub(a2, a1), sub(b2, a1));
  const d3 = cross(sub(b2, b1), sub(a1, b1));
  const d4 = cross(sub(b2, b1), sub(a2, b1));
  const sgn = (x: number) => (x > eps ? 1 : x < -eps ? -1 : 0);
  const s1 = sgn(d1);
  const s2 = sgn(d2);
  const s3 = sgn(d3);
  const s4 = sgn(d4);
  if (s1 * s2 < 0 && s3 * s4 < 0) return true;
  if (s1 === 0 && onSegment(a1, a2, b1, eps)) return true;
  if (s2 === 0 && onSegment(a1, a2, b2, eps)) return true;
  if (s3 === 0 && onSegment(b1, b2, a1, eps)) return true;
  if (s4 === 0 && onSegment(b1, b2, a2, eps)) return true;
  return false;
}

function onSegment(a: Vec2, b: Vec2, p: Vec2, eps: number): boolean {
  return (
    Math.min(a.x, b.x) - eps <= p.x &&
    p.x <= Math.max(a.x, b.x) + eps &&
    Math.min(a.y, b.y) - eps <= p.y &&
    p.y <= Math.max(a.y, b.y) + eps
  );
}

/** Ensure a ring is counter-clockwise. */
export function toCCW(ring: Vec2[]): Vec2[] {
  return signedArea(ring) < 0 ? ring.slice().reverse() : ring;
}

export function toCW(ring: Vec2[]): Vec2[] {
  return signedArea(ring) > 0 ? ring.slice().reverse() : ring;
}

/** Ramer–Douglas–Peucker polyline simplification (keeps endpoints). */
export function simplifyPolyline(pts: Vec2[], tolerance: number): Vec2[] {
  if (pts.length <= 2 || tolerance <= 0) return pts.slice();
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  const stack: Array<[number, number]> = [[0, pts.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop()!;
    if (j - i < 2) continue;
    let best = -1;
    let bestD = tolerance;
    for (let k = i + 1; k < j; k++) {
      const { d } = projectOnLine(pts[k], pts[i], pts[j]);
      if (d > bestD) {
        bestD = d;
        best = k;
      }
    }
    if (best >= 0) {
      keep[best] = 1;
      stack.push([i, best], [best, j]);
    }
  }
  const out: Vec2[] = [];
  for (let i = 0; i < pts.length; i++) if (keep[i]) out.push(pts[i]);
  return out;
}

/** Remove consecutive duplicates and collinear points closer than eps. */
export function cleanRing(ring: Vec2[], eps = 0.02): Vec2[] {
  const out: Vec2[] = [];
  for (const p of ring) {
    if (!out.length || dist(out[out.length - 1], p) > eps) out.push(p);
  }
  while (out.length > 2 && dist(out[0], out[out.length - 1]) <= eps) out.pop();
  return out;
}

export function rotateRing(ring: Vec2[], angle: number, about: Vec2 = v(0, 0)): Vec2[] {
  return ring.map((p) => add(rot(sub(p, about), angle), about));
}

export function translateRing(ring: Vec2[], d: Vec2): Vec2[] {
  return ring.map((p) => add(p, d));
}
