/**
 * Light-patch computation.
 *
 * Sunlight through a window is a *parallel* projection (the sun's divergence
 * over a room is ~0.005°), so every point of the window maps linearly onto the
 * room's surfaces. The patch of one glass cell on one surface is therefore an
 * affine image of the part of that cell whose rays land on that surface.
 *
 * The key to getting the floor spot's position exactly right is to work in
 * window space: the preimage of, say, the floor rectangle is a parallelogram in
 * window space, and clipping the cell against it (exactly, with Clipper) gives
 * the patch — which then stops precisely at the floor/wall join instead of
 * being approximated across it.
 */
import { type Vec2, centroid, pointInRing } from '../core/vec';
import { booleanOp } from '../core/clipper';
import type { Cell, RoomSettings, SkyPreset, SkySettings } from '../core/model';
import {
  type SunVector,
  lightInWindowFrame,
  solarPosition,
  skyLight,
} from '../core/solar';
import { hexToRgb, rgbToLinear } from '../core/color';

/** 0 floor, 1 back wall, 2 left wall, 3 right wall, 4 ceiling. */
export type SurfaceId = 0 | 1 | 2 | 3 | 4;

export interface PatchPolygon {
  surface: SurfaceId;
  /** Polygon in the surface's own 2D frame, metres. */
  poly: Vec2[];
  /** Linear RGB of the transmitted light. */
  color: [number, number, number];
  cellId: string;
  cellCode: string;
  /** Slant distance from the window, metres. */
  dist: number;
}

export interface PatchResult {
  polygons: PatchPolygon[];
  sunEnters: boolean;
  lightDir: [number, number, number];
  sun: SunVector;
  sky: ReturnType<typeof skyLight>;
  bearing: number;
  elevation: number;
  /** Sun patch (all cells, white) projected footprint on the plan, for the diagram. */
  planQuad: Vec2[] | null;
  /** Window centre ray landing point, for the readout. */
  centreHit: { surface: SurfaceId; pos: Vec2 } | null;
}

export interface PatchInput {
  cells: Cell[];
  sky: SkySettings;
  room: RoomSettings;
  preset: SkyPreset;
  exposure: number;
  glassColor: (cellId: string) => { hex: string; transmission: number } | null;
  /** Skip cells smaller than this many mm² to keep the frame budget. */
  minAreaMm2?: number;
}


/** Preimage (in window mm) of the region whose rays land on `surface`. */
function surfacePreimage(
  surface: SurfaceId,
  dir: [number, number, number],
  sillM: number,
  room: RoomSettings,
  winW: number,
  winH: number,
  pad = 1.5,
): Vec2[] | null {
  // Start with a rectangle comfortably larger than the window, then clip it by
  // every constraint that defines "rays from this window point hit `surface`".
  const M = pad * 1000;
  let poly: Vec2[] = [
    { x: -M, y: -M },
    { x: winW + M, y: -M },
    { x: winW + M, y: winH + M },
    { x: -M, y: winH + M },
  ];

  // Build each constraint as a half-plane in window (px, py) millimetres.
  // o = (px/1000, sillM + py/1000, 0) is the window point in room metres.
  const halfW = room.width / 2;
  const s = sillM;
  const planes: Array<(px: number, py: number) => boolean> = [];
  switch (surface) {
    case 0: {
      // Floor. All constraints are linear in (px, py) because t = -(s+py)/dy is
      // affine; keeping them linear is what lets the half-plane clipper bisect
      // reliably. (A non-linear guard like `t > 0` breaks the clip.)
      if (dir[1] >= -1e-6) return null;
      const tAt = (py: number): number => -(s + py / 1000) / dir[1];
      // z = dz·t must lie in [0, depth]
      planes.push((_px, py) => dir[2] * tAt(py) >= 0);
      planes.push((_px, py) => dir[2] * tAt(py) <= room.depth);
      // |x| = |px/1000 + dx·t| ≤ halfW
      planes.push((px, py) => px / 1000 + dir[0] * tAt(py) <= halfW);
      planes.push((px, py) => px / 1000 + dir[0] * tAt(py) >= -halfW);
      break;
    }
    case 1: {
      // Back wall z = depth: t is a constant, so every constraint is linear.
      if (dir[2] <= 1e-6) return null;
      const t = room.depth / dir[2];
      planes.push((_px, py) => s + py / 1000 + dir[1] * t >= 0);
      planes.push((_px, py) => s + py / 1000 + dir[1] * t <= room.headHeight);
      planes.push((px, _py) => px / 1000 + dir[0] * t <= halfW);
      planes.push((px, _py) => px / 1000 + dir[0] * t >= -halfW);
      break;
    }
    case 2:
    case 3: {
      // Side wall x = ±halfW. t = (wx − px/1000)/dx is affine in px, so the
      // bounds on y and z are affine in both px and py — one plane each.
      const wx = surface === 2 ? -halfW : halfW;
      if (Math.abs(dir[0]) < 1e-6) return null;
      const tOf = (px: number): number => (wx - px / 1000) / dir[0];
      planes.push((px, _py) => tOf(px) >= 0);
      planes.push((px, py) => s + py / 1000 + dir[1] * tOf(px) >= 0);
      planes.push((px, py) => s + py / 1000 + dir[1] * tOf(px) <= room.headHeight);
      planes.push((px, _py) => dir[2] * tOf(px) >= 0);
      planes.push((px, _py) => dir[2] * tOf(px) <= room.depth);
      break;
    }
    case 4: {
      if (dir[1] <= 1e-6) return null;
      const tOf = (py: number): number => (room.headHeight - s - py / 1000) / dir[1];
      planes.push((_px, py) => tOf(py) >= 0);
      planes.push((_px, py) => dir[2] * tOf(py) >= 0);
      planes.push((_px, py) => dir[2] * tOf(py) <= room.depth);
      planes.push((px, py) => px / 1000 + dir[0] * tOf(py) <= halfW);
      planes.push((px, py) => px / 1000 + dir[0] * tOf(py) >= -halfW);
      break;
    }
  }
  if (!planes.length) return null;
  for (const inside of planes) {
    poly = clipHalfPlane(poly, inside);
    if (poly.length < 3) return null;
  }
  return poly;
}

