/**
 * 铅条（came）网络与焊点生成。
 * 平面图的每条无向边对应一根铅条；顶点处按度数生成焊点：
 * - 度 2 且近直线：通条，仅做小接缝；
 * - 度 ≥3 或明显折角：标准焊斑；
 * 焊点支持拖拽：拖拽只改变焊斑的渲染位置（offset），玻璃切割几何仍锁定在顶点，
 * 保证「好看的焊点调整」不会破坏块的可切割性。
 */
import { PlanarGraph } from './planar';
import { Vec2, dist, normalize, sub } from './vec';

export interface LeadOptions {
  /** 铅条面宽 mm（H 型铅条两翼外宽） */
  cameWidth: number;
  /** 焊斑半径 mm */
  jointRadius: number;
  /** 度 2 顶点视为折角的最小转角（度） */
  bendAngleDeg: number;
}

export const DEFAULT_LEAD_OPTIONS: LeadOptions = {
  cameWidth: 5,
  jointRadius: 4,
  bendAngleDeg: 12,
};

export interface LeadEdge {
  id: string;
  u: number;
  v: number;
  width: number;
  length: number;
  /** 中心线端点 */
  centerA: Vec2;
  centerB: Vec2;
  /** 两翼轮廓（渲染用） */
  outline: [Vec2, Vec2, Vec2, Vec2];
}

export type JointKind = 'through' | 'corner' | 'junction' | 'boundary';

export interface LeadJoint {
  id: string;
  vertexIndex: number;
  /** 顶点（切割几何锁定点） */
  base: Vec2;
  /** 当前焊斑位置 = base + offset，可拖拽 */
  pos: Vec2;
  offset: Vec2;
  degree: number;
  kind: JointKind;
  radius: number;
  /** 关联的铅条 id */
  edges: string[];
  onBoundary: boolean;
}

export interface LeadNetwork {
  edges: LeadEdge[];
  joints: LeadJoint[];
  totalLength: number;
}

function edgeId(u: number, v: number) {
  return u < v ? `e-${u}-${v}` : `e-${v}-${u}`;
}

export function buildLeadNetwork(
  graph: PlanarGraph,
  boundarySet: Set<number>,
  options: LeadOptions = DEFAULT_LEAD_OPTIONS,
): LeadNetwork {
  const { vertices, adj, edges } = graph;
  const leadEdges: LeadEdge[] = [];

  for (const [u, v] of edges) {
    const a = vertices[u];
    const b = vertices[v];
    const d = sub(b, a);
    const L = Math.hypot(d.x, d.y) || 1;
    const n = normalize({ x: -d.y / L, y: d.x / L });
    const half = options.cameWidth / 2;
    leadEdges.push({
      id: edgeId(u, v),
      u,
      v,
      width: options.cameWidth,
      length: L,
      centerA: a,
      centerB: b,
      outline: [
        { x: a.x + n.x * half, y: a.y + n.y * half },
        { x: b.x + n.x * half, y: b.y + n.y * half },
        { x: b.x - n.x * half, y: b.y - n.y * half },
        { x: a.x - n.x * half, y: a.y - n.y * half },
      ],
    });
  }

  const edgeById = new Map(leadEdges.map((e) => [e.id, e]));
  const joints: LeadJoint[] = [];
  for (let i = 0; i < vertices.length; i++) {
    const neighbors = adj[i];
    const degree = neighbors.length;
    const onBoundary = boundarySet.has(i);
    let kind: JointKind;
    if (onBoundary) kind = 'boundary';
    else if (degree >= 3) kind = 'junction';
    else if (degree === 2) {
      const d1 = sub(vertices[i], vertices[neighbors[0]]);
      const d2 = sub(vertices[neighbors[1]], vertices[i]);
      const turn = Math.abs(
        (Math.atan2(d1.x * d2.y - d1.y * d2.x, d1.x * d2.x + d1.y * d2.y) * 180) / Math.PI,
      );
      kind = turn > options.bendAngleDeg ? 'corner' : 'through';
    } else {
      kind = 'junction';
    }
    const incident = neighbors.map((w) => edgeById.get(edgeId(i, w))!).filter(Boolean);
    const radius = kind === 'junction' ? options.jointRadius * 1.25 : options.jointRadius;
    joints.push({
      id: `j-${i}`,
      vertexIndex: i,
      base: { ...vertices[i] },
      pos: { ...vertices[i] },
      offset: { x: 0, y: 0 },
      degree,
      kind,
      radius,
      edges: incident.map((e) => e.id),
      onBoundary,
    });
  }

  return {
    edges: leadEdges,
    joints,
    totalLength: leadEdges.reduce((s, e) => s + e.length, 0),
  };
}

/** 拖拽焊点：限制偏移范围（不超过相邻最短铅条的 1/3，避免焊斑飞出铅条） */
export function moveJoint(joint: LeadJoint, graph: PlanarGraph, target: Vec2): LeadJoint {
  const base = joint.base;
  let dx = target.x - base.x;
  let dy = target.y - base.y;
  let maxShift = Infinity;
  for (const w of graph.adj[joint.vertexIndex]) {
    maxShift = Math.min(maxShift, dist(base, graph.vertices[w]) / 3);
  }
  if (!isFinite(maxShift)) maxShift = 0;
  const d = Math.hypot(dx, dy);
  if (d > maxShift && d > 0) {
    dx = (dx / d) * maxShift;
    dy = (dy / d) * maxShift;
  }
  return {
    ...joint,
    offset: { x: dx, y: dy },
    pos: { x: base.x + dx, y: base.y + dy },
  };
}
