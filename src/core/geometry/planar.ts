/**
 * PSLG（平面直线图）构建 + 平面嵌入面遍历。
 *
 * 这是「切出来的块都能真切」的数学保证所在：
 * 1. 所有线段两两求交，交点全部显式切开 → 块内部不可能存在穿越的线（无自交）；
 * 2. 点经过容差捕捉，相邻块共享同一组顶点坐标 → 块之间无缝隙；
 * 3. 半边按极角排序后做面遍历，提取的最小面铺满整个窗洞，无重叠无遗漏。
 */
import { LineSeg, Vec2, dist, pointInPolygon, segmentIntersection, sub, polygonArea } from './vec';
import { PointSnapper } from './snap';

export interface RawEdge {
  a: Vec2;
  b: Vec2;
}

export interface PlanarGraph {
  vertices: Vec2[];
  /** 邻接表：每个顶点的相邻顶点索引（无重复） */
  adj: number[][];
  /** 去重后的无向边 */
  edges: Array<[number, number]>;
}

export interface BuildResult {
  graph: PlanarGraph;
  /** 被丢弃的悬线（端点未与任何线相接的零贡献边）顶点对，用于提示用户 */
  dangling: Array<[Vec2, Vec2]>;
  /** 被裁剪到窗洞外的边数 */
  clippedOutside: number;
}

/** 把线段裁剪到简单多边形内部：沿边收集交点，保留中点在多边形内的子段 */
export function clipSegmentToPolygon(seg: LineSeg, polygon: Vec2[]): LineSeg[] {
  const cuts: Vec2[] = [seg.a, seg.b];
  const boundary: LineSeg = { a: polygon[0], b: polygon[0] };
  for (let i = 0; i < polygon.length; i++) {
    boundary.a = polygon[i];
    boundary.b = polygon[(i + 1) % polygon.length];
    const hit = segmentIntersection(seg, boundary);
    if (hit && hit.kind !== 3) cuts.push(hit.point);
    if (hit && hit.kind === 3 && hit.overlap) cuts.push(hit.overlap.a, hit.overlap.b);
  }
  const d = sub(seg.b, seg.a);
  const L = Math.hypot(d.x, d.y) || 1;
  cuts.sort((p, q) => ((p.x - seg.a.x) * d.x + (p.y - seg.a.y) * d.y) / L - ((q.x - seg.a.x) * d.x + (q.y - seg.a.y) * d.y) / L);
  const out: LineSeg[] = [];
  for (let i = 0; i < cuts.length - 1; i++) {
    const a = cuts[i];
    const b = cuts[i + 1];
    if (dist(a, b) < 1e-6) continue;
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    if (pointInPolygon(mid, polygon)) out.push({ a, b });
  }
  return out;
}

