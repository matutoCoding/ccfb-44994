/**
 * The light preview: a perspective room with the window in one wall and the
 * coloured patches thrown on the floor, the back wall and the side walls.
 *
 * The 3D geometry is drawn with a hand-rolled painter's algorithm on a 2D
 * canvas: rooms have no occluding geometry beyond their own planes, so depth
 * sorting a few dozen quads is both exact and fast, and it keeps the whole
 * preview legible at any device without depending on a large GL scene.
 *
 * Every patch vertex comes from `computePatches`, i.e. from the same parallel
 * projection that the unit tests check against the sun's bearing, so what is
 * drawn is what the physics says.
 */
import { fitCanvas } from './gl';
import { type PatchPolygon, type PatchResult, computePatches } from './lightpatch';
import type { Cell, Glass, Project } from '../core/model';
import { type Vec2, pointInRing, area as polygonArea } from '../core/vec';
import { lightInWindowFrame, solarPosition, skyLight } from '../core/solar';
import { linearToRgb } from '../core/color';
import { drawWindow2D } from './windowRenderer';

export interface PreviewOptions {
  project: Project;
  glassFor: (cell: Cell) => Glass | null;
  exposure: number;
  showPatches: boolean;
  /** Render the little compass rose in the corner. */
  showCompass: boolean;
}

export interface PreviewStats {
  patches: number;
  floorArea: number;
  wallArea: number;
  sunElevation: number;
  sunAzimuth: number;
  lightInside: boolean;
  surfaces: number[];
}

interface Cam {
  eye: [number, number, number];
  target: [number, number, number];
  fov: number;
}

type M4 = Float32Array;

function perspective(fovy: number, aspect: number, near: number, far: number): M4 {
  const f = 1 / Math.tan(fovy / 2);
  const o = new Float32Array(16);
  o[0] = f / aspect;
  o[5] = f;
  o[10] = (far + near) / (near - far);
  o[11] = -1;
  o[14] = (2 * far * near) / (near - far);
  return o;
}

function lookAt(eye: [number, number, number], target: [number, number, number], up: [number, number, number]): M4 {
  const z = normalize([eye[0] - target[0], eye[1] - target[1], eye[2] - target[2]]);
  const x = normalize(cross(up, z));
  const y = cross(z, x);
  const o = new Float32Array(16);
  o[0] = x[0]; o[1] = y[0]; o[2] = z[0]; o[3] = 0;
  o[4] = x[1]; o[5] = y[1]; o[6] = z[1]; o[7] = 0;
  o[8] = x[2]; o[9] = y[2]; o[10] = z[2]; o[11] = 0;
  o[12] = -dot(x, eye); o[13] = -dot(y, eye); o[14] = -dot(z, eye); o[15] = 1;
  return o;
}

function mul(a: M4, b: M4): M4 {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++)
      o[c * 4 + r] =
        a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  return o;
}

function projectPoint(m: M4, p: [number, number, number]): { x: number; y: number; w: number } {
  const x = m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12];
  const y = m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13];
  const w = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15];
  return { x, y, w };
}

