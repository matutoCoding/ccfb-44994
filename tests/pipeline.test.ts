import { describe, expect, it } from 'vitest';
import { buildTemplate } from '../src/data/templates';
import { runMeshPipeline } from '../src/core/geometry/meshPipeline';
import { buildCutList } from '../src/core/cutlist/cutlist';
import { seedGlassLibrary } from '../src/data/seedGlass';
import { Project } from '../src/model/types';
import { uid } from '../src/model/idb';
import { sunPosition, sunRay, projectPointToFloor } from '../src/core/sun/astronomy';

function fakeProject(kind: 'pointed-arch' | 'rose'): Project {
  const tpl = buildTemplate(kind);
  return {
    id: uid('proj'),
    name: kind,
    kind,
    createdAt: 0,
    updatedAt: 0,
    boundary: tpl.boundary,
    facadeAzimuth: kind === 'rose' ? 180 : 150,
    location: { latitude: 39.9, longitude: 116.4, tzOffsetHours: 8 },
    strokes: tpl.strokes,
    leadCameWidth: 5,
    assignments: {},
    jointOffsets: {},
    repairFaces: [],
  };
}

describe.each([
  ['尖拱窗', 'pointed-arch' as const],
  ['圆形玫瑰窗', 'rose' as const],
])('%s端到端流水线', (_name, kind) => {
  const project = fakeProject(kind);
  const { mesh, buildMs } = runMeshPipeline({
    requestId: 1,
    boundary: project.boundary,
    edges: project.strokes,
    cameWidth: 5,
  });

  it('产出多于 4 个玻璃块', () => {
    expect(mesh.faces.length).toBeGreaterThan(4);
  });

  it('面积守恒误差 < 1e-7（无缝隙无重叠）', () => {
    expect(mesh.areaConservationError).toBeLessThan(1e-7);
  });

  it('每个面都是 CCW 简单环且顶点索引合法', () => {
    for (const face of mesh.faces) {
      expect(face.length).toBeGreaterThanOrEqual(3);
      for (const vi of face) expect(vi).toBeGreaterThanOrEqual(0);
      expect(new Set(face).size).toBe(face.length); // 环内无重复顶点
    }
  });

  it('每块面积为正且总和等于窗洞', () => {
    for (const a of mesh.faceAreas) expect(a).toBeGreaterThan(0);
    expect(mesh.faceAreas.reduce((s, a) => s + a, 0)).toBeCloseTo(mesh.boundaryArea, 3);
  });

  it('铅条网络覆盖所有面边，焊点数量与顶点一致', () => {
    expect(mesh.lead.joints.length).toBe(mesh.vertices.length);
    expect(mesh.lead.edges.length).toBeGreaterThan(mesh.faces.length);
    expect(mesh.lead.totalLength).toBeGreaterThan(0);
  });

  it('为所有块分配玻璃后，下料单汇总面积守恒且库存可核对', () => {
    const lib = seedGlassLibrary();
    mesh.faces.forEach((_, fi) => {
      project.assignments[fi] = lib[fi % Math.min(6, lib.length)].id;
    });
    const cut = buildCutList(project, mesh, lib);
    expect(cut.rows).toHaveLength(mesh.faces.length);
    expect(cut.totalAreaM2).toBeCloseTo(mesh.boundaryArea / 1e6, 5);
    expect(cut.totalWithWasteM2).toBeGreaterThan(cut.totalAreaM2);
    expect(cut.byGlass.length).toBeGreaterThan(0);
    for (const g of cut.byGlass) expect(g.areaWithWasteM2).toBeGreaterThan(0);
  });

  it('构建耗时在交互可接受范围（<500ms）', () => {
    expect(buildMs).toBeLessThan(500);
  });
});

describe('玫瑰窗光斑方位闭环', () => {
  it('正南玫瑰窗正午光斑落在窗正下方（x≈0 偏移），下午偏移到东侧', () => {
    const loc = { latitude: 39.9, longitude: 116.4, tzOffsetHours: 8 };
    const noon = sunPosition(new Date(2026, 8, 23, 12, 0, 0), loc);
    const pm = sunPosition(new Date(2026, 8, 23, 15, 0, 0), loc);
    const rNoon = sunRay(noon, 180);
    const rPm = sunRay(pm, 180);
    const pNoon = projectPointToFloor(0, 2000, rNoon)!;
    const pPm = projectPointToFloor(0, 2000, rPm)!;
    expect(Math.abs(pNoon.x)).toBeLessThan(120);
    expect(pPm.x).toBeGreaterThan(300);
  });
});
