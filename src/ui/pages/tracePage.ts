/** 照片描图页：老照片导入、四点透视校正、在设计平面上描轮廓线 */
import { h } from '../dom';
import { currentProject, setState, toast, updateProject } from '../../state/store';
import { ProjectCanvas } from '../ProjectCanvas';
import { toScreen, toDesign } from '../viewport';
import { Vec2, dist, pointInPolygon } from '../../core/geometry/vec';
import { idb } from '../../model/idb';
import { inverseHomography, warpQuadToRect } from '../../core/geometry/homography';

class TraceCanvas extends ProjectCanvas {
  img: HTMLImageElement | null = null;
  imgW = 0;
  imgH = 0;
  private drag: { kind: 'corner'; index: number } | { kind: 'stroke'; current: { a: Vec2; b: Vec2 } } | null = null;
  private hoverCorner = -1;
  showImage = true;
  onChange: () => void = () => {};

  async loadImage(): Promise<void> {
    const ref = this.project.reference;
    if (!ref) return;
    const row = await idb.getImage(ref.id);
    if (!row) return;
    const url = URL.createObjectURL(row.blob);
    const img = new Image();
    await new Promise((res, rej) => {
      img.onload = res;
      img.onerror = rej;
      img.src = url;
    });
    this.img = img;
    this.imgW = row.meta.width;
    this.imgH = row.meta.height;
    this.draw();
  }

  draw(): void {
    const ctx = this.ctx;
    const rect = this.canvas.getBoundingClientRect();
    ctx.clearRect(0, 0, rect.width, rect.height);
    // 背景网格
    ctx.strokeStyle = 'rgba(255,255,255,0.04)';
    ctx.lineWidth = 1;
    const grid = 100 * this.vp.scale;
    for (let x = this.vp.ox % grid; x < rect.width; x += grid) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, rect.height);
      ctx.stroke();
    }
    for (let y = this.vp.oy % grid; y < rect.height; y += grid) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(rect.width, y);
      ctx.stroke();
    }

    if (this.showImage && this.img && this.project.reference) {
      this.drawWarpedPhoto();
    }
    this.drawBoundary();
    this.drawStrokes();
    this.drawCorners();
  }

  private drawWarpedPhoto(): void {
    const ref = this.project.reference!;
    const ctx = this.ctx;
    const Hinv = inverseHomography(ref.imageCorners, ref.designCorners);
    // 设计平面外接矩形 → 屏幕
    const xs = ref.designCorners.map((p) => p.x);
    const ys = ref.designCorners.map((p) => p.y);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const p0 = toScreen(this.vp, { x: minX, y: minY });
    const p1 = toScreen(this.vp, { x: maxX, y: maxY });
    ctx.save();
    ctx.globalAlpha = ref.opacity;
    // 在屏幕空间做校正：把设计矩形映射回图像
    const screenHinv = inverseHomography(
      ref.imageCorners,
      ref.designCorners.map((d) => toScreen(this.vp, d)),
    );
    warpQuadToRect(ctx, this.img!, this.imgW, this.imgH, screenHinv, {
      x: p0.x,
      y: p0.y,
      w: p1.x - p0.x,
      h: p1.y - p0.y,
    }, 20);
    ctx.restore();
    void Hinv;
  }

  private drawCorners(): void {
    const ref = this.project.reference;
    if (!ref || !this.showImage) return;
    const ctx = this.ctx;
    ref.imageCorners.forEach((_, i) => {
      const d = ref.designCorners[i];
      const s = toScreen(this.vp, d);
      ctx.beginPath();
      ctx.arc(s.x, s.y, this.hoverCorner === i ? 9 : 7, 0, Math.PI * 2);
      ctx.fillStyle = this.hoverCorner === i ? '#c9a35c' : '#7fb0d9';
      ctx.fill();
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.fillStyle = '#fff';
      ctx.font = '11px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(String(i + 1), s.x, s.y - 12);
    });
  }

  hitCorner(p: Vec2): number {
    const ref = this.project.reference;
    if (!ref) return -1;
    for (let i = 0; i < ref.designCorners.length; i++) {
      if (dist(p, ref.designCorners[i]) <= 20) return i;
    }
    return -1;
  }

  startMouse(ev: MouseEvent): void {
    const p = this.eventPos(ev);
    const ci = this.hitCorner(p);
    if (ci >= 0) {
      this.drag = { kind: 'corner', index: ci };
      this.hoverCorner = ci;
      return;
    }
    if (pointInPolygon(p, this.project.boundary)) {
      this.drag = { kind: 'stroke', current: { a: p, b: p } };
    }
  }

  moveMouse(ev: MouseEvent): void {
    const p = this.eventPos(ev);
    if (!this.drag) {
      this.hoverCorner = this.hitCorner(p);
      this.canvas.style.cursor = this.hoverCorner >= 0 ? 'grab' : 'crosshair';
      this.draw();
      return;
    }
    if (this.drag.kind === 'corner') {
      const ref = this.project.reference!;
      ref.designCorners[this.drag.index] = p;
      this.draw();
    } else {
      this.drag.current.b = p;
      this.draw();
      const ctx = this.ctx;
      const a = toScreen(this.vp, this.drag.current.a);
      const b = toScreen(this.vp, this.drag.current.b);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.strokeStyle = '#e6e8ec';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 4]);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  endMouse(): void {
    if (this.drag?.kind === 'stroke') {
      const { a, b } = this.drag.current;
      if (dist(a, b) > 12) {
        this.project.strokes.push({ a, b });
        this.onChange();
      }
    } else if (this.drag?.kind === 'corner') {
      this.onChange();
    }
    this.drag = null;
    this.draw();
  }

  undoStroke(): void {
    this.project.strokes.pop();
    this.onChange();
    this.draw();
  }
}