export class LightPreview {
  private canvas: HTMLCanvasElement;
  private stats: PreviewStats | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
  }

  get lastStats(): PreviewStats | null {
    return this.stats;
  }

  render(opts: PreviewOptions): PreviewStats {
    const ctx = this.canvas.getContext('2d');
    const { project } = opts;
    const room = project.view.room;
    const sky = project.view.sky;
    const sun = solarPosition(sky);
    const dir = lightInWindowFrame(sun, sky.azimuth, sky.tilt);
    const sk = skyLight(sky, project.view.preset, opts.exposure);

    const cells = project.cells;
    const patches = computePatches({
      cells,
      sky,
      room,
      preset: project.view.preset,
      exposure: opts.exposure,
      glassColor: (id) => {
        const cell = cells.find((c) => c.id === id);
        const g = cell ? opts.glassFor(cell) : null;
        return g ? { hex: g.color, transmission: g.transmission } : { hex: '#9aa4b0', transmission: 0.35 };
      },
      minAreaMm2: 1500,
    });

    if (!ctx) return this.summarise(patches, dir, sun);
    const { w, h } = fitCanvas(this.canvas);
    ctx.setTransform(1, 0, 0, 1, 0, 0);

    const winW = project.widthMm / 1000;
    const winH = project.heightMm / 1000;
    const sill = room.sillHeight;
    const head = Math.max(room.headHeight, sill + winH);

    // Window occupies the plane z = 0 from x = -winW/2..+winW/2, y = sill..sill+winH.
    // Room: x ∈ [-room.width/2, room.width/2], y ∈ [0, head], z ∈ [0, depth].
    const halfW = room.width / 2;
    const depth = room.depth;

    const exterior = room.view === 'exterior';

    // Interior camera: stand inside the room behind and above a viewer's eye,
    // looking toward the window wall. The window is on z = 0; the room extends
    // to z = +depth. Eye sits near the back of the room, offset to one side so
    // the floor and a side wall are visible.
    //
    // Exterior camera: stand outside (z < 0) looking at the window head-on.
    const cam: Cam = exterior
      ? {
          eye: [halfW * 0.35, sill + winH * 0.55, -(Math.max(winH, room.width) * 0.9 + 2)],
          target: [0, sill + winH * 0.5, 0],
          fov: 40 * (Math.PI / 180),
        }
      : {
          // Interior view: stand *inside* the room near the back wall, a little
          // off-axis and above eye height, looking toward the window. The back
          // wall is behind the camera, so it is near-clipped away; the floor
          // leads the eye to the glazing and the patch lies between. This is how
          // you actually stand in a church to look at a window.
          eye: [halfW * 0.55, Math.max(sill + winH * 0.42, 1.7), depth * 0.86],
          target: [-winW * 0.1, sill + winH * 0.42, 0],
          fov: 60 * (Math.PI / 180),
        };

    const aspect = w / h;
    const view = lookAt(cam.eye, cam.target, [0, 1, 0]);
    const projM = perspective(cam.fov, aspect, 0.05, 300);
    const m = mul(projM, view);
    /** Project a polygon, clipping it to the near plane so planes that pass
     *  behind the camera (the floor under your feet) still draw correctly. */
    const projectPoly = (pts: Array<[number, number, number]>): Array<{ x: number; y: number }> | null => {
      const NEAR = 0.01;
      const clip: Array<{ c: [number, number, number, number]; p: [number, number, number] }> = pts.map((p) => {
        const q = projectPoint(m, p);
        return { c: [q.x, q.y, 0, q.w], p };
      });
      const out: Array<{ c: [number, number, number, number]; p: [number, number, number] }> = [];
      for (let i = 0; i < clip.length; i++) {
        const a = clip[i];
        const b = clip[(i + 1) % clip.length];
        const ain = a.c[3] >= NEAR;
        const bin = b.c[3] >= NEAR;
        if (ain) out.push(a);
        if (ain !== bin) {
          const t = (NEAR - a.c[3]) / (b.c[3] - a.c[3]);
          const c: [number, number, number, number] = [
            a.c[0] + (b.c[0] - a.c[0]) * t,
            a.c[1] + (b.c[1] - a.c[1]) * t,
            a.c[2] + (b.c[2] - a.c[2]) * t,
            NEAR,
          ];
          out.push({
            c,
            p: [a.p[0] + (b.p[0] - a.p[0]) * t, a.p[1] + (b.p[1] - a.p[1]) * t, a.p[2] + (b.p[2] - a.p[2]) * t],
          });
        }
      }
      if (out.length < 3) return null;
      return out.map((o) => ({
        x: ((o.c[0] / o.c[3]) * 0.5 + 0.5) * w,
        y: (1 - ((o.c[1] / o.c[3]) * 0.5 + 0.5)) * h,
      }));
    };

    // background
    const bg = ctx.createLinearGradient(0, 0, 0, h);
    if (exterior) {
      bg.addColorStop(0, '#8fb6d9');
      bg.addColorStop(0.55, '#b9cfe4');
      bg.addColorStop(1, '#6d7c84');
    } else {
      bg.addColorStop(0, '#161a22');
      bg.addColorStop(1, '#0c0e12');
    }
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // ---- scene assembly + true depth sort -------------------------------
    // Every face (room plane, windows wall quad, light patch) is collected with
    // its mean distance from the camera and drawn far-to-near. Hand-assigned
    // depths break as soon as the camera moves, so we measure them.
    interface Face {
      pts: Array<[number, number, number]>;
      fill: string;
      dist: number;
      alpha: number;
      additive: boolean;
      /** draw the glass texture instead of a flat fill */
      window?: boolean;
    }
    const eye = cam.eye;
    const meanDist = (pts: Array<[number, number, number]>): number => {
      let d = 0;
      for (const p of pts) d += Math.hypot(p[0] - eye[0], p[1] - eye[1], p[2] - eye[2]);
      return d / pts.length;
    };

    // Interior walls are lit by the diffuse sky plus bounced light, not by the
    // raw sky colour (which is ~0 indoors without the sun). A neutral base keeps
    // the room legible; the light patches sit on top as the colour.
    const wallShade = sk.ambient;
    const base = 0.055 + opts.exposure * 0.02;
    const warm = 0.985;
    const wallCol = (k: number): string => {
      const c = linearToRgb([
        (base + wallShade[0] * k) * k * warm,
        (base + wallShade[1] * k) * k,
        (base + wallShade[2] * k) * k,
      ]);
      return `rgb(${c.r | 0},${c.g | 0},${c.b | 0})`;
    };
    const rgbStr = (c: { r: number; g: number; b: number }) => `rgb(${c.r | 0},${c.g | 0},${c.b | 0})`;
    const floorC = linearToRgb([base * 0.9, base * 0.82, base * 0.7]);
    const ceilC = linearToRgb([base * 0.7, base * 0.7, base * 0.74]);

    const faces: Face[] = [];
    const push = (pts: Array<[number, number, number]>, fill: string, alpha = 1, additive = false) => {
      faces.push({ pts, fill, dist: meanDist(pts), alpha, additive });
    };

    // room shell
    const floorPts: Array<[number, number, number]> = [
      [-halfW, 0, 0],
      [halfW, 0, 0],
      [halfW, 0, depth],
      [-halfW, 0, depth],
    ];
    const ceilPts = floorPts.map((p) => [p[0], head, p[2]] as [number, number, number]);
    const backPts: Array<[number, number, number]> = [
      [-halfW, 0, depth],
      [halfW, 0, depth],
      [halfW, head, depth],
      [-halfW, head, depth],
    ];
    const leftPts: Array<[number, number, number]> = [
      [-halfW, 0, 0],
      [-halfW, 0, depth],
      [-halfW, head, depth],
      [-halfW, head, 0],
    ];
    const rightPts: Array<[number, number, number]> = [
      [halfW, 0, 0],
      [halfW, head, 0],
      [halfW, head, depth],
      [halfW, 0, depth],
    ];
    push(floorPts, rgbStr(floorC));
    push(backPts, wallCol(0.95));
    push(leftPts, wallCol(0.66));
    push(rightPts, wallCol(0.66));
    push(ceilPts, rgbStr(ceilC));

    // window wall with the opening
    const winHole = rectHole(project, sill, winW, winH);
    for (const q of wallWithHole(-halfW, halfW, 0, head, winHole, 0)) {
      push(q.map((p) => [p[0], p[1], 0] as [number, number, number]), wallCol(exterior ? 0.85 : 1.05));
    }

    // the glass pane itself
    const winCanvas = getWindowTexture(project, opts.glassFor);
    const holes3: Array<[number, number, number]> = winHole.map((h) => [h[0], h[1], 0]);
    faces.push({ pts: holes3, fill: '#000', dist: meanDist(holes3) - 0.001, alpha: 1, additive: false, window: true });

    // light patches, lifted a hair off their surface so they win the tie
    if (opts.showPatches) {
      for (const p of patches.polygons) {
        const pts3 = patchTo3D(p, room).map((q) => liftTowardEye(q, eye, 0.004) as [number, number, number]);
        const c = linearToRgb(p.color);
        const boost = 1.25;
        push(
          pts3,
          `rgb(${clamp255(c.r * boost)},${clamp255(c.g * boost)},${clamp255(c.b * boost)})`,
          patchAlpha(p, patches),
          true,
        );
      }
    }

    // Two passes, because a patch lies *on* a big surface whose mean distance is
    // nearer than the patch itself (the floor sweeps toward the camera). Sorting
    // everything by mean distance would let the floor paint over its own light
    // spot. Drawing order: all shell geometry far-to-near, then all patches.
    faces.sort((a, b) => b.dist - a.dist);
    const drawFace = (f: Face) => {
      const scr = projectPoly(f.pts);
      if (!scr) return;
      ctx.save();
      if (f.additive) ctx.globalCompositeOperation = 'screen';
      ctx.globalAlpha = f.alpha;
      if (f.window && scr.length === 4) drawWindowQuad(ctx, scr, winCanvas);
      else {
        ctx.beginPath();
        scr.forEach((s, i) => (i === 0 ? ctx.moveTo(s.x, s.y) : ctx.lineTo(s.x, s.y)));
        ctx.closePath();
        ctx.fillStyle = f.window ? '#1a1d24' : f.fill;
        ctx.fill();
      }
      ctx.restore();
    };
    for (const f of faces) if (!f.additive) drawFace(f);
    if (opts.showPatches) for (const f of faces) if (f.additive) drawFace(f);

    if (opts.showCompass) drawCompass(ctx, sun.azimuth, sun.elevation, w, h);

    this.stats = this.summarise(patches, dir, sun);
    return this.stats;
  }

  private summarise(patches: PatchResult, dir: [number, number, number], sun: ReturnType<typeof solarPosition>): PreviewStats {
    const floor = patches.polygons.filter((p) => p.surface === 0);
    const wall = patches.polygons.filter((p) => p.surface !== 0);
    return {
      patches: patches.polygons.length,
      floorArea: floor.reduce((s, p) => s + polygonArea(p.poly), 0),
      wallArea: wall.reduce((s, p) => s + polygonArea(p.poly), 0),
      sunElevation: sun.elevation,
      sunAzimuth: sun.azimuth,
      lightInside: dir[2] > 1e-4,
      surfaces: [0, 1, 2, 3, 4].map((s) => patches.polygons.filter((p) => p.surface === s).length),
    };
  }
}

