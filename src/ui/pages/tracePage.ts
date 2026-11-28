/**
 * Photo tracing page.
 *
 * Flow: import an old photo → drag its four corners onto the window opening →
 * "校正" warps it to a true elevation and loads it as the tracing underlay →
 * sketch the lead lines and the window outline on top.
 *
 * The homography is the same one the worker uses for the mm window frame, so a
 * line traced over the photo lands at the right place in the design.
 */
import { h, button, clear, fmt, section, toast } from '../dom';
import { store } from '../../store/store';
import type { Page, App } from '../app';
import type { PhotoRef, SketchStroke, Vec2 } from '../../core/model';
import { homographyFromQuads, mat3Apply, mat3Invert, orderQuad } from '../../core/homography';
import { fitCanvas } from '../../render/gl';
import { lancetOutline } from '../../data/seedProjects';
import { saveProject } from '../../db/db';

type Tool = 'corners' | 'trace' | 'outline';

export class TracePage implements Page {
  private app: App;
  private canvas!: HTMLCanvasElement;
  private tool: Tool = 'corners';
  private photo: HTMLImageElement | null = null;
  private cornerDrag: number | null = null;
  private drawing: Vec2[] | null = null;
  private tracedPts: Vec2[] = [];
  private outlinePts: Vec2[] = [];
  private imgCanvas: HTMLCanvasElement | null = null;
  private panelHost!: HTMLElement;
  private activePhotoId: string | null = null;
  private raf = 0;

  constructor(app: App) {
    this.app = app;
  }

  mount(host: HTMLElement): void {
    const p = store.project!;
    this.activePhotoId = p.photos[0]?.id ?? null;
    const page = h('div', { class: 'page page-3col-narrow' });

    const left = h('div', { class: 'panel panel-left' });
    this.buildLeft(left);

    const canvasHost = h('div', { class: 'canvas-host' });
    this.canvas = h('canvas');
    canvasHost.append(this.canvas);

    const toolbar = h('div', { class: 'toolbar' });
    const tools: Array<{ id: Tool; glyph: string; title: string }> = [
      { id: 'corners', glyph: '⌗', title: '四角透视校正：拖动照片上的四个控制点' },
      { id: 'outline', glyph: '⬡', title: '描窗框轮廓：绕窗户一周' },
      { id: 'trace', glyph: '╱', title: '描铅条：按住拖动画线，松开成一条铅条' },
    ];
    for (const t of tools) {
      const b = h('button', { class: 'tool' + (this.tool === t.id ? ' active' : ''), title: t.title, text: t.glyph });
      b.dataset.tool = t.id;
      b.addEventListener('click', () => this.setTool(t.id));
      toolbar.append(b);
    }
    toolbar.append(h('div', { class: 'tool-sep' }));
    const applyBtn = h('button', { class: 'tool', title: '应用透视校正', text: '✓' });
    applyBtn.addEventListener('click', () => this.applyCorrection());
    const fitBtn = h('button', { class: 'tool', title: '把描出的尺寸适配到窗框', text: '⇲' });
    fitBtn.addEventListener('click', () => this.fitOutlineToWindow());
    toolbar.append(applyBtn, fitBtn);
    canvasHost.append(toolbar);

    const panel = h('div', { class: 'panel' });
    this.panelHost = panel;
    this.buildRight(panel);

    page.append(left, canvasHost, panel);
    host.append(page);

    this.bindCanvas();
    requestAnimationFrame(() => this.draw());
    const off = store.on('project', () => this.draw());
    const prev = this.cleanup;
    this.cleanup = () => {
      prev?.();
      off();
    };
    this.loadActivePhoto();
  }

  private cleanup: (() => void) | null = null;
  unmount(): void {
    this.cleanup?.();
    cancelAnimationFrame(this.raf);
  }

  private setTool(t: Tool): void {
    this.tool = t;
    document.querySelectorAll('.tool[data-tool]').forEach((el) => {
      el.classList.toggle('active', (el as HTMLElement).dataset.tool === t);
    });
  }

  private activePhoto(): PhotoRef | null {
    const p = store.project;
    if (!p) return null;
    return p.photos.find((ph) => ph.id === this.activePhotoId) ?? p.photos[0] ?? null;
  }

