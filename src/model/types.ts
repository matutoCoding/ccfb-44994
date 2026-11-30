/** 领域模型：项目、玻璃库、网格、下料单 */
import { Vec2 } from '../core/geometry/vec';
import { CutIssue } from '../core/geometry/validation';
import { LeadNetwork } from '../core/geometry/lead';
import { GeoLocation } from '../core/sun/astronomy';

export type ProjectKind = 'pointed-arch' | 'rose' | 'custom';

export interface ReferenceImage {
  id: string;
  name: string;
  /** 图片像素尺寸 */
  width: number;
  height: number;
  /** 透视校正四点：图像像素坐标 → 设计坐标(mm) 的对应角点 */
  imageCorners: Vec2[]; // 长度 4，图像像素坐标
  designCorners: Vec2[]; // 长度 4，设计 mm 坐标
  /** 校正后的显示透明度 */
  opacity: number;
}

export interface GlassType {
  id: string;
  name: string;
  /** 本色 sRGB hex */
  color: string;
  /** 三色透射比 0..1（光线穿过之后的 RGB 衰减） */
  transmittance: { r: number; g: number; b: number };
  /** 综合透光率 0..1 */
  lightTransmission: number;
  /** 有无气泡 */
  hasBubbles: boolean;
  /** 纹理类型 */
  texture: 'smooth' | 'ripple' | 'seedy' | 'cathedral' | 'opalescent';
  /** 厚度：标称值与手吹厚薄不匀幅度（mm） */
  thickness: { base: number; variation: number };
  /** 单价 元/m² */
  costPerM2: number;
  /** 库存 m² */
  stockM2: number;
  /** 备注（窑号、年代、来源等） */
  note?: string;
}

export interface FaceMeshData {
  /** 顶点（设计坐标 mm） */
  vertices: Vec2[];
  /** 每个面的顶点索引（CCW） */
  faces: number[][];
  faceAreas: number[];
  facePerimeters: number[];
  issues: CutIssue[];
  totalFaceArea: number;
  boundaryArea: number;
  areaConservationError: number;
  allCuttable: boolean;
  lead: LeadNetwork;
  builtAt: number;
}

export interface Project {
  id: string;
  name: string;
  kind: ProjectKind;
  createdAt: number;
  updatedAt: number;
  /** 窗洞边界（设计坐标 mm，CCW） */
  boundary: Vec2[];
  /** 立面朝向：北=0 顺时针（度） */
  facadeAzimuth: number;
  location: GeoLocation;
  /** 用户描线（设计坐标 mm） */
  strokes: Array<{ a: Vec2; b: Vec2 }>;
  leadCameWidth: number;
  reference?: ReferenceImage;
  mesh?: FaceMeshData;
  /** 面索引 → 玻璃类型 id */
  assignments: Record<number, string>;
  /** 焊点拖拽偏移：vertexIndex → offset */
  jointOffsets: Record<number, Vec2>;
  /** 修补模式：拎出来的面索引 */
  repairFaces: number[];
  /** 修补模式下匹配的旧玻璃参考面索引 */
  repairReferenceFace?: number;
}

export interface CutListRow {
  faceIndex: number;
  glassId: string;
  glassName: string;
  color: string;
  areaM2: number;
  /** 含损耗的备料面积 */
  areaWithWasteM2: number;
  perimeterM: number;
  quantity: number;
}

export interface CutListSummary {
  rows: CutListRow[];
  byGlass: Array<{
    glassId: string;
    glassName: string;
    color: string;
    count: number;
    areaM2: number;
    areaWithWasteM2: number;
    cost: number;
    stockM2: number;
    enoughStock: boolean;
  }>;
  totalAreaM2: number;
  totalWithWasteM2: number;
  totalCost: number;
  wasteRate: number;
  generatedAt: number;
}

export type SkyMode = 'clear' | 'overcast' | 'sunset';
export type ViewMode = 'interior' | 'exterior';