function rectHole(_project: Project, sill: number, winW: number, winH: number): Array<[number, number]> {
  return [
    [-winW / 2, sill],
    [winW / 2, sill],
    [winW / 2, sill + winH],
    [-winW / 2, sill + winH],
  ];
}

/** Four quads forming a wall with a rectangular opening. */
function wallWithHole(
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  hole: Array<[number, number]>,
  _z: number,
): Array<Array<[number, number]>> {
  const hx0 = hole[0][0];
  const hx1 = hole[1][0];
  const hy0 = hole[0][1];
  const hy1 = hole[2][1];
  const out: Array<Array<[number, number]>> = [];
  // left strip
  if (hx0 > x0) out.push([[x0, y0], [hx0, y0], [hx0, y1], [x0, y1]]);
  if (hx1 < x1) out.push([[hx1, y0], [x1, y0], [x1, y1], [hx1, y1]]);
  // below
  if (hy0 > y0) out.push([[hx0, y0], [hx1, y0], [hx1, hy0], [hx0, hy0]]);
  // above
  if (hy1 < y1) out.push([[hx0, hy1], [hx1, hy1], [hx1, y1], [hx0, y1]]);
  return out;
}

/** Map a patch polygon (surface 2D) into 3D room coordinates. */
function patchTo3D(p: PatchPolygon, room: { width: number; depth: number; headHeight: number }): Array<[number, number, number]> {
  const halfW = room.width / 2;
  return p.poly.map((q): [number, number, number] => {
    switch (p.surface) {
      case 0:
        return [q.x, 0.001, q.y];
      case 1:
        return [q.x, q.y, room.depth - 0.001];
      case 2:
        return [-halfW + 0.001, q.y, q.x];
      case 3:
        return [halfW - 0.001, q.y, q.x];
      default:
        return [q.x, room.headHeight - 0.001, q.y];
    }
  });
}


