/** Domain model shared by the worker, the UI and IndexedDB. Units are mm. */
import type { Vec2 } from '../core/vec';
import type { Issue } from '../core/cuttability';
export type { Vec2 };

export type ProjectId = string;

export type WindowKind = 'lancet' | 'rose' | 'rect';

export interface PhotoRef {
  id: string;
  name: string;
  /** data URL of the source photo, downscaled on import. */
  dataUrl: string;
  width: number;
  height: number;
  addedAt: number;
  /** Four corner points in image pixels (TL, TR, BR, BL), or null if not set. */
  quad: Vec2[] | null;
  /** Output size of the corrected image in mm. */
  mmWidth: number;
  mmHeight: number;
  /** Homography from image px → window mm, and its inverse. */
  matrix?: number[];
  inverse?: number[];
  /** Whether the user has applied perspective correction. */
  corrected: boolean;
}

export type PathKind = 'outline' | 'lead';

export interface SketchStroke {
  id: string;
  kind: PathKind;
  /** Points in window mm. */
  pts: Vec2[];
  closed: boolean;
}

export interface LeadSettings {
  /** Full width of the lead came in mm (H-came 3 mm, round came 4.5 mm...). */
  cameWidth: number;
  /** Extra clearance per side for foil-wrapped glass, mm. */
  foilMm: number;
  /** Hand-drawn solder blob radius in mm. */
  solderRadius: number;
  /** Minimum angle at branch points before a saddle is needed. */
  minBranchAngleDeg: number;
}

export interface SolderPoint {
  id: string;
  /** Position in window mm. */
  pos: Vec2;
  /** Which node it was snapped from (optional). */
  nodeId?: string;
  /** Manually moved by the user. */
  moved: boolean;
}

export type GlassTexture = 'smooth' | 'seedy' | 'cats-paw' | 'ripple' | 'reamy' | 'granite';

export interface Glass {
  id: string;
  /** Manufacturer + colour code, e.g. "Lamberts 60-12". */
  name: string;
  maker: string;
  /** Base colour as hex, the way it looks in transmitted daylight. */
  color: string;
  /** 0..1 fraction of visible light transmitted (VLT). */
  transmission: number;
  /** 0..1 how much the transmission varies across the sheet (hand-blown unevenness). */
  unevenness: number;
  /** Physical thickness in mm. */
  thicknessMm: number;
  bubbles: boolean;
  texture: GlassTexture;
  /** Streaky vs uniform: 0 = uniform, 1 = strongly streaked. */
  streak: number;
  /** Sheet size available, mm. */
  sheetW: number;
  sheetH: number;
  /** Cost per m². */
  costPerM2: number;
  /** Free-form note. */
  note?: string;
  /** Built-in seed data flag. */
  builtin?: boolean;
}

export interface GlassAssignment {
  /** Cell id → glass id. */
  [cellId: string]: string;
}

export interface Cell {
  id: string;
  /** Stable fabrication number, assigned by the shop order (A1, A2, B1...). */
  code: string;
  /** Outer boundary, CCW. */
  outer: Vec2[];
  /** Hole boundaries, CW. */
  holes: Vec2[][];
  /** Outer first, then holes — the ring list the renderer and cutter consume. */
  rings: Vec2[][];
  area: number;
  /** Net glass area minus lead allowance. */
  usableArea: number;
  centroid: Vec2;
  widthMm: number;
  minCornerDeg: number;
  issues: Issue[];
  cuttable: boolean;
  glassId?: string;
  /** Rotate the glass sheet to fit the piece better (degrees). */
  grainAngle: number;
  /** Repair mode: piece is broken out and needs replacement. */
  broken: boolean;
}

export interface SkySettings {
  /** Local solar time, decimal hours (12.5 = 12:30). */
  timeOfDay: number;
  /** Day of year, 1..365. */
  dayOfYear: number;
  latitude: number;
  longitude: number;
  /** Window azimuth: 0 = due north, 90 = east, 180 = south, 270 = west. */
  azimuth: number;
  /** Window tilt from vertical, degrees (0 = vertical). */
  tilt: number;
}

export type SkyPreset = 'overcast' | 'clear' | 'dusk';

export interface RoomSettings {
  /** Room depth along the light's normal, metres. */
  depth: number;
  /** Room width, metres. */
  width: number;
  /** Window sill height above floor, metres. */
  sillHeight: number;
  /** Window head height above floor, metres. */
  headHeight: number;
  /** Interior wall reflectance 0..1. */
  wallAlbedo: number;
  /** Interior view vs exterior view. */
  view: 'interior' | 'exterior';
}

export interface ViewSettings {
  preset: SkyPreset;
  sky: SkySettings;
  room: RoomSettings;
  /** Show the light patches on the floor/walls. */
  showPatches: boolean;
  exposure: number;
}

export interface Project {
  id: ProjectId;
  name: string;
  kind: WindowKind;
  createdAt: number;
  updatedAt: number;
  /** Window outline in mm (design space, origin at lower-left). */
  outline: Vec2[];
  /** Width/height of the design canvas in mm. */
  widthMm: number;
  heightMm: number;
  photos: PhotoRef[];
  strokes: SketchStroke[];
  lead: LeadSettings;
  solders: SolderPoint[];
  cells: Cell[];
  assignment: GlassAssignment;
  glasses: Glass[];
  view: ViewSettings;
  /** Cached thumbnail data URL for the project list. */
  thumb?: string;
  /** Notes for the workshop. */
  notes?: string;
}

export interface ShopOrderRow {
  code: string;
  glassId: string;
  glassName: string;
  maker: string;
  color: string;
  count: number;
  areaMm2: number;
  /** Area including waste factor. */
  orderAreaMm2: number;
  sheetCount: number;
  cost: number;
  broken: boolean;
}

export interface ShopOrder {
  projectId: string;
  projectName: string;
  generatedAt: number;
  rows: ShopOrderRow[];
  totalAreaMm2: number;
  totalOrderAreaMm2: number;
  totalCost: number;
  wasteFactor: number;
  pieces: Array<{ code: string; glassId: string; areaMm2: number; widthMm: number; heightMm: number; perimeterMm: number; grainAngle: number }>;
  issues: Array<{ code: string; message: string }>;
  byGlass: Array<{ glassId: string; name: string; color: string; areaMm2: number; count: number; sheetCount: number; cost: number }>;
}