/**
 * Clip a polygon against the set of points satisfying `inside`, by sampling the
 * sign along each edge. Constraints here are linear (half-plane) so the edge
 * crossing is a simple bisection — robust and independent of the inequality's
 * algebraic form.
 */
function clipHalfPlane(poly: Vec2[], inside: (px: number, py: number) => boolean): Vec2[] {
  const out: Vec2[] = [];
  const push = (p: Vec2) => {
    if (out.length) {
      const q = out[out.length - 1];
      if (Math.abs(q.x - p.x) < 1e-9 && Math.abs(q.y - p.y) < 1e-9) return;
    }
    out.push(p);
  };
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const ain = inside(a.x, a.y);
    const bin = inside(b.x, b.y);
    if (ain) push(a);
    if (ain !== bin) {
      let lo = 0;
      let hi = 1;
      for (let k = 0; k < 32; k++) {
        const m = (lo + hi) / 2;
        const px = a.x + (b.x - a.x) * m;
        const py = a.y + (b.y - a.y) * m;
        if (inside(px, py) === ain) lo = m;
        else hi = m;
      }
      push({ x: a.x + (b.x - a.x) * lo, y: a.y + (b.y - a.y) * lo });
    }
  }
  // drop a trailing duplicate of the first vertex
  while (out.length > 1) {
    const a = out[0];
    const b = out[out.length - 1];
    if (Math.abs(a.x - b.x) < 1e-9 && Math.abs(a.y - b.y) < 1e-9) out.pop();
    else break;
  }
  return out;
}

/** Map a window point (mm) to the 3D landing point on a surface, or null. */
export function landing(
  p: Vec2,
  surface: SurfaceId,
  dir: [number, number, number],
  sillM: number,
  room: RoomSettings,
): { u: number; v: number; dist: number } | null {
  const px = p.x / 1000;
  const py = sillM + p.y / 1000;
  let t = -1;
  switch (surface) {
    case 0:
      if (dir[1] >= -1e-6) return null;
      t = -py / dir[1];
      break;
    case 1:
      if (dir[2] <= 1e-6) return null;
      t = room.depth / dir[2];
      break;
    case 2:
      if (Math.abs(dir[0]) < 1e-6) return null;
      t = (-room.width / 2 - px) / dir[0];
      break;
    case 3:
      if (Math.abs(dir[0]) < 1e-6) return null;
      t = (room.width / 2 - px) / dir[0];
      break;
    case 4:
      if (dir[1] <= 1e-6) return null;
      t = (room.headHeight - py) / dir[1];
      break;
  }
  if (!(t > 0)) return null;
  const x = px + dir[0] * t;
  const y = py + dir[1] * t;
  const z = dir[2] * t;
  switch (surface) {
    case 0:
      return { u: x, v: z, dist: t };
    case 1:
      return { u: x, v: y, dist: t };
    case 2:
      return { u: z, v: y, dist: t };
    case 3:
      return { u: z, v: y, dist: t };
    default:
      return { u: x, v: z, dist: t };
  }
}