export function buildPlanarGraph(rawEdges: RawEdge[], boundary: Vec2[], tolerance = 0.25): BuildResult {
  const snapper = new PointSnapper(tolerance);
  const dangling: Array<[Vec2, Vec2]> = [];
  let clippedOutside = 0;

  // 1. 边界与描线统一裁剪到窗洞内
  const kept: LineSeg[] = [];
  const boundaryEdges: LineSeg[] = boundary.map((p, i) => ({ a: p, b: boundary[(i + 1) % boundary.length] }));
  for (const e of boundaryEdges) kept.push(e);
  for (const e of rawEdges) {
    if (dist(e.a, e.b) < 1e-6) continue;
    const parts = clipSegmentToPolygon(e, boundary);
    if (!parts.length) clippedOutside++;
    kept.push(...parts);
  }

  // 2. 端点入捕捉器
  const edgeEnds: number[][] = kept.map((e) => [snapper.add(e.a), snapper.add(e.b)]);

  // 3. 两两求交，把交点也加入捕捉器（交点会在第 4 步沿线重新切分）
  const n = kept.length;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const hit = segmentIntersection(kept[i], kept[j]);
      if (!hit) continue;
      if (hit.kind === 1 || hit.kind === 2) snapper.add(hit.point);
      if (hit.kind === 3 && hit.overlap) {
        snapper.add(hit.overlap.a);
        snapper.add(hit.overlap.b);
      }
    }
  }

  // 4. 每条边收集落在其上的所有顶点，按方向排序后切成子边
  const edgeSet = new Set<number>();
  const adj: number[][] = Array.from({ length: snapper.size }, () => []);
  const vertices = snapper.all.map((p) => ({ ...p }));

  const addEdge = (u: number, w: number) => {
    if (u === w) return;
    const key = u < w ? u * 1000003 + w : w * 1000003 + u;
    if (edgeSet.has(key)) return;
    edgeSet.add(key);
    adj[u].push(w);
    adj[w].push(u);
  };

  for (let i = 0; i < n; i++) {
    const seg = kept[i];
    const onLine: number[] = [];
    for (let idx = 0; idx < snapper.size; idx++) {
      const p = snapper.byIndex(idx);
      const d = sub(seg.b, seg.a);
      const L = Math.hypot(d.x, d.y) || 1;
      const t = ((p.x - seg.a.x) * d.x + (p.y - seg.a.y) * d.y) / (L * L);
      if (t < -1e-9 || t > 1 + 1e-9) continue;
      const proj = { x: seg.a.x + t * d.x, y: seg.a.y + t * d.y };
      if (dist(proj, p) <= tolerance) onLine.push(idx);
    }
    const d = sub(seg.b, seg.a);
    const L = Math.hypot(d.x, d.y) || 1;
    onLine.sort(
      (p, q) =>
        ((snapper.byIndex(p).x - seg.a.x) * d.x + (snapper.byIndex(p).y - seg.a.y) * d.y) / L -
        ((snapper.byIndex(q).x - seg.a.x) * d.x + (snapper.byIndex(q).y - seg.a.y) * d.y) / L,
    );
    for (let k = 0; k < onLine.length - 1; k++) {
      const u = onLine[k];
      const w = onLine[k + 1];
      if (snapper.byIndex(u) === snapper.byIndex(w)) continue;
      addEdge(u, w);
    }
    // 原始描线（非边界）若只产生 0 个有效子边，记为悬线提示
    if (i >= boundaryEdges.length && onLine.length < 2) {
      dangling.push([seg.a, seg.b]);
    }
  }

  const edges: Array<[number, number]> = [];
  for (const key of edgeSet) {
    // 反解 key（key = min*1000003 + max，顶点数远小于 1000003）
    const u = Math.floor(key / 1000003);
    const w = key - u * 1000003;
    edges.push([u, w]);
  }

  return {
    graph: { vertices, adj, edges },
    dangling,
    clippedOutside,
  };
}

export interface Face {
  /** 面上的顶点索引，CCW（内角面） */
  verts: number[];
  /** 有符号面积 mm²，内角面为正，外面为负 */
  signedArea: number;
}

/**
 * 半边面遍历：每个顶点的出边按极角 CCW 排序，
 * next(u→v) = v 处反向边在 CCW 序列中的前一条（顺时针紧邻边）。
 *
 * 处理两类非封闭结构：
 * 1. 悬树（端点度 1 的边）：迭代剥离度 1 顶点，悬边不产生玻璃块，但仍保留在 graph 中供铅条渲染；
 * 2. 桥（两端度≥2 的连接边，如菱形引线）：不会被剥离。面环沿桥过去再折回，环中允许重复顶点，
 *    折返的两段边方向相反、面积贡献抵消，shoelace 面积仍然正确。
 * 正面积环 = 内角面（玻璃块），负面积环 = 外面。
 */