export function renderTracePage(stage: HTMLElement, sidebar: HTMLElement): { canvas: TraceCanvas } | null {
  const project = currentProject();
  if (!project) return null;
  const cv = new TraceCanvas(project);
  cv.attach(stage);
  void cv.loadImage();

  cv.onChange = () => void updateProject(() => {});

  cv.canvas.addEventListener('mousedown', (e) => cv.startMouse(e));
  cv.canvas.addEventListener('mousemove', (e) => cv.moveMouse(e));
  cv.canvas.addEventListener('mouseup', () => cv.endMouse());
  cv.canvas.addEventListener('mouseleave', () => cv.endMouse());

  const fileInput = h('input', { type: 'file', accept: 'image/*', style: 'display:none' }) as HTMLInputElement;
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    if (!file || !project.reference) return;
    const url = URL.createObjectURL(file);
    const img = new Image();
    await new Promise((res, rej) => {
      img.onload = res;
      img.onerror = rej;
      img.src = url;
    });
    await idb.putImage(project.reference.id, file, {
      ...stripRef(project.reference),
      width: img.naturalWidth,
      height: img.naturalHeight,
      imageCorners: [
        { x: img.naturalWidth * 0.08, y: img.naturalHeight * 0.06 },
        { x: img.naturalWidth * 0.92, y: img.naturalHeight * 0.06 },
        { x: img.naturalWidth * 0.92, y: img.naturalHeight * 0.94 },
        { x: img.naturalWidth * 0.08, y: img.naturalHeight * 0.94 },
      ],
    });
    project.reference.width = img.naturalWidth;
    project.reference.height = img.naturalHeight;
    await updateProject(() => {});
    await cv.loadImage();
    toast('照片已导入，拖动四角对齐窗洞后即可描线');
  });

  sidebar.replaceChildren(
    h('div', { class: 'card' },
      h('h3', {}, '照片透视校正'),
      h('p', { style: 'font-size:12px;color:var(--fg-dim);line-height:1.7;margin:0 0 10px' },
        '拖动画布上的 4 个角点，把老照片窗洞四角对齐设计平面。校正后在窗洞内按下鼠标拖动即可描一条轮廓线。'),
      h('button', { class: 'btn', style: 'width:100%', onclick: () => fileInput.click() }, '导入老照片…'),
      fileInput,
      h('div', { class: 'field', style: 'margin-top:10px' },
        h('label', {}, `照片不透明度 ${Math.round((project.reference?.opacity ?? 0.5) * 100)}%`),
        (() => {
          const range = h('input', { type: 'range', min: '0.1', max: '1', step: '0.05', value: String(project.reference?.opacity ?? 0.5) }) as HTMLInputElement;
          range.addEventListener('input', () => {
            if (project.reference) project.reference.opacity = Number(range.value);
            cv.showImage = true;
            cv.draw();
          });
          range.addEventListener('change', () => void updateProject(() => {}));
          return range;
        })(),
      ),
      h('div', { class: 'row' },
        h('button', {
          class: 'btn',
          onclick: () => { cv.showImage = !cv.showImage; cv.draw(); },
        }, '显示/隐藏照片'),
      ),
    ),
    h('div', { class: 'card' },
      h('h3', {}, '描线工具'),
      h('div', { class: 'kv' }, h('span', {}, '已描线段'), h('b', {}, String(project.strokes.length))),
      h('div', { class: 'row', style: 'margin-top:8px' },
        h('button', { class: 'btn', onclick: () => cv.undoStroke() }, '撤销最后一条'),
        h('button', {
          class: 'btn danger',
          onclick: async () => {
            if (!confirm('清空所有描线？')) return;
            await updateProject((p) => { p.strokes = []; });
            cv.draw();
            toast('描线已清空');
          },
        }, '清空'),
      ),
    ),
    h('div', { class: 'card' },
      h('h3', {}, '下一步'),
      h('p', { style: 'font-size:12px;color:var(--fg-dim);line-height:1.7' },
        '描完轮廓后进入「铅条设计」页，系统会在 Web Worker 中自动求交切分、提取玻璃块并校验可切割性。'),
      h('button', {
        class: 'btn primary', style: 'width:100%',
        onclick: () => setState({ activePage: 'lead' }),
      }, '前往铅条设计 →'),
    ),
  );

  return { canvas: cv };
}

function stripRef(ref: NonNullable<import('../../model/types').Project['reference']>) {
  const { id: _id, ...meta } = ref;
  return meta;
}