export function computePatches(input: PatchInput): PatchResult {
  const sun = solarPosition(input.sky);
  const dir = lightInWindowFrame(sun, input.sky.azimuth, input.sky.tilt);
  const sk = skyLight(input.sky, input.preset, input.exposure);
  const sillM = input.room.sillHeight;

  // Preimages only need to enclose the *window*, not the outline's bounding box;
  // a hugely padded preimage forces near-degenerate clipper intersections.
  let winW = 0;
  let winH = 0;
  for (const c of input.cells) {
    for (const p of c.outer) {
      if (p.x > winW) winW = p.x;
      if (p.y > winH) winH = p.y;
    }
  }

  const polygons: PatchPolygon[] = [];
  const minArea = input.minAreaMm2 ?? 2000;

  // No direct sun to project if the light is behind the window *or* the sky
  // preset contributes no direct component (overcast: the sun disc is gone and
  // the room is lit by diffuse only).
  const directLum = 0.2126 * sk.direct[0] + 0.7152 * sk.direct[1] + 0.0722 * sk.direct[2];
  if (dir[2] <= 1e-4 || directLum <= 1e-5) {
    return {
      polygons: [],
      sunEnters: false,
      lightDir: dir,
      sun,
      sky: sk,
      bearing: sun.azimuth,
      elevation: sun.elevation,
      planQuad: null,
      centreHit: null,
    };
  }

  for (const surface of [0, 1, 2, 3, 4] as SurfaceId[]) {
    const pre = surfacePreimage(surface, dir, sillM, input.room, winW, winH);
    if (!pre) continue;
    for (const cell of input.cells) {
      if (cell.area < minArea) continue;
      const g = input.glassColor(cell.id);
      if (!g) continue;
      const clipped = booleanOp([cell.outer], [pre], 'intersection');
      for (const ring of clipped) {
        if (Math.abs(signedRingArea(ring)) < 1e-9) continue;
        const poly: Vec2[] = [];
        let distSum = 0;
        let ok = true;
        for (const p of ring) {
          const l = landing(p, surface, dir, sillM, input.room);
          if (!l) {
            ok = false;
            break;
          }
          poly.push({ x: l.u, y: l.v });
          distSum += l.dist;
        }
        if (!ok || poly.length < 3) continue;
        polygons.push({
          surface,
          poly,
          color: transmittedLinear(g.hex, g.transmission, sk.direct),
          cellId: cell.id,
          cellCode: cell.code,
          dist: distSum / poly.length,
        });
      }
    }
  }

  // Whole-window footprint on the plan (used by the little sun diagram).
  let planQuad: Vec2[] | null = null;
  if (input.cells.length) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const c of input.cells) {
      for (const p of c.outer) {
        minX = Math.min(minX, p.x);
        minY = Math.min(minY, p.y);
        maxX = Math.max(maxX, p.x);
        maxY = Math.max(maxY, p.y);
      }
    }
    const corners = [
      { x: minX, y: minY },
      { x: maxX, y: minY },
      { x: maxX, y: maxY },
      { x: minX, y: maxY },
    ];
    const feet: Vec2[] = [];
    let all = true;
    for (const c of corners) {
      const l = landing(c, 0, dir, sillM, input.room);
      if (!l) {
        all = false;
        break;
      }
      feet.push({ x: l.u, y: l.v });
    }
    if (all) planQuad = feet;
  }

  const winCentre = { x: (minXOr(0, input.cells) + maxXOr(0, input.cells)) / 2, y: (minYOr(0, input.cells) + maxYOr(0, input.cells)) / 2 };
  let centreHit: PatchResult['centreHit'] = null;
  for (const surface of [0, 1, 2, 3, 4] as SurfaceId[]) {
    const l = landing(winCentre, surface, dir, sillM, input.room);
    if (l) {
      centreHit = { surface, pos: { x: l.u, y: l.v } };
      break;
    }
  }

  return {
    polygons,
    sunEnters: polygons.length > 0,
    lightDir: dir,
    sun,
    sky: sk,
    bearing: sun.azimuth,
    elevation: sun.elevation,
    planQuad,
    centreHit,
  };
}

function minXOr(d: number, cells: Cell[]): number {
  let m = d;
  for (const c of cells) for (const p of c.outer) m = Math.min(m, p.x);
  return m;
}
function maxXOr(d: number, cells: Cell[]): number {
  let m = d;
  for (const c of cells) for (const p of c.outer) m = Math.max(m, p.x);
  return m;
}
function minYOr(d: number, cells: Cell[]): number {
  let m = d;
  for (const c of cells) for (const p of c.outer) m = Math.min(m, p.y);
  return m;
}
function maxYOr(d: number, cells: Cell[]): number {
  let m = d;
  for (const c of cells) for (const p of c.outer) m = Math.max(m, p.y);
  return m;
}

function signedRingArea(r: Vec2[]): number {
  let s = 0;
  for (let i = 0; i < r.length; i++) {
    const a = r[i];
    const b = r[(i + 1) % r.length];
    s += a.x * b.y - b.x * a.y;
  }
  return s / 2;
}

function transmittedLinear(hex: string, vlt: number, direct: [number, number, number]): [number, number, number] {
  const body = rgbToLinear(hexToRgb(hex));
  const lum = 0.2126 * body[0] + 0.7152 * body[1] + 0.0722 * body[2];
  const norm = lum > 1e-4 ? vlt / lum : vlt;
  return [
    direct[0] * Math.min(1, body[0] * norm),
    direct[1] * Math.min(1, body[1] * norm),
    direct[2] * Math.min(1, body[2] * norm),
  ];
}

/** Point inside the window footprint of a cell, for ray diagnostics. */
export function cellContains(cell: Cell, p: Vec2): boolean {
  if (!pointInRing(p, cell.outer)) return false;
  return !cell.holes.some((h) => pointInRing(p, h));
}

export { centroid };
