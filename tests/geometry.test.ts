import { describe, expect, it } from 'vitest';
import { buildPlanarGraph, enumerateFaces, interiorFaces, clipSegmentToPolygon } from '../src/core/geometry/planar';
import { polygonArea, Vec2, dist } from '../src/core/geometry/vec';
import { validateFaces, interiorAngles } from '../src/core/geometry/validation';
import { buildLeadNetwork, moveJoint } from '../src/core/geometry/lead';

// 1000×1000 的方形窗洞
const square: Vec2[] = [
  { x: 0, y: 0 },
  { x: 1000, y: 0 },
  { x: 1000, y: 1000 },
  { x: 0, y: 1000 },
];

describe('PSLG 面遍历', () => {
  it('单条对角线把方块切成两个三角形，面积守恒', () => {
    const edges = [{ a: { x: 0, y: 0 }, b: { x: 1000, y: 1000 } }];
    const { graph } = buildPlanarGraph(edges, square);
    const faces = interiorFaces(enumerateFaces(graph));
    expect(faces).toHaveLength(2);
    const total = faces.reduce((s, f) => s + Math.abs(f.signedArea), 0);
    expect(total).toBeCloseTo(1e6, 3);
  });

  it('十字交叉线产生交点切开，得到 4 块，无自交', () => {
    const edges = [
      { a: { x: 0, y: 500 }, b: { x: 1000, y: 500 } },
      { a: { x: 500, y: 0 }, b: { x: 500, y: 1000 } },
    ];
    const { graph } = buildPlanarGraph(edges, square);
    // 中心交点必须是显式顶点
    expect(graph.vertices.some((p) => dist(p, { x: 500, y: 500 }) < 0.01)).toBe(true);
    const faces = interiorFaces(enumerateFaces(graph));
    expect(faces).toHaveLength(4);
    const total = faces.reduce((s, f) => s + Math.abs(f.signedArea), 0);
    expect(total).toBeCloseTo(1e6, 3);
    // 每个面都必须是简单四边形
    for (const f of faces) {
      expect(f.verts.length).toBe(4);
      expect(f.signedArea).toBeGreaterThan(0);
    }
  });

  it('T 型接头被正确切开，面数与面积守恒', () => {
    const edges = [
      { a: { x: 0, y: 500 }, b: { x: 1000, y: 500 } },
      { a: { x: 500, y: 500 }, b: { x: 500, y: 1000 } },
    ];
    const { graph } = buildPlanarGraph(edges, square);
    const faces = interiorFaces(enumerateFaces(graph));
    expect(faces).toHaveLength(3);
    expect(faces.reduce((s, f) => s + Math.abs(f.signedArea), 0)).toBeCloseTo(1e6, 3);
  });

  it('多条随机线段铺满窗洞：块面积之和 = 窗洞面积（缝隙/重叠不变量）', () => {
    // 固定“随机”种子，保证可复现
    let seed = 42;
    const rnd = () => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };
    const edges = Array.from({ length: 12 }, () => {
      // 端点取在边界或内部，保证连线在窗洞范围内
      const pts = [0, 1000];
      const pick = () => pts[Math.floor(rnd() * 2)];
      const a: Vec2 = { x: rnd() * 1000, y: pick() };
      const b: Vec2 = { x: rnd() * 1000, y: pick() };
      return { a, b };
    });
    const { graph } = buildPlanarGraph(edges, square);
    const faces = interiorFaces(enumerateFaces(graph));
    expect(faces.length).toBeGreaterThan(4);
    const report = validateFaces(faces, graph.vertices, square);
    expect(report.areaConservationError).toBeLessThan(1e-9);
  });

  it('共线重叠边不会产生零面积面', () => {
    const edges = [
      { a: { x: 0, y: 500 }, b: { x: 600, y: 500 } },
      { a: { x: 400, y: 500 }, b: { x: 1000, y: 500 } },
    ];
    const { graph } = buildPlanarGraph(edges, square);
    const faces = interiorFaces(enumerateFaces(graph));
    expect(faces.every((f) => Math.abs(f.signedArea) > 1e-6)).toBe(true);
    expect(faces.reduce((s, f) => s + Math.abs(f.signedArea), 0)).toBeCloseTo(1e6, 3);
  });

  it('伸出窗洞的线被裁剪到窗洞内', () => {
    const parts = clipSegmentToPolygon(
      { a: { x: -200, y: 500 }, b: { x: 1200, y: 500 } },
      square,
    );
    expect(parts).toHaveLength(1);
    expect(parts[0].a.x).toBeCloseTo(0);
    expect(parts[0].b.x).toBeCloseTo(1000);
  });
});

