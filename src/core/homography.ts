/**
 * Homography maths for photo perspective correction, plus a sun-position /
 * parallel-projection helper used by the light-patch preview.
 */
import { type Vec2, sub, cross, dot, v } from './vec';

/** A 3x3 matrix in column-major order, GLSL-compatible. */
export type Mat3 = Float32Array;

export function mat3Mul(a: Mat3, b: Mat3): Mat3 {
  const o = new Float32Array(9);
  for (let c = 0; c < 3; c++) {
    for (let r = 0; r < 3; r++) {
      o[c * 3 + r] =
        a[0 * 3 + r] * b[c * 3 + 0] + a[1 * 3 + r] * b[c * 3 + 1] + a[2 * 3 + r] * b[c * 3 + 2];
    }
  }
  return o;
}

export function mat3Invert(m: Mat3): Mat3 {
  const a = m[0], b = m[3], c = m[6];
  const d = m[1], e = m[4], f = m[7];
  const g = m[2], h = m[5], i = m[8];
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-18) return new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
  const id = 1 / det;
  const o = new Float32Array(9);
  o[0] = A * id;
  o[1] = B * id;
  o[2] = C * id;
  o[3] = -(b * i - c * h) * id;
  o[4] = (a * i - c * g) * id;
  o[5] = -(a * h - b * g) * id;
  o[6] = (b * f - c * e) * id;
  o[7] = -(a * f - c * d) * id;
  o[8] = (a * e - b * d) * id;
  return o;
}

export function mat3Apply(m: Mat3, p: Vec2): Vec2 {
  const w = m[2] * p.x + m[5] * p.y + m[8];
  const iw = Math.abs(w) < 1e-12 ? 1 : 1 / w;
  return { x: (m[0] * p.x + m[3] * p.y + m[6]) * iw, y: (m[1] * p.x + m[4] * p.y + m[7]) * iw };
}

/**
 * Homography mapping the four `from` points onto the four `to` points, in the
 * order top-left, top-right, bottom-right, bottom-left. Both quads must be
 * convex and in the same winding.
 */
export function homographyFromQuads(from: Vec2[], to: Vec2[]): Mat3 {
  // Solve the 8x8 linear system for h (h33 = 1) via Gaussian elimination.
  const A: number[][] = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = from[i];
    const { x: X, y: Y } = to[i];
    A.push([x, y, 1, 0, 0, 0, -X * x, -X * y, X]);
    A.push([0, 0, 0, x, y, 1, -Y * x, -Y * y, Y]);
  }
  const sol = solve8(A);
  return new Float32Array([sol[0], sol[3], sol[6], sol[1], sol[4], sol[7], sol[2], sol[5], 1]);
}

function solve8(A: number[][]): number[] {
  const n = 8;
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(A[r][col]) > Math.abs(A[piv][col])) piv = r;
    if (Math.abs(A[piv][col]) < 1e-12) throw new Error('singular homography');
    if (piv !== col) {
      const t = A[piv];
      A[piv] = A[col];
      A[col] = t;
    }
    const pv = A[col][col];
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = A[r][col] / pv;
      if (f === 0) continue;
      for (let k = col; k <= n; k++) A[r][k] -= f * A[col][k];
    }
  }
  return A.map((row, i) => row[n] / row[i]);
}

/** Order four arbitrary points as TL, TR, BR, BL in image space. */
export function orderQuad(pts: Vec2[]): Vec2[] {
  const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length;
  const cy = pts.reduce((s, p) => s + p.y, 0) / pts.length;
  const sorted = pts
    .slice()
    .sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx));
  // atan2 order with y down (screen space) starts near 3 o'clock; find the
  // top-left-most point and rotate so it comes first.
  let best = 0;
  let bestScore = Infinity;
  sorted.forEach((p, i) => {
    const score = p.x + p.y;
    if (score < bestScore) {
      bestScore = score;
      best = i;
    }
  });
  return [0, 1, 2, 3].map((i) => sorted[(best + i) % 4]);
}

/**
 * Parallel projection of a polygon from the window plane onto a horizontal
 * plane at height `h`, along direction `dir` (pointing away from the sun, i.e.
 * the direction light travels). Window plane is y = windowHeight at z = ...
 *
 * We use a simplified architectural frame: window lies in the plane z = 0,
 * the room extends toward +z, the floor is y = 0. A point (x, wy, 0) on the
 * window travels along `dir` until y = 0.
 */
export function projectToFloor(p: Vec2, windowY: number, dir: [number, number, number]): Vec2 {
  const t = windowY / Math.max(1e-6, -dir[1]);
  return v(p.x + dir[0] * t, dir[2] * t);
}

/** Project onto the back wall at z = wallZ. */
export function projectToWallZ(p: Vec2, windowY: number, dir: [number, number, number], wallZ: number): Vec2 | null {
  if (Math.abs(dir[2]) < 1e-6) return null;
  const t = wallZ / dir[2];
  if (t <= 0) return null;
  const y = windowY + dir[1] * t;
  if (y < 0) return null;
  return v(p.x + dir[0] * t, y);
}

/** Project onto a side wall at x = ±wallX. Returns y at that wall. */
export function projectToWallX(p: Vec2, windowY: number, dir: [number, number, number], wallX: number): { y: number; z: number } | null {
  if (Math.abs(dir[0]) < 1e-6) return null;
  const t = (wallX - p.x) / dir[0];
  if (t <= 0) return null;
  const y = windowY + dir[1] * t;
  const z = dir[2] * t;
  if (y < 0 || z < 0) return null;
  return { y, z };
}

/** Convex quad from a polygon's bbox — used to pre-clip pieces before exact clipping. */
export function quadOf(points: Vec2[]): Vec2[] {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of points) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  return [v(minX, minY), v(maxX, minY), v(maxX, maxY), v(minX, maxY)];
}

export function isConvexRing(ring: Vec2[]): boolean {
  let sign = 0;
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    const c = ring[(i + 2) % n];
    const z = cross(sub(b, a), sub(c, b));
    const s = Math.sign(z);
    if (s !== 0) {
      if (sign === 0) sign = s;
      else if (s !== sign) return false;
    }
  }
  return true;
}

export { dot };
