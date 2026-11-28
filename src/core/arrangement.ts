/**
 * Planar arrangement of lead lines.
 *
 * The whole correctness story lives here: every glass cell is a face of the
 * arrangement of (a) the window outline and (b) every lead line the designer
 * drew. Cells therefore share their boundary *exactly* — no gaps, no overlaps,
 * no self-intersections — because they are not independently invented polygons
 * but faces of one shared planar graph.
 *
 * Pipeline: snap → split at intersections → weld nodes → dedupe edges →
 * sort half-edges around each node → traverse faces → pair hole cycles with
 * their enclosing outer cycle.
 */
import {
  type Vec2,
  cleanRing,
  dist,
  dist2,
  signedArea,
  pointInRing,
  simplifyPolyline,
  segmentIntersect,
  sub,
  dot,
} from './vec';

export interface SketchPath {
  pts: Vec2[];
  closed: boolean;
}

export interface Face {
  /** Outer boundary, CCW. */
  outer: Vec2[];
  /** Hole boundaries, CW. */
  holes: Vec2[][];
  /** Net area in mm² (outer minus holes). */
  area: number;
  /** Rings in the order: outer, ...holes — handy for triangulation. */
  rings: Vec2[][];
}

export interface Arrangement {
  nodes: Vec2[];
  edges: Array<[number, number]>;
  faces: Face[];
  /** Nodes whose incident edges do not close a region (dead ends). */
  dangling: Vec2[];
  stats: { inputSegments: number; splitSegments: number; nodes: number; faces: number };
}

interface RawSeg {
  a: Vec2;
  b: Vec2;
}

const EPS = 1e-6;

/**
 * Split every segment so that no two segments cross except at shared endpoints.
 *
 * Three cases matter and all three occur in real lead work:
 *  - proper crossing (X)
 *  - T-junction: one stroke ends on the middle of another (very common: a lead
 *    coming down to the border)
 *  - collinear overlap: two strokes drawn on top of each other
 * Any of these left unsplit makes a graph where the shared point is two
 * distinct nodes, which is exactly how gaps and doubled pieces appear.
 */
function splitSegments(segs: RawSeg[]): RawSeg[] {
  const n = segs.length;
  const cuts: number[][] = segs.map(() => [0, 1]);
  const EPS_ON = 0.01; // mm: an endpoint this close to a segment counts as on it

  const lenOf = (s: RawSeg) => Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y);

  for (let i = 0; i < n; i++) {
    const s1 = segs[i];
    const l1 = lenOf(s1);
    if (l1 < EPS) continue;
    for (let j = i + 1; j < n; j++) {
      const s2 = segs[j];
      const l2 = lenOf(s2);
      if (l2 < EPS) continue;

      const hit = segmentIntersect(s1.a, s1.b, s2.a, s2.b, 1e-7);
      if (hit) {
        cuts[i].push(hit.t);
        cuts[j].push(hit.u);
      }

      // Each endpoint of one segment projected onto the other.
      const probe = (seg: RawSeg, l: number, p: Vec2): number | null => {
        const t = dot(sub(p, seg.a), sub(seg.b, seg.a)) / (l * l);
        if (t <= 1e-6 || t >= 1 - 1e-6) return null;
        const q = { x: seg.a.x + (seg.b.x - seg.a.x) * t, y: seg.a.y + (seg.b.y - seg.a.y) * t };
        return dist(q, p) <= EPS_ON ? t : null;
      };
      for (const p of [s2.a, s2.b]) {
        const t = probe(s1, l1, p);
        if (t !== null) cuts[i].push(t);
      }
      for (const p of [s1.a, s1.b]) {
        const u = probe(s2, l2, p);
        if (u !== null) cuts[j].push(u);
      }
    }
  }

  const out: RawSeg[] = [];
  for (let i = 0; i < n; i++) {
    const { a, b } = segs[i];
    const ts = Array.from(new Set(cuts[i].map((t) => Math.min(1, Math.max(0, t))))).sort((x, y) => x - y);
    for (let k = 0; k + 1 < ts.length; k++) {
      if (ts[k + 1] - ts[k] < 1e-9) continue;
      const p = { x: a.x + (b.x - a.x) * ts[k], y: a.y + (b.y - a.y) * ts[k] };
      const q = { x: a.x + (b.x - a.x) * ts[k + 1], y: a.y + (b.y - a.y) * ts[k + 1] };
      if (dist2(p, q) > 1e-12) out.push({ a: p, b: q });
    }
  }
  return out;
}