describe('可切割性校验', () => {
  it('锐角三角形报尖角错误', () => {
    // 顶点 (0,0) 处夹角约 10° 的瘦长三角形，CCW 排序
    const skinny: Vec2[] = [
      { x: 0, y: 0 },
      { x: 200, y: 0 },
      { x: 197, y: 35 },
    ];
    const angles = interiorAngles(skinny);
    // 该三角形最小角约 10°（在 (197,35) 处）
    expect(Math.min(...angles)).toBeLessThan(25);
    const report = validateFaces(
      [{ verts: [0, 1, 2], signedArea: polygonArea(skinny) }],
      skinny,
      square,
    );
    expect(report.allCuttable).toBe(false);
    expect(report.issues.some((i) => i.kind === 'sharp-angle')).toBe(true);
  });

  it('规则矩形块通过校验', () => {
    const rect: Vec2[] = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 80 },
      { x: 0, y: 80 },
    ];
    const report = validateFaces(
      [{ verts: [0, 1, 2, 3], signedArea: polygonArea(rect) }],
      rect,
      square,
    );
    expect(report.allCuttable).toBe(true);
  });

  it('L 形凹多边形的深内凹被检出', () => {
    // CCW L 形，凹点 (50,50) 处内角 270°
    const lshape: Vec2[] = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 50 },
      { x: 50, y: 50 },
      { x: 50, y: 100 },
      { x: 0, y: 100 },
    ];
    const angles = interiorAngles(lshape);
    const reflex = angles[3];
    expect(reflex).toBeGreaterThan(240);
  });
});

describe('铅条网络', () => {
  it('十字线生成内部 4 根铅条（另含被交点切开的 8 根边界铅条）与中心 junction 焊点', () => {
    const edges = [
      { a: { x: 0, y: 500 }, b: { x: 1000, y: 500 } },
      { a: { x: 500, y: 0 }, b: { x: 500, y: 1000 } },
    ];
    const { graph } = buildPlanarGraph(edges, square);
    const boundarySet = new Set<number>();
    graph.vertices.forEach((p, i) => {
      if (p.x === 0 || p.x === 1000 || p.y === 0 || p.y === 1000) boundarySet.add(i);
    });
    const lead = buildLeadNetwork(graph, boundarySet, { cameWidth: 5, jointRadius: 4, bendAngleDeg: 12 });
    expect(lead.edges.length).toBe(12);
    const center = lead.joints.find((j) => dist(j.base, { x: 500, y: 500 }) < 0.01)!;
    expect(center.kind).toBe('junction');
    expect(center.degree).toBe(4);
  });

  it('焊点拖拽被限制在相邻铅条 1/3 内，且不改切割顶点', () => {
    const edges = [{ a: { x: 0, y: 500 }, b: { x: 1000, y: 500 } }];
    const { graph } = buildPlanarGraph(edges, square);
    const boundarySet = new Set<number>();
    graph.vertices.forEach((_, i) => boundarySet.add(i));
    const lead = buildLeadNetwork(graph, boundarySet);
    const inner = lead.joints[0];
    const moved = moveJoint(inner, graph, { x: inner.base.x + 9999, y: inner.base.y });
    const shift = dist(moved.pos, moved.base);
    expect(shift).toBeLessThanOrEqual(
      Math.min(...graph.adj[moved.vertexIndex].map((w) => dist(graph.vertices[moved.vertexIndex], graph.vertices[w]))) / 3 + 1e-6,
    );
    // 切割几何顶点不动
    expect(graph.vertices[moved.vertexIndex]).toEqual(inner.base);
  });
});
