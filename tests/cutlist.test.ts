import { describe, expect, it } from 'vitest';
import { buildCutList } from '../src/core/cutlist/cutlist';
import { colorDistance, matchGlass } from '../src/core/cutlist/colorMatch';
import { GlassType, Project, FaceMeshData } from '../src/model/types';

const glass = (id: string, color: string, stock: number, cost = 500): GlassType => ({
  id,
  name: id,
  color,
  transmittance: { r: 0.4, g: 0.4, b: 0.4 },
  lightTransmission: 0.4,
  hasBubbles: false,
  texture: 'smooth',
  thickness: { base: 3, variation: 0.2 },
  costPerM2: cost,
  stockM2: stock,
});

const mesh: FaceMeshData = {
  vertices: [
    { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 },
    { x: 200, y: 0 }, { x: 200, y: 100 },
  ],
  faces: [
    [0, 1, 2, 3],
    [1, 4, 5, 2],
  ],
  faceAreas: [10000, 10000],
  facePerimeters: [400, 400],
  issues: [],
  totalFaceArea: 20000,
  boundaryArea: 20000,
  areaConservationError: 0,
  allCuttable: true,
  lead: { edges: [], joints: [], totalLength: 0 },
  builtAt: 0,
};

const project = {
  id: 'p',
  assignments: { 0: 'g1', 1: 'g2' },
} as unknown as Project;

describe('下料单', () => {
  it('逐块编号、损耗加成、按玻璃汇总', () => {
    const lib = [glass('g1', '#ff0000', 1), glass('g2', '#00ff00', 1)];
    const cut = buildCutList(project, mesh, lib, { wasteRate: 0.12, minBlankMm2: 0 });
    expect(cut.rows).toHaveLength(2);
    expect(cut.rows[0].areaM2).toBeCloseTo(0.01, 6);
    expect(cut.rows[0].areaWithWasteM2).toBeCloseTo(0.0112, 6);
    expect(cut.byGlass).toHaveLength(2);
    expect(cut.totalAreaM2).toBeCloseTo(0.02, 6);
  });

  it('库存不足时正确预警', () => {
    const lib = [glass('g1', '#ff0000', 0.005), glass('g2', '#00ff00', 1)];
    const cut = buildCutList(project, mesh, lib, { wasteRate: 0.12, minBlankMm2: 0 });
    const g1 = cut.byGlass.find((g) => g.glassId === 'g1')!;
    expect(g1.enoughStock).toBe(false);
  });

  it('未分配玻璃归入未指定组并标记缺料', () => {
    const lib = [glass('g1', '#ff0000', 1)];
    const p = { id: 'p', assignments: { 0: 'g1' } } as unknown as Project;
    const cut = buildCutList(p, mesh, lib, { wasteRate: 0.12, minBlankMm2: 0 });
    const unassigned = cut.byGlass.find((g) => g.glassId === '__unassigned__');
    expect(unassigned).toBeTruthy();
    expect(unassigned!.enoughStock).toBe(false);
  });

  it('最小备料面积兜底生效（小块也要占一块最小料）', () => {
    const lib = [glass('g1', '#ff0000', 1)];
    const tinyMesh: FaceMeshData = {
      ...mesh,
      faceAreas: [100, 100], // 每块仅 100mm²
      totalFaceArea: 200,
      boundaryArea: 200,
    };
    const p = { id: 'p', assignments: {} } as unknown as Project;
    const cut = buildCutList(p, tinyMesh, lib, { wasteRate: 0.12, minBlankMm2: 2500 });
    // 100*1.12=112 < 2500，故备料取 2500mm² = 0.0025m²
    expect(cut.rows[0].areaWithWasteM2).toBeCloseTo(0.0025, 6);
  });
});

describe('修补配色', () => {
  it('相同颜色色距为 0，差异颜色色距为正', () => {
    expect(colorDistance('#ff0000', '#ff0000')).toBeCloseTo(0, 5);
    expect(colorDistance('#ffffff', '#000000')).toBeGreaterThan(80);
  });

  it('匹配结果按相似度升序，排除参照自身', () => {
    const ref = glass('ref', '#3366aa', 1);
    const lib = [ref, glass('a', '#3367ab', 1), glass('b', '#ff00ff', 1), glass('c', '#225599', 1)];
    const matches = matchGlass(ref, lib, 3);
    expect(matches.every((m) => m.glass.id !== 'ref')).toBe(true);
    expect(matches).toHaveLength(3);
    for (let i = 1; i < matches.length; i++) {
      expect(matches[i - 1].score).toBeLessThanOrEqual(matches[i].score);
    }
  });
});