/** Spatial hash for node welding. */
class NodeBucket {
  nodes: Vec2[] = [];
  private grid = new Map<string, number[]>();
  constructor(private cell: number) {}

  private key(ix: number, iy: number): string {
    return ix + ',' + iy;
  }

  add(p: Vec2): number {
    const ix = Math.floor(p.x / this.cell);
    const iy = Math.floor(p.y / this.cell);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const list = this.grid.get(this.key(ix + dx, iy + dy));
        if (!list) continue;
        for (const id of list) {
          if (dist2(this.nodes[id], p) <= this.cell * this.cell) return id;
        }
      }
    }
    const id = this.nodes.length;
    this.nodes.push(p);
    const k = this.key(ix, iy);
    const bucket = this.grid.get(k);
    if (bucket) bucket.push(id);
    else this.grid.set(k, [id]);
    return id;
  }
}

interface HalfEdge {
  from: number;
  to: number;
  twin: number;
  next: number;
  face: number;
}

export function buildArrangement(paths: SketchPath[], snapCell = 0.01): Arrangement {
  const raw: RawSeg[] = [];
  for (const path of paths) {
    const pts = path.closed ? cleanRing(path.pts, 0.005) : path.pts.slice();
    if (pts.length < 2) continue;
    for (let i = 0; i + 1 < pts.length; i++) {
      raw.push({ a: pts[i], b: pts[i + 1] });
    }
    if (path.closed && pts.length >= 3) raw.push({ a: pts[pts.length - 1], b: pts[0] });
  }
  const inputSegments = raw.length;
  const split = splitSegments(raw);
  const bucket = new NodeBucket(Math.max(snapCell, 1e-4));
  const edgeSet = new Set<string>();
  let edges: Array<[number, number]> = [];
  for (const s of split) {
    const a = bucket.add(s.a);
    const b = bucket.add(s.b);
    if (a === b) continue;
    const key = a < b ? a + ':' + b : b + ':' + a;
    if (edgeSet.has(key)) continue;
    edgeSet.add(key);
    edges.push([a, b]);
  }
  const nodes = bucket.nodes;

  // The node bucket welds with a small radius, but the welder returns the
  // first node within the cell — not the nearest — so an endpoint can be
  // mapped to a node up to `snapCell` away. That leaves 0.02 mm slivers in the
  // face rings. Weld again at the manufacturing tolerance: two nodes 0.1 mm
  // apart are physically the same point in a leaded window, and collapsing
  // them keeps every shared boundary bit-identical.
  weldNodes(nodes, edges, Math.max(snapCell, 0.1));

  // Open lead ends cannot bound a region. Prune them iteratively so the face
  // traversal only ever walks closed cycles, and report them as warnings.
  const pruned = pruneDangling(nodes, edges);
  edges = pruned.edges;

  const faces = traverseFaces(nodes, edges);
  return {
    nodes,
    edges,
    faces,
    dangling: pruned.positions,
    stats: { inputSegments, splitSegments: split.length, nodes: nodes.length, faces: faces.length },
  };
}

/**
 * Collapse nodes that are within `tol` of each other into one representative at
 * their average position. Edges are remapped in place; loops are dropped.
 */