  private loadActivePhoto(): void {
    const ph = this.activePhoto();
    if (!ph) {
      this.photo = null;
      this.imgCanvas = null;
      this.draw();
      return;
    }
    const img = new Image();
    img.onload = () => {
      this.photo = img;
      // when corrected, build the warped image once
      if (ph.corrected) this.imgCanvas = warpPhoto(ph, img);
      else this.imgCanvas = null;
      this.draw();
    };
    img.src = ph.dataUrl;
  }

  // ---------- left panel: photo list ----------
  private buildLeft(host: HTMLElement): void {
    clear(host);
    const p = store.project!;
    host.append(
      section(
        '老照片',
        h(
          'div',
          { class: 'layer-list' },
          ...p.photos.map((ph) =>
            h(
              'div',
              { class: 'layer-item' + (ph.id === this.activePhotoId ? ' active' : '') },
              h('span', { class: 'layer-dot', style: { background: ph.corrected ? 'var(--ok)' : 'var(--warn)' } }),
              h('span', { class: 'grow', text: ph.name }),
              ph.corrected ? h('span', { class: 'muted', text: '已校正' }) : null,
            ),
          ),
          p.photos.length === 0 ? h('p', { class: 'muted', text: '还没有照片。导入老照片后即可描图。' }) : null,
        ),
        h(
          'div',
          { class: 'stack', style: { marginTop: '10px' } },
          button('导入照片', { kind: 'primary', icon: '＋' }, () => this.importPhoto()),
          button('使用示例照片', { kind: 'subtle', icon: '◫' }, () => this.loadSample()),
        ),
      ),
      section(
        '描图',
        h(
          'div',
          { class: 'muted', style: { marginBottom: '8px' } },
          '1. 用「四角」工具把四个控制点拖到窗洞的四个角；2. 点 ✓ 校正；3. 用「描铅条」沿照片里的铅条画线。',
        ),
        h(
          'div',
          { class: 'row' },
          button('描出的线转为铅条', { kind: 'subtle' }, () => this.commitTraced()),
          button('清空本次描线', { kind: 'ghost' }, () => {
            this.tracedPts = [];
            this.outlinePts = [];
            this.draw();
          }),
        ),
      ),
      section(
        '当前描线',
        h('div', { class: 'muted', text: `${this.tracedPts.length} 个点` }),
      ),
    );
    // click on a layer
    host.querySelectorAll('.layer-item').forEach((el, i) => {
      el.addEventListener('click', () => {
        this.activePhotoId = p.photos[i]?.id ?? null;
        this.buildLeft(host);
        this.loadActivePhoto();
      });
    });
  }

  private buildRight(host: HTMLElement): void {
    clear(host);
    const p = store.project!;
    const ph = this.activePhoto();
    host.append(
      section(
        '透视校正',
        ph
          ? h(
              'div',
              { class: 'stack' },
              h('div', { class: 'muted', text: `原图 ${ph.width}×${ph.height} px` }),
              h(
                'label',
                { class: 'field field-inline' },
                h('span', { class: 'field-label', text: '实际窗宽' }),
                h('input', {
                  class: 'input',
                  attrs: { type: 'number', value: ph.mmWidth, min: 100, max: 8000, step: 10 },
                  on: {
                    change: (e) => {
                      ph.mmWidth = parseFloat((e.target as HTMLInputElement).value) || ph.mmWidth;
                      void saveProject(p);
                    },
                  },
                }),
                h('span', { class: 'field-unit', text: 'mm' }),
              ),
              h(
                'label',
                { class: 'field field-inline' },
                h('span', { class: 'field-label', text: '实际窗高' }),
                h('input', {
                  class: 'input',
                  attrs: { type: 'number', value: ph.mmHeight, min: 100, max: 8000, step: 10 },
                  on: {
                    change: (e) => {
                      ph.mmHeight = parseFloat((e.target as HTMLInputElement).value) || ph.mmHeight;
                      void saveProject(p);
                    },
                  },
                }),
                h('span', { class: 'field-unit', text: 'mm' }),
              ),
              button(ph.corrected ? '重新校正' : '应用透视校正', { kind: 'primary' }, () => this.applyCorrection()),
              button('以描线生成窗框', { kind: 'subtle' }, () => this.fitOutlineToWindow()),
            )
          : h('p', { class: 'muted', text: '请先导入一张照片。' }),
      ),
      section(
        '窗框',
        h('div', { class: 'muted', text: `当前窗框：${p.outline.length} 个点，${fmt(p.widthMm)}×${fmt(p.heightMm)} mm` }),
        h(
          'div',
          { class: 'stack', style: { marginTop: '8px' } },
          button('重置为尖拱窗框', { kind: 'ghost' }, () => {
            p.outline = lancetOutline(p.widthMm, p.heightMm);
            store.touch('project');
            void this.app.recompute(true);
          }),
        ),
      ),
    );
  }

