/**
 * 玻璃块可切割性校验。
 * 工匠用玻璃刀沿直线掰片，下列形态无法或不允许切割：
 * - 尖角：最小内角小于阈值（默认 25°），掰片会崩边；
 * - 深内凹：反向角大于阈值（默认 240°），凹口刀头进不去/会整片裂开；
 * - 碎窄条：边长过短或局部宽度过窄（默认 6mm），无法磨边包铅；
 * - 面积过小：小于最小块面积（默认 80 mm² ≈ 1cm² 不到）。
 */
import { Face } from './planar';
import { Vec2, dist, polygonArea, sub } from './vec';

export interface CutIssue {
  faceIndex: number;
  kind: 'sharp-angle' | 'deep-notch' | 'short-edge' | 'tiny-face' | 'sliver';
  severity: 'error' | 'warning';
  message: string;
  /** 问题所在位置（设计坐标 mm），用于画布定位高亮 */
  at: Vec2;
  value: number;
}

export interface CutRules {
  minInteriorAngleDeg: number; // 最小内角
  maxReflexAngleDeg: number; // 最大反向（凹）角
  minEdgeLength: number; // mm
  minFaceArea: number; // mm²
  minWidth: number; // mm，狭长条最小局部宽度
}

export const DEFAULT_CUT_RULES: CutRules = {
  minInteriorAngleDeg: 25,
  maxReflexAngleDeg: 240,
  minEdgeLength: 6,
  minFaceArea: 80,
  minWidth: 6,
};

const RAD2DEG = 180 / Math.PI;

/** 计算 CCW 多边形每个顶点的内角（度） */
export function interiorAngles(poly: Vec2[]): number[] {
  const n = poly.length;
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const prev = poly[(i - 1 + n) % n];
    const cur = poly[i];
    const next = poly[(i + 1) % n];
    // 边方向（不是顶点方向）：进入边 e1、离开边 e2
    const e1 = sub(cur, prev);
    const e2 = sub(next, cur);
    const turn = Math.atan2(e1.x * e2.y - e1.y * e2.x, e1.x * e2.x + e1.y * e2.y);
    // CCW 多边形：turn 为有向外转角（左转正、右转负），内角 = π − turn；
    // 凸点 turn>0 → 内角<180°，凹点 turn<0 → 内角>180°
    let interior = (Math.PI - turn) * RAD2DEG;
    if (interior < 0) interior += 360;
    if (interior > 360) interior -= 360;
    out.push(interior);
  }
  return out;
}

/**
 * 局部宽度的稳健估计：取每条边到「其余顶点」的最小垂直距离，
 * 再与最短边一起取 min。对凸/凹多边形都不会产生 0 假阳性（跳过与该边相邻的顶点）。
 */
function minLocalWidth(poly: Vec2[]): number {
  const n = poly.length;
  let best = Infinity;
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    const ab = sub(b, a);
    const L = Math.hypot(ab.x, ab.y);
    if (L < 1e-9) continue;
    best = Math.min(best, L);
    for (let k = 0; k < n; k++) {
      // 跳过该边的两个端点（相邻顶点）
      if (k === i || k === (i + 1) % n) continue;
      const p = poly[k];
      const ap = sub(p, a);
      const t = (ap.x * ab.x + ap.y * ab.y) / (L * L);
      // 只统计投影落在边段内的点，避免把凹角的远端误算成宽度
      if (t < 0 || t > 1) continue;
      const d = Math.abs(ab.x * ap.y - ab.y * ap.x) / L;
      best = Math.min(best, d);
    }
  }
  return best;
}

export interface FaceGeometry {
  poly: Vec2[];
  area: number;
  perimeter: number;
  angles: number[];
  issues: CutIssue[];
  cuttable: boolean;
}

export function validateFace(
  faceIndex: number,
  poly: Vec2[],
  rules: CutRules = DEFAULT_CUT_RULES,
): FaceGeometry {
  const issues: CutIssue[] = [];
  const n = poly.length;
  const area = polygonArea(poly);
  let perimeter = 0;
  for (let i = 0; i < n; i++) perimeter += dist(poly[i], poly[(i + 1) % n]);
  const angles = interiorAngles(poly);

  if (area < rules.minFaceArea) {
    issues.push({
      faceIndex,
      kind: 'tiny-face',
      severity: 'error',
      message: `面积 ${area.toFixed(0)}mm² 小于最小块 ${rules.minFaceArea}mm²`,
      at: poly[0],
      value: area,
    });
  }

  for (let i = 0; i < n; i++) {
    const ang = angles[i];
    if (ang < rules.minInteriorAngleDeg) {
      issues.push({
        faceIndex,
        kind: 'sharp-angle',
        severity: 'error',
        message: `尖角 ${ang.toFixed(1)}°（< ${rules.minInteriorAngleDeg}°），掰片会崩边`,
        at: poly[i],
        value: ang,
      });
    } else if (ang > rules.maxReflexAngleDeg) {
      issues.push({
        faceIndex,
        kind: 'deep-notch',
        severity: 'error',
        message: `内凹角 ${ang.toFixed(1)}°（> ${rules.maxReflexAngleDeg}°），凹口无法下刀`,
        at: poly[i],
        value: ang,
      });
    }
  }

  for (let i = 0; i < n; i++) {
    const e = dist(poly[i], poly[(i + 1) % n]);
    if (e < rules.minEdgeLength) {
      issues.push({
        faceIndex,
        kind: 'short-edge',
        severity: 'warning',
        message: `边长 ${e.toFixed(1)}mm 过短（< ${rules.minEdgeLength}mm），包铅困难`,
        at: { x: (poly[i].x + poly[(i + 1) % n].x) / 2, y: (poly[i].y + poly[(i + 1) % n].y) / 2 },
        value: e,
      });
    }
  }

  if (n >= 3 && area >= rules.minFaceArea) {
    const w = minLocalWidth(poly);
    if (w < rules.minWidth) {
      issues.push({
        faceIndex,
        kind: 'sliver',
        severity: 'error',
        message: `局部宽度 ${w.toFixed(1)}mm 过窄（< ${rules.minWidth}mm），属不可切狭长条`,
        at: poly[0],
        value: w,
      });
    }
  }

  return {
    poly,
    area,
    perimeter,
    angles,
    issues,
    cuttable: !issues.some((i) => i.severity === 'error'),
  };
}

export interface ValidationReport {
  faces: FaceGeometry[];
  issues: CutIssue[];
  /** 面积守恒：各块面积之和 vs 窗洞面积，相对误差应在 1e-6 量级 */
  totalFaceArea: number;
  boundaryArea: number;
  areaConservationError: number;
  allCuttable: boolean;
}

export function validateFaces(
  faces: Face[],
  vertices: Vec2[],
  boundary: Vec2[],
  rules: CutRules = DEFAULT_CUT_RULES,
): ValidationReport {
  const geoms = faces.map((f, i) => validateFace(i, f.verts.map((vi) => vertices[vi]), rules));
  const issues = geoms.flatMap((g) => g.issues);
  const totalFaceArea = geoms.reduce((s, g) => s + g.area, 0);
  const boundaryArea = polygonArea(boundary);
  const areaConservationError = boundaryArea > 0 ? Math.abs(totalFaceArea - boundaryArea) / boundaryArea : 0;
  return {
    faces: geoms,
    issues,
    totalFaceArea,
    boundaryArea,
    areaConservationError,
    allCuttable: issues.every((i) => i.severity !== 'error'),
  };
}