function weldNodes(nodes: Vec2[], edges: Array<[number, number]>, tol: number): void {
  const parent = nodes.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  const cell = Math.max(tol, 1e-4);
  const grid = new Map<string, number[]>();
  nodes.forEach((p, i) => {
    const k = Math.floor(p.x / cell) + ',' + Math.floor(p.y / cell);
    const list = grid.get(k);
    if (list) list.push(i);
    else grid.set(k, [i]);
  });
  nodes.forEach((p, i) => {
    const ix = Math.floor(p.x / cell);
    const iy = Math.floor(p.y / cell);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (const j of grid.get(ix + dx + ',' + (iy + dy)) ?? []) {
          if (j >= i) continue;
          if (dist2(nodes[j], p) <= cell * cell) {
            const a = find(i);
            const b = find(j);
            if (a !== b) parent[Math.max(a, b)] = Math.min(a, b);
          }
        }
      }
    }
  });
  // average each cluster's position
  const sum = new Map<number, { x: number; y: number; n: number }>();
  nodes.forEach((p, i) => {
    const r = find(i);
    const s = sum.get(r) ?? { x: 0, y: 0, n: 0 };
    s.x += p.x;
    s.y += p.y;
    s.n++;
    sum.set(r, s);
  });
  for (const [root, s] of sum) {
    nodes[root] = { x: s.x / s.n, y: s.y / s.n };
  }
  for (let e = 0; e < edges.length; e++) {
    edges[e] = [find(edges[e][0]), find(edges[e][1])];
  }
  // drop loops and duplicate edges caused by the weld
  const seen = new Set<string>();
  const out: Array<[number, number]> = [];
  for (const [a, b] of edges) {
    if (a === b) continue;
    const key = a < b ? a + ':' + b : b + ':' + a;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push([a, b]);
  }
  edges.length = 0;
  edges.push(...out);
}

function pruneDangling(
  nodes: Vec2[],
  edges: Array<[number, number]>,
): { edges: Array<[number, number]>; positions: Vec2[] } {
  let cur = edges.slice();
  const positions: Vec2[] = [];
  for (;;) {
    const deg = new Map<number, number>();
    for (const [a, b] of cur) {
      deg.set(a, (deg.get(a) ?? 0) + 1);
      deg.set(b, (deg.get(b) ?? 0) + 1);
    }
    const keep: Array<[number, number]> = [];
    let removed = 0;
    for (const [a, b] of cur) {
      if ((deg.get(a) ?? 0) <= 1 || (deg.get(b) ?? 0) <= 1) {
        removed++;
        for (const id of [a, b]) {
          if ((deg.get(id) ?? 0) <= 1) positions.push(nodes[id]);
        }
      } else keep.push([a, b]);
    }
    if (removed === 0) break;
    cur = keep;
  }
  return { edges: cur, positions };
}

function traverseFaces(nodes: Vec2[], edges: Array<[number, number]>): Face[] {
  const m = edges.length;
  if (m === 0) return [];
  const halves: HalfEdge[] = [];
  for (let i = 0; i < m; i++) {
    halves.push({ from: edges[i][0], to: edges[i][1], twin: -1, next: -1, face: -1 });
    halves.push({ from: edges[i][1], to: edges[i][0], twin: -1, next: -1, face: -1 });
  }
  for (let i = 0; i < m; i++) {
    halves[2 * i].twin = 2 * i + 1;
    halves[2 * i + 1].twin = 2 * i;
  }

  // outgoing half-edges per node, sorted by angle
  const outgoing: number[][] = nodes.map(() => []);
  for (let h = 0; h < halves.length; h++) outgoing[halves[h].from].push(h);
  const angle = (h: number) => {
    const { from, to } = halves[h];
    return Math.atan2(nodes[to].y - nodes[from].y, nodes[to].x - nodes[from].x);
  };
  const slot = new Map<number, number>();
  for (const list of outgoing) {
    list.sort((a, b) => angle(a) - angle(b));
    list.forEach((h, i) => slot.set(h, i));
  }

  for (let h = 0; h < halves.length; h++) {
    const list = outgoing[halves[h].to];
    const twin = halves[h].twin;
    const i = slot.get(twin)!;
    // the edge immediately clockwise from the reverse direction
    halves[h].next = list[(i - 1 + list.length) % list.length];
  }

  const cycles: { pts: Vec2[]; area: number }[] = [];
  const seen = new Uint8Array(halves.length);
  for (let h = 0; h < halves.length; h++) {
    if (seen[h]) continue;
    let cur = h;
    const pts: Vec2[] = [];
    let guard = 0;
    do {
      seen[cur] = 1;
      pts.push(nodes[halves[cur].from]);
      cur = halves[cur].next;
      if (++guard > halves.length + 2) break;
    } while (cur !== h);
    if (pts.length >= 3) {
      const a = signedArea(pts);
      if (Math.abs(a) > 1e-4) cycles.push({ pts, area: a });
    }
  }

  // Positive cycles are bounded faces. Negative cycles are the "outside" of
  // one component: either the unbounded exterior (discard) or a hole in a
  // larger face (attach to the smallest positive cycle containing it). This
  // nesting rule also handles disconnected components — e.g. rose-window rings
  // that are not bridged to each other.
  const outers = cycles.filter((c) => c.area > 0).sort((a, b) => a.area - b.area);
  const negatives = cycles.filter((c) => c.area < 0);

  const faces: Face[] = outers.map((c) => ({
    outer: c.pts,
    holes: [],
    area: c.area,
    rings: [c.pts],
  }));

  const smallestContainingOuter = (probe: Vec2): number => {
    for (let i = 0; i < outers.length; i++) {
      // outers is sorted small→large, so the first hit is the smallest
      if (pointInRing(probe, outers[i].pts)) return i;
    }
    return -1;
  };

  for (const hole of negatives) {
    // Probe just *outside* the hole cycle: the face a hole bounds is on the
    // far side of the hole, not inside it (an island of glass may sit inside
    // the hole and must not be mistaken for the hole's owner).
    const probe = pointJustOutside(hole.pts);
    if (!probe) continue;
    const best = smallestContainingOuter(probe);
    if (best >= 0) {
      faces[best].holes.push(hole.pts);
      faces[best].rings.push(hole.pts);
      faces[best].area += hole.area;
    }
  }

  return faces;
}