  private async importPhoto(): Promise<void> {
    const input = h('input', { attrs: { type: 'file', accept: 'image/*' } });
    input.onchange = async () => {
      const f = input.files?.[0];
      if (!f) return;
      const dataUrl = await downscaleImage(f);
      await this.addPhoto(f.name.replace(/\.[^.]+$/, ''), dataUrl);
    };
    input.click();
  }

  private async loadSample(): Promise<void> {
    const p = store.project!;
    const kind = p.kind === 'rose' ? 'rose' : 'lancet';
    const url = kind === 'rose' ? new URL('../../data/photos/rose-photo.jpg', import.meta.url).href : new URL('../../data/photos/lancet-photo.jpg', import.meta.url).href;
    const dataUrl = await urlToDataUrl(url);
    // The sample photos are generated with a known projective warp; these are
    // the corners of the window opening in each image, so the demo lands
    // correctly without hand-dragging. A real imported photo starts with a
    // generous default quad and the corners are dragged by hand.
    const quad =
      kind === 'rose'
        ? [
            { x: 138, y: 195 },
            { x: 1128, y: 110 },
            { x: 1168, y: 1070 },
            { x: 96, y: 990 },
          ]
        : [
            { x: 395, y: 205 },
            { x: 828, y: 168 },
            { x: 862, y: 1180 },
            { x: 375, y: 1235 },
          ];
    await this.addPhoto(kind === 'rose' ? '西玫瑰窗 · 1928 年档案照' : '南窗 · 1902 年档案照', dataUrl, quad);
  }

  private async addPhoto(name: string, dataUrl: string, presetQuad?: Vec2[]): Promise<void> {
    const p = store.project!;
    const dims = await imageSize(dataUrl);
    // default quad: 82% inset rectangle, which is close for a typical photo
    const inset = 0.09;
    const quad: Vec2[] =
      presetQuad && presetQuad.length === 4
        ? presetQuad.map((q) => ({ x: q.x, y: q.y }))
        : [
            { x: dims.w * inset, y: dims.h * inset },
            { x: dims.w * (1 - inset), y: dims.h * inset },
            { x: dims.w * (1 - inset), y: dims.h * (1 - inset) },
            { x: dims.w * inset, y: dims.h * (1 - inset) },
          ];
    const ph: PhotoRef = {
      id: 'photo-' + Math.random().toString(36).slice(2, 9),
      name,
      dataUrl,
      width: dims.w,
      height: dims.h,
      addedAt: Date.now(),
      quad,
      mmWidth: p.widthMm,
      mmHeight: p.heightMm,
      corrected: false,
    };
    p.photos.push(ph);
    this.activePhotoId = ph.id;
    await saveProject(p);
    store.emit('project');
    this.buildLeft(this.canvas.parentElement!.parentElement!.querySelector('.panel-left') as HTMLElement);
    this.buildRight(this.panelHost);
    this.loadActivePhoto();
    toast('照片已导入，拖动四角做透视校正', 'ok');
  }

  private applyCorrection(): void {
    const ph = this.activePhoto();
    if (!ph || !ph.quad) return;
    const quad = ph.quad;
    // destination: the window opening rectangle in "photo mm space"
    const dst = [
      { x: 0, y: 0 },
      { x: ph.mmWidth, y: 0 },
      { x: ph.mmWidth, y: ph.mmHeight },
      { x: 0, y: ph.mmHeight },
    ];
    const m = homographyFromQuads(quad, dst);
    ph.matrix = Array.from(m);
    ph.inverse = Array.from(mat3Invert(m));
    ph.corrected = true;
    if (this.photo) this.imgCanvas = warpPhoto(ph, this.photo);
    store.touch('project');
    this.buildRight(this.panelHost);
    this.draw();
    toast('透视校正完成', 'ok');
  }

