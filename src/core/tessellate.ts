/** Polygon triangulation (earcut) with hole support, mm in, triangle soup out. */
import earcut from 'earcut';
import type { Vec2 } from './vec';

export interface Mesh {
  /** Flat xyz triples; z is 0 (the window plane). */
  positions: Float32Array;
  /** Flat xyz per vertex normal; all +z for the flat window. */
  indices: Uint32Array;
  /** Triangulation is only used for display/fill, not for cutting. */
}

/** Triangulate a set of rings: first ring is the outer boundary, rest are holes. */
export function triangulateFace(rings: Vec2[][]): Mesh {
  const flat: number[] = [];
  const holes: number[] = [];
  let base = 0;
  rings.forEach((ring, i) => {
    if (i > 0) holes.push(base);
    for (const p of ring) {
      flat.push(p.x, p.y);
      base++;
    }
  });
  const idx = earcut(flat, holes, 2);
  const positions = new Float32Array((flat.length / 2) * 3);
  for (let i = 0, n = flat.length / 2; i < n; i++) {
    positions[i * 3] = flat[i * 2];
    positions[i * 3 + 1] = flat[i * 2 + 1];
    positions[i * 3 + 2] = 0;
  }
  return { positions, indices: new Uint32Array(idx) };
}

/** Triangulate a simple polygon. */
export function triangulateRing(ring: Vec2[]): Mesh {
  return triangulateFace([ring]);
}

/** Sum of triangle areas — sanity check against the polygon area. */
export function meshArea(mesh: Mesh): number {
  let a = 0;
  const p = mesh.positions;
  const idx = mesh.indices;
  for (let i = 0; i < idx.length; i += 3) {
    const i0 = idx[i] * 3;
    const i1 = idx[i + 1] * 3;
    const i2 = idx[i + 2] * 3;
    a += Math.abs(
      (p[i1] - p[i0]) * (p[i2 + 1] - p[i0 + 1]) - (p[i2] - p[i0]) * (p[i1 + 1] - p[i0 + 1]),
    ) / 2;
  }
  return a;
}