export function enumerateFaces(graph: PlanarGraph): Face[] {
  const { vertices, adj } = graph;
  const angleAt = (u: number, w: number) => Math.atan2(vertices[w].y - vertices[u].y, vertices[w].x - vertices[u].x);

  // 1. 迭代剥离度 1 顶点（悬树），桥两端度≥2 因而保留
  const subAdj: number[][] = adj.map((n) => [...n]);
  const degree = subAdj.map((n) => n.length);
  const queue: number[] = [];
  degree.forEach((d, i) => {
    if (d === 1) queue.push(i);
  });
  const removed = new Set<number>();
  while (queue.length) {
    const u = queue.shift()!;
    if (removed.has(u) || degree[u] === 0) continue;
    removed.add(u);
    degree[u] = 0;
    for (const v of subAdj[u]) {
      if (removed.has(v)) continue;
      subAdj[v] = subAdj[v].filter((x) => x !== u);
      degree[v] = subAdj[v].length;
      if (degree[v] === 1) queue.push(v);
    }
    subAdj[u] = [];
  }

  // 2. 子图出边按极角排序
  const sorted = subAdj.map((neighbors, u) =>
    [...neighbors].sort((a, b) => angleAt(u, a) - angleAt(u, b)),
  );
  const pos = new Map<number, number>();
  const hkey = (u: number, w: number) => u * 1000003 + w;
  for (let u = 0; u < sorted.length; u++) {
    sorted[u].forEach((w, i) => pos.set(hkey(u, w), i));
  }

  const used = new Set<number>();
  const faces: Face[] = [];
  const halfEdgeCount = subAdj.reduce((s, n) => s + n.length, 0);

  for (let u = 0; u < vertices.length; u++) {
    for (const w of sorted[u]) {
      const start = hkey(u, w);
      if (used.has(start)) continue;
      const ring: number[] = [u];
      let curU = u;
      let curW = w;
      used.add(hkey(curU, curW));
      let guard = 0;
      while (guard++ < halfEdgeCount + 4) {
        ring.push(curW);
        const deg = sorted[curW].length;
        const revPos = pos.get(hkey(curW, curU))!;
        const nextW = sorted[curW][(revPos - 1 + deg) % deg];
        curU = curW;
        curW = nextW;
        if (hkey(curU, curW) === start) break;
        used.add(hkey(curU, curW));
      }
      ring.pop(); // 末点等于首点
      if (ring.length < 3) continue;
      // 注意：不做顶点去重——桥的合法折返会让顶点重复，但面积计算依然正确
      const poly = ring.map((i) => vertices[i]);
      const sa = polygonArea(poly) * (ringAreaSign(ring, vertices) > 0 ? 1 : -1);
      if (Math.abs(sa) < 1e-6) continue;
      faces.push({ verts: ring, signedArea: sa });
    }
  }
  return faces;
}

/**
 * 检测剥离悬树后的孤立闭合环（不与边界连通的独立分量）。
 * 这种结构会让面积无法守恒，需要提示用户把该环用引线连到主结构。
 * 返回孤立分量包含的顶点索引（每个分量一组）。
 */
export function findIsolatedLoopComponents(graph: PlanarGraph, boundarySet: Set<number>): number[][] {
  const { adj } = graph;
  // 先剥离度 1 悬树
  const subAdj = adj.map((n) => [...n]);
  const degree = subAdj.map((n) => n.length);
  const q: number[] = [];
  degree.forEach((d, i) => d === 1 && q.push(i));
  const removed = new Set<number>();
  while (q.length) {
    const u = q.shift()!;
    if (removed.has(u) || degree[u] === 0) continue;
    removed.add(u);
    degree[u] = 0;
    for (const v of subAdj[u]) {
      if (removed.has(v)) continue;
      subAdj[v] = subAdj[v].filter((x) => x !== u);
      degree[v] = subAdj[v].length;
      if (degree[v] === 1) q.push(v);
    }
    subAdj[u] = [];
  }
  // BFS 找连通分量
  const seen = new Set<number>();
  const isolated: number[][] = [];
  for (let s = 0; s < subAdj.length; s++) {
    if (seen.has(s) || subAdj[s].length === 0) continue;
    const comp: number[] = [];
    const queue = [s];
    seen.add(s);
    let touchesBoundary = false;
    while (queue.length) {
      const u = queue.shift()!;
      comp.push(u);
      if (boundarySet.has(u)) touchesBoundary = true;
      for (const v of subAdj[u]) {
        if (!seen.has(v)) {
          seen.add(v);
          queue.push(v);
        }
      }
    }
    if (!touchesBoundary) isolated.push(comp);
  }
  return isolated;
}

function ringAreaSign(ring: number[], verts: Vec2[]): number {
  let s = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = verts[ring[i]];
    const b = verts[ring[(i + 1) % ring.length]];
    s += a.x * b.y - b.x * a.y;
  }
  return s;
}

/** 只保留内角面（玻璃块），外面（负面积）剔除 */
export function interiorFaces(faces: Face[], minArea = 1e-6): Face[] {
  return faces.filter((f) => f.signedArea > minArea);
}
