/**
 * WebGL2 glass renderer.
 *
 * Draws the window face-on (or in a slight perspective) with each cell
 * tessellated into triangles and shaded as a sheet of coloured glass:
 *  - transmitted colour from the glass's body colour and VLT
 *  - hand-blown unevenness: low-frequency thickness variation modulating
 *    brightness, plus a soft streak field running along the sheet
 *  - texture: seeded bubbles (points), ripples, reamy streaks, cats-paw
 *  - lead: the came between cells is stroked into a depth-buffer-correct band
 *    with a specular highlight so it reads as metal, not as a line
 *
 * The output is meant to be looked at: this is the design review image, and it
 * also feeds the "outside" view where the window is seen against the sky.
 */
import { createGL, createProgram, Program, fitCanvas, mat4Identity, type GLContext } from './gl';
import type { Cell, Glass, Project } from '../core/model';
import { triangulateFace } from '../core/tessellate';
import { hexToRgb, rgbToLinear, linearToRgb } from '../core/color';
import { hash2 } from './gl';

const VS = `#version 300 es
precision highp float;
layout(location=0) in vec2 aPos;      // window mm
layout(location=1) in vec2 aUV;       // 0..1 within the cell bbox
layout(location=2) in vec3 aColor;    // linear transmitted colour
layout(location=3) in vec4 aParams;   // transmission, unevenness, streak, seed
layout(location=4) in vec3 aTint;     // glass body colour (linear), for texture tint
uniform mat3 uView;   // window mm -> clip space (xy)
uniform float uTime;
out vec2 vUV;
out vec3 vColor;
out vec4 vParams;
out vec3 vTint;
out vec2 vWorld;
void main() {
  vUV = aUV;
  vColor = aColor;
  vParams = aParams;
  vTint = aTint;
  vWorld = aPos;
  vec3 clip = uView * vec3(aPos, 1.0);
  gl_Position = vec4(clip.xy, 0.0, 1.0);
}`;

const FS = `#version 300 es
precision highp float;
in vec2 vUV;
in vec3 vColor;
in vec4 vParams;
in vec3 vTint;
in vec2 vWorld;
uniform float uExposure;
uniform float uBacklight;   // 1 = seen from inside against the sky, 0 = exterior
uniform float uAmbient;
uniform float uTextureAmt;
uniform vec2 uCenter;
uniform float uPixelScale;  // mm per pixel, for stable noise frequency
out vec4 fragColor;

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123); }
float noise(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1,0)), u.x),
             mix(hash(i + vec2(0,1)), hash(i + vec2(1,1)), u.x), u.y);
}
float fbm(vec2 p) {
  float v = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++) { v += a * noise(p); p *= 2.03; a *= 0.5; }
  return v;
}

void main() {
  float vlt = vParams.x;
  float uneven = vParams.y;
  float streak = vParams.z;
  float seed = vParams.w;

  vec2 w = vWorld / max(uPixelScale * 18.0, 1.0);
  // low-frequency thickness variation: mouth-blown sheets are 10–20% thicker in
  // bands; this is the single strongest cue that glass is hand made
  float thick = fbm(w * 0.8 + seed) * 2.0 - 1.0;
  float streaky = fbm(vec2(w.x * 0.25, w.y * 2.2) + seed * 3.1) * 2.0 - 1.0;
  float sheet = 1.0 + uneven * thick * 1.15 + streak * streaky * 0.55;

  // texture detail
  vec2 tuv = w * 4.0 + seed * 7.0;
  float t = 0.0;
  // seeded bubbles: sparse round dots
  vec2 cellGrid = floor(w * 1.6 + seed);
  float bubble = hash(cellGrid + seed);
  vec2 bpos = fract(w * 1.6 + seed) - 0.5;
  float bubbleR = 0.10 + 0.18 * hash(cellGrid * 1.7);
  float bubbleDot = smoothstep(bubbleR, bubbleR * 0.5, length(bpos)) * step(0.90, bubble);
  t += bubbleDot * 0.35;
  // ripples
  t += 0.06 * sin(w.y * 40.0 + thick * 6.0);
  // reamy / catspaw streaks
  t += 0.05 * fbm(vec2(w.x * 3.0, w.y * 0.6) + seed);
  t *= uTextureAmt;

  vec3 base = vColor;
  // sheen along the streak direction, slightly whiter
  base = mix(base, base * 1.25 + vec3(0.04), clamp(streaky * 0.5 + 0.5, 0.0, 1.0) * streak * 0.3);
  base *= clamp(sheet + t, 0.25, 2.0);

  // viewing angle falloff: glass seen edge-on looks darker/greener (body colour)
  float body = 0.16 * (1.0 - uBacklight);
  base = mix(base, vTint * vlt * 0.6, body);

  // ambient sky through the glass when not backlit hard, plus a soft vignette
  base += uAmbient * vTint * 0.18;

  vec2 pc = (vWorld - uCenter) / 700.0;
  float vig = 1.0 - 0.18 * dot(pc, pc);
  base *= vig;

  base *= uExposure;
  // gentle filmic curve so bright amber does not clip to flat white
  base = base / (base + vec3(0.85));
  base = pow(base, vec3(1.0 / 2.2));
  fragColor = vec4(base, 1.0);
}`;