/** A point strictly inside a cycle (used to decide which face a hole belongs to). */
function interiorPoint(pts: Vec2[]): Vec2 {
  // The cycle centroid works for convex-ish shapes; fall back to nudging from
  // the first edge midpoint if the centroid lands outside.
  const c = pts.reduce((acc, p) => ({ x: acc.x + p.x / pts.length, y: acc.y + p.y / pts.length }), { x: 0, y: 0 });
  if (pointInRing(c, pts)) return c;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const dx = b.y - a.y;
    const dy = -(b.x - a.x);
    const l = Math.hypot(dx, dy) || 1;
    for (const k of [0.01, 0.1, 1]) {
      const probe = { x: m.x + (dx / l) * k, y: m.y + (dy / l) * k };
      if (pointInRing(probe, pts)) return probe;
    }
  }
  return c;
}

/**
 * A point just outside a CW hole cycle. The face bounded by that hole lies on
 * the outside of the cycle, so stepping out from an edge midpoint lands in the
 * owning face.
 */
function pointJustOutside(pts: Vec2[]): Vec2 | null {
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    const ex = b.x - a.x;
    const ey = b.y - a.y;
    const el = Math.hypot(ex, ey);
    if (el < 1e-6) continue;
    const nx = -ey / el;
    const ny = ex / el;
    const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    for (const k of [0.02, 0.2, 1]) {
      const probe = { x: m.x + nx * k, y: m.y + ny * k };
      if (!pointInRing(probe, pts)) return probe;
    }
  }
  return null;
}

/** Keep only the faces that are fully inside the given outline. */
export function facesInside(faces: Face[], outline: Vec2[]): Face[] {
  return faces.filter((f) => {
    const c = interiorPoint(f.outer);
    if (!pointInRing(c, outline)) return false;
    // an island's outer may poke out of the outline; require all vertices in
    for (const p of f.outer) if (!pointInRing(p, outline) && !onRing(p, outline)) return false;
    return true;
  });
}

function onRing(p: Vec2, ring: Vec2[], tol = 1e-3): boolean {
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const ab = sub(b, a);
    const l2 = dot(ab, ab);
    if (l2 < 1e-12) continue;
    const t = Math.max(0, Math.min(1, dot(sub(p, a), ab) / l2));
    const q = { x: a.x + ab.x * t, y: a.y + ab.y * t };
    if (dist2(p, q) < tol * tol) return true;
  }
  return false;
}

/** Every node that has three or more incident edges — a lead junction (焊点). */
export function junctions(arr: Arrangement): Vec2[] {
  const deg = new Map<number, number>();
  for (const [a, b] of arr.edges) {
    deg.set(a, (deg.get(a) ?? 0) + 1);
    deg.set(b, (deg.get(b) ?? 0) + 1);
  }
  const out: Vec2[] = [];
  for (const [id, d] of deg) if (d >= 3) out.push(arr.nodes[id]);
  return out;
}

export { simplifyPolyline };