function patchAlpha(p: PatchPolygon, all: PatchResult): number {
  const lum = 0.2126 * p.color[0] + 0.7152 * p.color[1] + 0.0722 * p.color[2];
  // patches seen against a dark interior are additive; cap so a bright amber
  // does not blow out the wall
  return Math.min(0.92, 0.25 + lum * 2.4 + (all.sky.sunDisc ? 0.1 : 0));
}

function clamp255(v: number): number {
  return Math.max(0, Math.min(255, v | 0));
}

function drawWindowQuad(
  ctx: CanvasRenderingContext2D,
  corners: Array<{ x: number; y: number }>,
  src: HTMLCanvasElement,
): void {
  const [tl, tr, br, bl] = corners;
  ctx.globalAlpha = 1;
  drawTexTriangle(ctx, src, tl, tr, br, [0, 0], [1, 0], [1, 1]);
  drawTexTriangle(ctx, src, tl, br, bl, [0, 0], [1, 1], [0, 1]);
}

/** Nudge a point towards the camera so patches sit on top of their surface. */
function liftTowardEye(p: [number, number, number], eye: [number, number, number], d: number): [number, number, number] {
  const len = Math.hypot(eye[0] - p[0], eye[1] - p[1], eye[2] - p[2]) || 1;
  return [p[0] + ((eye[0] - p[0]) / len) * d, p[1] + ((eye[1] - p[1]) / len) * d, p[2] + ((eye[2] - p[2]) / len) * d];
}