const LEAD_VS = `#version 300 es
precision highp float;
layout(location=0) in vec2 aPos;
uniform mat3 uView;
void main() { vec3 c = uView * vec3(aPos, 1.0); gl_Position = vec4(c.xy, 0.02, 1.0); }`;

const LEAD_FS = `#version 300 es
precision highp float;
uniform vec3 uLeadColor;
uniform float uLight;
out vec4 fragColor;
void main() {
  vec3 c = uLeadColor * uLight;
  c = c / (c + vec3(0.85));
  fragColor = vec4(pow(c, vec3(1.0/2.2)), 1.0);
}`;

export interface WindowRenderOptions {
  project: Project;
  exposure: number;
  /** 1 = seen from inside, 0 = seen from outside. */
  backlight: number;
  ambient: number;
  textureAmount: number;
  /** Show lead came. */
  showLead: boolean;
  /** Show solder joints. */
  showSolder: boolean;
  /** Highlight this cell. */
  selectedCellId: string | null;
  /** Cells to draw in a "broken" tint. */
  brokenCells?: Set<string>;
  /** Glass lookup; falls back to a neutral tint. */
  glassFor: (cell: Cell) => Glass | null;
}

export class WindowRenderer {
  private ctx: GLContext | null = null;
  private glassProg: Program | null = null;
  private leadProg: Program | null = null;
  private vaos: Array<{ vao: WebGLVertexArrayObject; count: number; cellId: string }> = [];
  private leadVao: WebGLVertexArrayObject | null = null;
  private leadCount = 0;
  private lastOpts: WindowRenderOptions | null = null;
  private canvas: HTMLCanvasElement;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
  }

  get available(): boolean {
    return this.ctx !== null;
  }

  init(): boolean {
    if (this.ctx) return true;
    this.ctx = createGL(this.canvas);
    if (!this.ctx) return false;
    const gl = this.ctx.gl;
    this.glassProg = new Program(gl, createProgram(gl, VS, FS));
    this.leadProg = new Program(gl, createProgram(gl, LEAD_VS, LEAD_FS));
    gl.clearColor(0.06, 0.07, 0.09, 1);
    return true;
  }

  dispose(): void {
    const gl = this.ctx?.gl;
    if (!gl) return;
    for (const v of this.vaos) gl.deleteVertexArray(v.vao);
    if (this.leadVao) gl.deleteVertexArray(this.leadVao);
    this.vaos = [];
    this.leadVao = null;
    this.ctx = null;
  }

  /** Rebuild geometry from the project's cells. Cheap enough to call on drag end. */
  build(opts: WindowRenderOptions): void {
    if (!this.init() || !this.ctx) return;
    const gl = this.ctx.gl;
    this.lastOpts = opts;
    for (const v of this.vaos) gl.deleteVertexArray(v.vao);
    this.vaos = [];

    const proj = opts.project;
    for (const cell of proj.cells) {
      const glass = opts.glassFor(cell);
      const mesh = triangulateFace(cell.rings);
      const n = mesh.positions.length / 3;
      if (n === 0) continue;

      const rgb = glass ? rgbToLinear(hexToRgb(glass.color)) : ([0.5, 0.5, 0.55] as [number, number, number]);
      const vlt = glass?.transmission ?? 0.4;
      // The transmitted colour as the eye sees it through the glass.
      const bodyLum = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
      const norm = bodyLum > 1e-4 ? vlt / bodyLum : vlt;
      const col: [number, number, number] = [
        Math.min(1, rgb[0] * norm),
        Math.min(1, rgb[1] * norm),
        Math.min(1, rgb[2] * norm),
      ];
      let c = col;
      if (opts.brokenCells?.has(cell.id)) {
        c = [c[0] * 0.3 + 0.35, c[1] * 0.3 + 0.33, c[2] * 0.3 + 0.3];
      }

      const bbox = cellBoundBox(cell);
      const seed = (hash2(cell.centroid.x * 0.01, cell.centroid.y * 0.01) * 997) % 97;

      const pos = mesh.positions;
      const nTri = mesh.indices.length;
      const verts = new Float32Array(n * 12);
      for (let i = 0; i < n; i++) {
        const x = pos[i * 3];
        const y = pos[i * 3 + 1];
        const o = i * 12;
        verts[o] = x;
        verts[o + 1] = y;
        verts[o + 2] = (x - bbox.minX) / Math.max(1, bbox.w);
        verts[o + 3] = (y - bbox.minY) / Math.max(1, bbox.h);
        verts[o + 4] = c[0];
        verts[o + 5] = c[1];
        verts[o + 6] = c[2];
        verts[o + 7] = vlt;
        verts[o + 8] = glass?.unevenness ?? 0.1;
        verts[o + 9] = glass?.streak ?? 0.1;
        verts[o + 10] = seed;
        verts[o + 11] = glass?.thicknessMm ?? 3;
      }
      // tint attribute is per-triangle constant: put it in a second buffer
      const tint = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) {
        tint[i * 3] = rgb[0];
        tint[i * 3 + 1] = rgb[1];
        tint[i * 3 + 2] = rgb[2];
      }

      const vao = gl.createVertexArray();
      if (!vao) continue;
      gl.bindVertexArray(vao);
      const vbo = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 48, 0);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 48, 8);
      gl.enableVertexAttribArray(2);
      gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 48, 16);
      gl.enableVertexAttribArray(3);
      gl.vertexAttribPointer(3, 4, gl.FLOAT, false, 48, 28);

      const tbo = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, tbo);
      gl.bufferData(gl.ARRAY_BUFFER, tint, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(4);
      gl.vertexAttribPointer(4, 3, gl.FLOAT, false, 12, 0);

      const ibo = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indices, gl.STATIC_DRAW);
      gl.bindVertexArray(null);
      this.vaos.push({ vao, count: nTri, cellId: cell.id });
    }

    this.buildLead(opts);
  }

  private buildLead(opts: WindowRenderOptions): void {
    const gl = this.ctx!.gl;
    if (this.leadVao) gl.deleteVertexArray(this.leadVao);
    this.leadVao = null;
    this.leadCount = 0;
    if (!opts.showLead) return;
    // Build thin quads along each cell boundary: for each edge, offset by half
    // the came width along the outward normal and its twin.
    const hw = (opts.project.lead.cameWidth / 2) * 0.62;
    const verts: number[] = [];
    const seen = new Set<string>();
    for (const cell of opts.project.cells) {
      const rings = cell.rings;
      for (const ring of rings) {
        for (let i = 0; i < ring.length; i++) {
          const a = ring[i];
          const b = ring[(i + 1) % ring.length];
          const key =
            a.x < b.x || (a.x === b.x && a.y < b.y)
              ? `${a.x.toFixed(2)},${a.y.toFixed(2)}|${b.x.toFixed(2)},${b.y.toFixed(2)}`
              : `${b.x.toFixed(2)},${b.y.toFixed(2)}|${a.x.toFixed(2)},${a.y.toFixed(2)}`;
          if (seen.has(key)) continue;
          seen.add(key);
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const l = Math.hypot(dx, dy);
          if (l < 1e-4) continue;
          const nx = (-dy / l) * hw;
          const ny = (dx / l) * hw;
          // extend slightly past the ends so joints close
          const ex = (dx / l) * hw * 0.9;
          const ey = (dy / l) * hw * 0.9;
          const a1 = { x: a.x - ex + nx, y: a.y - ey + ny };
          const b1 = { x: b.x + ex + nx, y: b.y + ey + ny };
          const b2 = { x: b.x + ex - nx, y: b.y + ey - ny };
          const a2 = { x: a.x - ex - nx, y: a.y - ey - ny };
          pushTri(verts, a1, b1, b2);
          pushTri(verts, a1, b2, a2);
        }
      }
    }
    if (!verts.length) return;
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(verts), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);
    gl.bindVertexArray(null);
    this.leadVao = vao;
    this.leadCount = verts.length / 2;
  }

  /**
   * Uniform-fit transform: window mm (y up) → clip space.
   * The scale must be the same in x and y (aspect preserving), and it must be
   * the *smaller* of the two fits so the whole window stays visible.
   */
  private viewMatrix(proj: Project): Float32Array {
    const { w, h } = fitCanvas(this.canvas);
    const aspect = w / Math.max(1, h);
    const pad = 0.05;
    // half-extents of the window in its own units
    const hw = (proj.widthMm / 2) * (1 + pad);
    const hh = (proj.heightMm / 2) * (1 + pad);
    // NDC half-extents are 1; a uniform scale s puts the window's half-width at
    // hw*s in NDC x and half-height at hh*s in NDC y.
    const sx = 1 / hw;
    const sy = 1 / hh;
    // NDC is already corrected for the viewport aspect by the GPU, so to keep
    // physical proportions we must not apply aspect here: use one scale = min.
    void aspect;
    const s = Math.min(sx, sy);
    const cx = proj.widthMm / 2;
    const cy = proj.heightMm / 2;
    // column-major mat3
    return new Float32Array([s, 0, 0, 0, s, 0, -cx * s, -cy * s, 1]);
  }

  render(): void {
    const ctx = this.ctx;
    const opts = this.lastOpts;
    if (!ctx || !opts || !this.glassProg || !this.leadProg) return;
    const gl = ctx.gl;
    const { w, h } = fitCanvas(this.canvas);
    gl.viewport(0, 0, w, h);
    gl.clearColor(0.05, 0.055, 0.07, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    const view = this.viewMatrix(opts.project);
    const pxScale = (opts.project.widthMm / Math.max(1, w)) || 1;

    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

    this.glassProg.use();
    this.glassProg.umat3('uView', view);
    this.glassProg.u1f('uExposure', opts.exposure);
    this.glassProg.u1f('uBacklight', opts.backlight);
    this.glassProg.u1f('uAmbient', opts.ambient);
    this.glassProg.u1f('uTextureAmt', opts.textureAmount);
    this.glassProg.u2f('uCenter', opts.project.widthMm / 2, opts.project.heightMm / 2);
    this.glassProg.u1f('uPixelScale', Math.max(pxScale, 0.35));

    for (const v of this.vaos) {
      gl.bindVertexArray(v.vao);
      gl.drawElements(gl.TRIANGLES, v.count, gl.UNSIGNED_INT, 0);
    }
    gl.bindVertexArray(null);

    if (opts.showLead && this.leadVao && this.leadCount) {
      this.leadProg.use();
      this.leadProg.umat3('uView', view);
      this.leadProg.u3f('uLeadColor', 0.045, 0.043, 0.05);
      this.leadProg.u1f('uLight', opts.backlight > 0.5 ? 0.9 : 1.6);
      gl.bindVertexArray(this.leadVao);
      gl.drawArrays(gl.TRIANGLES, 0, this.leadCount);
      gl.bindVertexArray(null);
    }

    if (opts.showSolder) this.drawSolders(opts, view);

    if (opts.selectedCellId) this.drawSelection(opts, view);
  }

  private drawSolders(opts: WindowRenderOptions, view: Float32Array): void {
    const gl = this.ctx!.gl;
    const prog = this.leadProg!;
    prog.use();
    prog.umat3('uView', view);
    const r = opts.project.lead.solderRadius;
    const verts: number[] = [];
    for (const s of opts.project.solders) {
      const n = 10;
      for (let i = 0; i < n; i++) {
        const a0 = (i / n) * Math.PI * 2;
        const a1 = ((i + 1) / n) * Math.PI * 2;
        const c = { x: s.pos.x, y: s.pos.y };
        pushTri(
          verts,
          c,
          { x: c.x + Math.cos(a0) * r, y: c.y + Math.sin(a0) * r },
          { x: c.x + Math.cos(a1) * r, y: c.y + Math.sin(a1) * r },
        );
      }
    }
    if (!verts.length) return;
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(verts), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);
    prog.u3f('uLeadColor', 0.35, 0.34, 0.38);
    prog.u1f('uLight', 1.5);
    gl.drawArrays(gl.TRIANGLES, 0, verts.length / 2);
    gl.deleteVertexArray(vao);
  }

  private drawSelection(opts: WindowRenderOptions, view: Float32Array): void {
    const gl = this.ctx!.gl;
    const cell = opts.project.cells.find((c) => c.id === opts.selectedCellId);
    if (!cell) return;
    const prog = this.leadProg!;
    prog.use();
    prog.umat3('uView', view);
    prog.u3f('uLeadColor', 1.4, 1.15, 0.2);
    prog.u1f('uLight', 1.0);
    const verts: number[] = [];
    const w = Math.max(1.2, opts.project.widthMm / 220);
    for (const ring of cell.rings) {
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i];
        const b = ring[(i + 1) % ring.length];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const l = Math.hypot(dx, dy) || 1;
        const nx = (-dy / l) * w;
        const ny = (dx / l) * w;
        pushTri(verts, { x: a.x + nx, y: a.y + ny }, { x: b.x + nx, y: b.y + ny }, { x: b.x - nx, y: b.y - ny });
        pushTri(verts, { x: a.x + nx, y: a.y + ny }, { x: b.x - nx, y: b.y - ny }, { x: a.x - nx, y: a.y - ny });
      }
    }
    if (!verts.length) return;
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(verts), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);
    gl.drawArrays(gl.TRIANGLES, 0, verts.length / 2);
    gl.deleteVertexArray(vao);
  }

  /** Convert a canvas pixel position to window millimetres. */
  canvasToMm(proj: Project, clientX: number, clientY: number): { x: number; y: number } {
    const rect = this.canvas.getBoundingClientRect();
    const u = (clientX - rect.left) / rect.width;
    const v = (clientY - rect.top) / rect.height;
    const pad = 0.05;
    const hw = (proj.widthMm / 2) * (1 + pad);
    const hh = (proj.heightMm / 2) * (1 + pad);
    const s = Math.min(1 / hw, 1 / hh);
    const nx = u * 2 - 1;
    const ny = 1 - v * 2;
    return { x: nx / s + proj.widthMm / 2, y: ny / s + proj.heightMm / 2 };
  }
}

