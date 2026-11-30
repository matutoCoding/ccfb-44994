/** 下料单：每块玻璃编号、面积、损耗，按玻璃种类汇总 */
import { CutListRow, CutListSummary, FaceMeshData, GlassType, Project } from '../../model/types';

export interface CutListOptions {
  /** 切割损耗率（默认 12%：掰片余量、磨边、破损补片） */
  wasteRate: number;
  /** 单块最小备料面积 mm²（再小也要占一块料） */
  minBlankMm2: number;
}

export const DEFAULT_CUT_OPTIONS: CutListOptions = {
  wasteRate: 0.12,
  minBlankMm2: 2500, // 50×50mm
};

export function buildCutList(
  project: Project,
  mesh: FaceMeshData,
  glassLib: GlassType[],
  options: CutListOptions = DEFAULT_CUT_OPTIONS,
): CutListSummary {
  const glassById = new Map(glassLib.map((g) => [g.id, g]));
  const unassigned: GlassType = {
    id: '__unassigned__',
    name: '未指定玻璃',
    color: '#9aa0a6',
    transmittance: { r: 0.6, g: 0.6, b: 0.6 },
    lightTransmission: 0.6,
    hasBubbles: false,
    texture: 'smooth',
    thickness: { base: 3, variation: 0 },
    costPerM2: 0,
    stockM2: 0,
    note: '请在选玻璃页为该块指定玻璃',
  };

  const rows: CutListRow[] = mesh.faces.map((_, faceIndex) => {
    const glassId = project.assignments[faceIndex] ?? '__unassigned__';
    const glass = glassById.get(glassId) ?? unassigned;
    const areaMm2 = mesh.faceAreas[faceIndex] ?? 0;
    const blankMm2 = Math.max(areaMm2 * (1 + options.wasteRate), options.minBlankMm2);
    return {
      faceIndex,
      glassId,
      glassName: glass.name,
      color: glass.color,
      areaM2: areaMm2 / 1e6,
      areaWithWasteM2: blankMm2 / 1e6,
      perimeterM: (mesh.facePerimeters[faceIndex] ?? 0) / 1000,
      quantity: 1,
    };
  });

  const groups = new Map<string, CutListRow[]>();
  for (const row of rows) {
    const arr = groups.get(row.glassId) ?? [];
    arr.push(row);
    groups.set(row.glassId, arr);
  }

  const byGlass = [...groups.entries()].map(([glassId, list]) => {
    const glass = glassById.get(glassId) ?? unassigned;
    const areaM2 = list.reduce((s, r) => s + r.areaM2, 0);
    const areaWithWasteM2 = list.reduce((s, r) => s + r.areaWithWasteM2, 0);
    const cost = areaWithWasteM2 * glass.costPerM2;
    return {
      glassId,
      glassName: glass.name,
      color: glass.color,
      count: list.length,
      areaM2,
      areaWithWasteM2,
      cost,
      stockM2: glass.stockM2,
      enoughStock: glass.id === '__unassigned__' ? false : glass.stockM2 >= areaWithWasteM2,
    };
  });

  const totalAreaM2 = rows.reduce((s, r) => s + r.areaM2, 0);
  const totalWithWasteM2 = rows.reduce((s, r) => s + r.areaWithWasteM2, 0);
  return {
    rows: rows.sort((a, b) => a.faceIndex - b.faceIndex),
    byGlass: byGlass.sort((a, b) => b.areaWithWasteM2 - a.areaWithWasteM2),
    totalAreaM2,
    totalWithWasteM2,
    totalCost: byGlass.reduce((s, g) => s + g.cost, 0),
    wasteRate: options.wasteRate,
    generatedAt: Date.now(),
  };
}

/** 玻璃编号：G001、G002 ……（下料单与画布标注一致） */
export function panelLabel(faceIndex: number): string {
  return `G${String(faceIndex + 1).padStart(3, '0')}`;
}