  private fitOutlineToWindow(): void {
    const p = store.project!;
    const src = this.outlinePts.length >= 3 ? this.outlinePts : this.tracedPts.length >= 3 ? hull2D(this.tracedPts) : null;
    if (!src) {
      toast('先描出窗框或用「描铅条」勾出窗户轮廓', 'warn');
      return;
    }
    // scale the sketched outline to the project's mm frame
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const q of src) {
      minX = Math.min(minX, q.x);
      minY = Math.min(minY, q.y);
      maxX = Math.max(maxX, q.x);
      maxY = Math.max(maxY, q.y);
    }
    const sc = Math.min(p.widthMm / Math.max(1, maxX - minX), p.heightMm / Math.max(1, maxY - minY));
    p.outline = src.map((q) => ({ x: (q.x - minX) * sc, y: (q.y - minY) * sc }));
    this.outlinePts = [];
    store.touch('project');
    void this.app.recompute(true);
    toast('窗框已更新', 'ok');
    this.draw();
  }

  private commitTraced(): void {
    const p = store.project!;
    if (this.tracedPts.length >= 2) {
      const stroke: SketchStroke = {
        id: 'stroke-' + Math.random().toString(36).slice(2, 9),
        kind: 'lead',
        pts: this.tracedPts,
        closed: false,
      };
      p.strokes.push(stroke);
      this.tracedPts = [];
      store.touch('project');
      void this.app.recompute();
    }
    if (this.outlinePts.length >= 3) {
      this.fitOutlineToWindow();
    }
  }

  // ---------- canvas ----------
  private bindCanvas(): void {
    const c = this.canvas;
    c.addEventListener('pointerdown', (e) => this.onDown(e));
    c.addEventListener('pointermove', (e) => this.onMove(e));
    c.addEventListener('pointerup', (e) => this.onUp(e));
    const ro = new ResizeObserver(() => this.draw());
    ro.observe(c.parentElement!);
    const prev = this.cleanup;
    this.cleanup = () => {
      prev?.();
      ro.disconnect();
    };
  }

  /** Image-space → canvas-space transform for the photo (before/after warp). */
  private photoFrame(): { sx: number; sy: number; ox: number; oy: number; w: number; h: number } | null {
    const ph = this.activePhoto();
    if (!ph) return null;
    const rect = this.canvas.getBoundingClientRect();
    const srcW = ph.corrected ? ph.mmWidth : ph.width;
    const srcH = ph.corrected ? ph.mmHeight : ph.height;
    const s = Math.min(rect.width / srcW, rect.height / srcH) * 0.92;
    return {
      sx: s,
      sy: s,
      ox: (rect.width - srcW * s) / 2,
      oy: (rect.height - srcH * s) / 2,
      w: srcW,
      h: srcH,
    };
  }

  private clientToCanvas(e: PointerEvent): { x: number; y: number } {
    const rect = this.canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  private canvasToPhoto(cv: { x: number; y: number }): Vec2 {
    const f = this.photoFrame();
    if (!f) return cv;
    return { x: (cv.x - f.ox) / f.sx, y: (cv.y - f.oy) / f.sy };
  }

  private onDown(e: PointerEvent): void {
    const cv = this.clientToCanvas(e);
    const ph = this.activePhoto();
    this.canvas.setPointerCapture(e.pointerId);
    if (this.tool === 'corners' && ph && ph.quad && !ph.corrected) {
      const pp = this.canvasToPhoto(cv);
      let best = -1;
      let bestD = 26;
      ph.quad.forEach((q, i) => {
        const d = Math.hypot(q.x - pp.x, q.y - pp.y) * this.photoFrame()!.sx;
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      });
      if (best >= 0) {
        this.cornerDrag = best;
        return;
      }
      // clicking near the middle of a quad edge inserts a corner — not needed;
      // instead, dragging anywhere inside repositions the nearest corner
      if (best < 0) return;
    }
    if (this.tool === 'trace' || this.tool === 'outline') {
      const mm = this.canvasMm(cv);
      if (this.tool === 'trace') this.drawing = [mm];
      else this.outlinePts = [mm];
    }
  }

  private onMove(e: PointerEvent): void {
    const cv = this.clientToCanvas(e);
    const ph = this.activePhoto();
    if (this.cornerDrag !== null && ph && ph.quad) {
      const pp = this.canvasToPhoto(cv);
      ph.quad[this.cornerDrag] = { x: Math.max(0, Math.min(ph.width, pp.x)), y: Math.max(0, Math.min(ph.height, pp.y)) };
      this.draw();
      return;
    }
    if (this.drawing || (this.tool === 'outline' && this.outlinePts.length)) {
      const mm = this.canvasMm(cv);
      const arr = this.drawing ?? this.outlinePts;
      const last = arr[arr.length - 1];
      if (!last || Math.hypot(mm.x - last.x, mm.y - last.y) > 6) arr.push(mm);
      this.draw();
    }
  }

  private onUp(e: PointerEvent): void {
    if (this.cornerDrag !== null) {
      this.cornerDrag = null;
      const ph = this.activePhoto();
      if (ph?.quad) ph.quad = orderQuad(ph.quad);
      this.draw();
    }
    if (this.drawing) {
      const pts = this.drawing;
      this.drawing = null;
      this.tracedPts = pts;
      this.draw();
    }
    if (this.tool === 'outline' && this.outlinePts.length) {
      this.draw();
    }
    this.canvas.releasePointerCapture(e.pointerId);
  }

  /** Canvas point → project mm (through the corrected photo when present). */
  private canvasMm(cv: { x: number; y: number }): Vec2 {
    const ph = this.activePhoto();
    const p = store.project!;
    if (ph?.corrected && ph.inverse) {
      const pp = this.canvasToPhoto(cv);
      const mm = mat3Apply(new Float32Array(ph.inverse), pp);
      return { x: (mm.x / ph.mmWidth) * p.widthMm, y: p.heightMm - (mm.y / ph.mmHeight) * p.heightMm };
    }
    const pp = this.canvasToPhoto(cv);
    if (ph) {
      return { x: (pp.x / ph.width) * p.widthMm, y: p.heightMm - (pp.y / ph.height) * p.heightMm };
    }
    return { x: cv.x, y: p.heightMm - cv.y };
  }

  draw(): void {
    cancelAnimationFrame(this.raf);
    this.raf = requestAnimationFrame(() => this.paint());
  }

  private paint(): void {
    const ctx = this.canvas.getContext('2d');
    if (!ctx) return;
    const { w, h } = fitCanvas(this.canvas);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#0c0e12';
    ctx.fillRect(0, 0, w, h);
    const ph = this.activePhoto();
    const f = this.photoFrame();
    const dpr = this.canvas.width / Math.max(1, this.canvas.getBoundingClientRect().width);

    if (ph && f) {
      const img = this.imgCanvas ?? this.photo;
      if (img) {
        const sx = (f.sx * dpr) / (ph.corrected ? ph.mmWidth / (img.width || 1) : 1);
        // draw at exact pixel scale
        const dw = ph.corrected ? ph.mmWidth * f.sx * dpr : img.width * (f.sx * dpr);
        const dh = ph.corrected ? ph.mmHeight * f.sy * dpr : img.height * (f.sy * dpr);
        ctx.drawImage(img, f.ox * dpr, f.oy * dpr, dw, dh);
        void sx;
        // dim so tracing lines read on top
        ctx.fillStyle = 'rgba(6,8,11,0.35)';
        ctx.fillRect(f.ox * dpr, f.oy * dpr, dw, dh);
      }
      // corner handles for perspective correction
      if (!ph.corrected && ph.quad) {
        ph.quad.forEach((q, i) => {
          const x = (f.ox + q.x * f.sx) * dpr;
          const y = (f.oy + q.y * f.sy) * dpr;
          ctx.beginPath();
          ctx.arc(x, y, 8 * dpr, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(255,204,51,0.95)';
          ctx.fill();
          ctx.strokeStyle = 'rgba(20,16,10,0.9)';
          ctx.lineWidth = 1.5 * dpr;
          ctx.stroke();
          ctx.fillStyle = '#1a1208';
          ctx.font = `${10 * dpr}px ui-monospace`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(String(i + 1), x, y);
        });
        // outline of the quad
        ctx.beginPath();
        ph.quad.forEach((q, i) => {
          const x = (f.ox + q.x * f.sx) * dpr;
          const y = (f.oy + q.y * f.sy) * dpr;
          i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
        });
        ctx.closePath();
        ctx.strokeStyle = 'rgba(255,204,51,0.75)';
        ctx.lineWidth = 1.5 * dpr;
        ctx.setLineDash([6 * dpr, 4 * dpr]);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    } else {
      ctx.fillStyle = 'rgba(255,255,255,0.25)';
      ctx.font = `${13 * dpr}px system-ui`;
      ctx.textAlign = 'center';
      ctx.fillText('导入老照片后在此描图', w / 2, h / 2);
    }

    // outline being sketched
    const sketchOutline = this.outlinePts;
    if (sketchOutline.length > 1) {
      ctx.beginPath();
      sketchOutline.forEach((q, i) => {
        const [x, y] = this.mmToCanvas(q).scale(dpr);
        i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
      });
      ctx.strokeStyle = '#5aa7c4';
      ctx.lineWidth = 2 * dpr;
      ctx.stroke();
    }

    // traced lead lines
    if (this.tracedPts.length > 1) {
      ctx.beginPath();
      this.tracedPts.forEach((q, i) => {
        const [x, y] = this.mmToCanvas(q).scale(dpr);
        i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
      });
      ctx.strokeStyle = 'rgba(90,167,196,0.95)';
      ctx.lineWidth = 2 * dpr;
      ctx.stroke();
    }
  }

  private mmToCanvas(q: Vec2): { x: number; y: number; scale: (k: number) => [number, number] } {
    // project mm → photo-pixel space (inverse of canvasMm)
    const ph = this.activePhoto();
    const p = store.project!;
    let px: number;
    let py: number;
    if (ph?.corrected && ph.matrix) {
      const mmx = (q.x / p.widthMm) * ph.mmWidth;
      const mmy = ph.mmHeight - (q.y / p.heightMm) * ph.mmHeight;
      const pp = mat3Apply(new Float32Array(ph.matrix), { x: mmx, y: mmy });
      px = pp.x;
      py = pp.y;
    } else if (ph) {
      px = (q.x / p.widthMm) * ph.width;
      py = (1 - q.y / p.heightMm) * ph.height;
    } else {
      px = q.x;
      py = p.heightMm - q.y;
    }
    const f = this.photoFrame();
    const x = f ? f.ox + px * f.sx : q.x;
    const y = f ? f.oy + py * f.sy : q.y;
    return { x, y, scale: (k) => [x * k, y * k] as [number, number] };
  }
}

// ---------- helpers ----------
function warpPhoto(ph: PhotoRef, img: HTMLImageElement): HTMLCanvasElement {
  const W = Math.round(ph.mmWidth);
  const H = Math.round(ph.mmHeight);
  const src = document.createElement('canvas');
  src.width = img.naturalWidth;
  src.height = img.naturalHeight;
  src.getContext('2d')!.drawImage(img, 0, 0);
  const data = src.getContext('2d')!.getImageData(0, 0, src.width, src.height).data;
  const out = document.createElement('canvas');
  out.width = W;
  out.height = H;
  const octx = out.getContext('2d')!;
  const ind = octx.createImageData(W, H);
  const inv = ph.inverse ? new Float32Array(ph.inverse) : null;
  if (!inv) return out;
  const sw = src.width;
  const sh = src.height;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = mat3Apply(inv, { x, y });
      const sx = Math.round(p.x);
      const sy = Math.round(p.y);
      const di = (y * W + x) * 4;
      if (sx < 0 || sy < 0 || sx >= sw || sy >= sh) {
        ind.data[di + 3] = 0;
        continue;
      }
      const si = (sy * sw + sx) * 4;
      ind.data[di] = data[si];
      ind.data[di + 1] = data[si + 1];
      ind.data[di + 2] = data[si + 2];
      ind.data[di + 3] = 255;
    }
  }
  octx.putImageData(ind, 0, 0);
  return out;
}

function downscaleImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const max = 1600;
        const sc = Math.min(1, max / Math.max(img.width, img.height));
        const c = document.createElement('canvas');
        c.width = Math.round(img.width * sc);
        c.height = Math.round(img.height * sc);
        c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
        resolve(c.toDataURL('image/jpeg', 0.86));
      };
      img.onerror = () => reject(new Error('无法读取图片'));
      img.src = String(reader.result);
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

function urlToDataUrl(url: string): Promise<string> {
  return fetch(url)
    .then((r) => r.blob())
    .then(
      (b) =>
        new Promise<string>((resolve) => {
          const fr = new FileReader();
          fr.onload = () => resolve(String(fr.result));
          fr.readAsDataURL(b);
        }),
    );
}

function imageSize(dataUrl: string): Promise<{ w: number; h: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve({ w: img.naturalWidth, h: img.naturalHeight });
    img.onerror = () => reject(new Error('无法读取图片'));
    img.src = dataUrl;
  });
}

/** Convex hull (monotone chain) — a decent default window outline from a sketch. */
function hull2D(pts: Vec2[]): Vec2[] {
  const ps = pts.slice().sort((a, b) => a.x - b.x || a.y - b.y);
  const cross = (o: Vec2, a: Vec2, b: Vec2) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: Vec2[] = [];
  for (const p of ps) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: Vec2[] = [];
  for (let i = ps.length - 1; i >= 0; i--) {
    const p = ps[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}