/** One window texture per project render, sized to the canvas. */
let windowTexCache: { canvas: HTMLCanvasElement; key: string } | null = null;
function getWindowTexture(project: Project, glassFor: (c: Cell) => Glass | null): HTMLCanvasElement {
  const key = project.id + ':' + project.cells.length + ':' + Object.keys(project.assignment).length;
  if (windowTexCache?.key === key) return windowTexCache.canvas;
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = Math.max(128, Math.round(512 * (project.heightMm / Math.max(1, project.widthMm))));
  // transparent background so the pane reads as glass, not as a black plate
  drawWindow2D(c, project, glassFor, { showLead: true, transparent: true, padRatio: 0.01, flipY: true });
  windowTexCache = { canvas: c, key };
  return c;
}

function drawTexTriangle(
  ctx: CanvasRenderingContext2D,
  img: HTMLCanvasElement,
  p0: { x: number; y: number },
  p1: { x: number; y: number },
  p2: { x: number; y: number },
  t0: [number, number],
  t1: [number, number],
  t2: [number, number],
): void {
  // affine transform mapping texture coords to the triangle
  const x0 = t0[0] * img.width, y0 = t0[1] * img.height;
  const x1 = t1[0] * img.width, y1 = t1[1] * img.height;
  const x2 = t2[0] * img.width, y2 = t2[1] * img.height;
  const det = x0 * (y1 - y2) - x1 * (y0 - y2) + x2 * (y0 - y1);
  if (Math.abs(det) < 1e-6) return;
  const a = (p0.x * (y1 - y2) - p1.x * (y0 - y2) + p2.x * (y0 - y1)) / det;
  const b = (p0.y * (y1 - y2) - p1.y * (y0 - y2) + p2.y * (y0 - y1)) / det;
  const c = (-p0.x * (x1 - x2) + p1.x * (x0 - x2) - p2.x * (x0 - x1)) / det;
  const d = (-p0.y * (x1 - x2) + p1.y * (x0 - x2) - p2.y * (x0 - x1)) / det;
  const e = (p0.x * (x1 * y2 - x2 * y1) - p1.x * (x0 * y2 - x2 * y0) + p2.x * (x0 * y1 - x1 * y0)) / det;
  const f = (p0.y * (x1 * y2 - x2 * y1) - p1.y * (x0 * y2 - x2 * y0) + p2.y * (x0 * y1 - x1 * y0)) / det;
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(p0.x, p0.y);
  ctx.lineTo(p1.x, p1.y);
  ctx.lineTo(p2.x, p2.y);
  ctx.closePath();
  ctx.clip();
  ctx.transform(a, b, c, d, e, f);
  ctx.drawImage(img, 0, 0);
  ctx.restore();
}

function drawCompass(ctx: CanvasRenderingContext2D, az: number, el: number, w: number, h: number): void {
  const cx = w - 64;
  const cy = h - 64;
  const r = 38;
  ctx.save();
  ctx.globalAlpha = 0.85;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(10,12,16,0.55)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(220,225,235,0.5)';
  ctx.lineWidth = 1;
  ctx.stroke();
  // N at top, E right, S bottom, W left
  ctx.fillStyle = 'rgba(220,225,235,0.8)';
  ctx.font = '10px system-ui';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('N', cx, cy - r + 8);
  ctx.fillText('S', cx, cy + r - 8);
  ctx.fillText('E', cx + r - 8, cy);
  ctx.fillText('W', cx - r + 8, cy);
  // sun direction (compass azimuth from north, clockwise)
  const a = (az - 90) * (Math.PI / 180);
  const rho = r * 0.72 * Math.cos((el * Math.PI) / 180);
  const sx = cx + Math.cos(a) * rho;
  const sy = cy + Math.sin(a) * rho;
  ctx.beginPath();
  ctx.arc(sx, sy, 6, 0, Math.PI * 2);
  ctx.fillStyle = el > 0 ? '#ffd166' : '#4b5563';
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(sx, sy);
  ctx.strokeStyle = 'rgba(255,209,102,0.7)';
  ctx.stroke();
  ctx.restore();
}

// --- 3D vector helpers ---
function normalize(v: [number, number, number]): [number, number, number] {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}
function cross(a: [number, number, number], b: [number, number, number]): [number, number, number] {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function dot(a: [number, number, number], b: [number, number, number]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export { pointInRing, Vec2 };