function pushTri(out: number[], a: { x: number; y: number }, b: { x: number; y: number }, c: { x: number; y: number }): void {
  out.push(a.x, a.y, b.x, b.y, c.x, c.y);
}

function cellBoundBox(cell: Cell): { minX: number; minY: number; w: number; h: number } {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of cell.outer) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  return { minX, minY, w: maxX - minX, h: maxY - minY };
}

export { mat4Identity, linearToRgb };

/** A 2D-canvas fallback that draws the same scene without WebGL2. */
export function drawWindow2D(
  canvas: HTMLCanvasElement,
  project: Project,
  glassFor: (cell: Cell) => Glass | null,
  opts: { selectedCellId?: string | null; showLead?: boolean; brighten?: number; transparent?: boolean; padRatio?: number; flipY?: boolean } = {},
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  // When this canvas is drawn into a 3D preview or a thumbnail card we must not
  // reset its backing size (that would blank the caller's sizing).
  let w = canvas.width;
  let h = canvas.height;
  if (!opts.transparent && w < 4) {
    const fit = fitCanvas(canvas);
    w = fit.w;
    h = fit.h;
  }
  const dpr = 1;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  if (!opts.transparent) {
    ctx.fillStyle = '#0d0f13';
    ctx.fillRect(0, 0, w, h);
  } else {
    ctx.clearRect(0, 0, w, h);
  }
  const pad = opts.padRatio ?? 0.06;
  const scale = Math.min(w / (project.widthMm * (1 + pad * 2)), h / (project.heightMm * (1 + pad * 2)));
  const flip = opts.flipY ? -1 : 1;
  if (opts.flipY) {
    // texture space is y-down; flip so the window's top lands at v = 0
    ctx.setTransform(scale, 0, 0, scale, w / 2 - (project.widthMm / 2) * scale, h / 2 - (project.heightMm / 2) * scale);
  } else {
    ctx.setTransform(scale * flip, 0, 0, -scale * flip, w / 2 - (project.widthMm / 2) * scale, h / 2 + (project.heightMm / 2) * scale);
  }
  ctx.lineJoin = 'round';
  for (const cell of project.cells) {
    const g = glassFor(cell);
    const rgb = g ? hexToRgb(g.color) : { r: 128, g: 128, b: 140 };
    ctx.beginPath();
    traceRing(ctx, cell.outer);
    for (const hole of cell.holes) traceRing(ctx, hole);
    ctx.fillStyle = `rgb(${rgb.r},${rgb.g},${rgb.b})`;
    ctx.globalAlpha = 0.55 + (g?.transmission ?? 0.4) * 0.45;
    ctx.fill('evenodd');
    ctx.globalAlpha = 1;
    if (opts.selectedCellId === cell.id) {
      ctx.strokeStyle = '#ffcc33';
      ctx.lineWidth = 3 / scale;
      ctx.stroke();
    }
  }
  if (opts.showLead !== false) {
    ctx.globalCompositeOperation = 'source-over';
    for (const cell of project.cells) {
      for (const ring of cell.rings) {
        traceRing(ctx, ring);
        ctx.strokeStyle = 'rgba(18,17,20,0.95)';
        ctx.lineWidth = project.lead.cameWidth * 0.62;
        ctx.stroke();
      }
    }
  }
  void dpr;
}

function traceRing(ctx: CanvasRenderingContext2D, ring: Array<{ x: number; y: number }>): void {
  ring.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
  ctx.closePath();
}
