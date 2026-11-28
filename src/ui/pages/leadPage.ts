/**
 * Lead design page.
 *
 * Left: live cut statistics and the verification panel (the "能真切吗" readout).
 * Centre: the window on a drawing canvas — draw lead lines, drag solder joints,
 *         select cells.
 * Right: lead came settings and cell inspection.
 *
 * The canvas is 2D, not WebGL, because this is a drafting surface: crisp hairlines,
 * hit-testing and text all matter more than shading. The WebGL renderer is used
 * on the preview page, where photo-realism matters.
 */
import { h, button, clear, fmt, section, slider, chip } from '../dom';
import { store } from '../../store/store';
import type { Page, App } from '../app';
import type { Cell, SketchStroke, Vec2 } from '../../core/model';
import { lancetStrokes, roseStrokes } from '../../data/seedProjects';
import { glassForCell } from '../editorState';
import { fitCanvas } from '../../render/gl';
import { hexToRgb } from '../../core/color';
import { pointInRing } from '../../core/vec';

type Tool = 'select' | 'lead' | 'erase' | 'solder';

export class LeadPage implements Page {
  private app: App;
  private canvas!: HTMLCanvasElement;
  private tool: Tool = 'select';
  private drawing: Vec2[] | null = null;
  private dragSolder: number | null = null;
  private hover: Vec2 | null = null;
  private selCell: string | null = null;
  private statsHost!: HTMLElement;
  private inspectHost!: HTMLElement;
  private hoverSolder = -1;
  private raf = 0;
  private keyHandler = (e: KeyboardEvent) => this.onKey(e);

  constructor(app: App) {
    this.app = app;
  }

  mount(host: HTMLElement): void {

    this.selCell = store.selectedCellId;

    const page = h('div', { class: 'page page-split' });

    const canvasHost = h('div', { class: 'canvas-host' });
    this.canvas = h('canvas');
    canvasHost.append(this.canvas);

    // toolbar
    const tools: Array<{ id: Tool; glyph: string; title: string }> = [
      { id: 'select', glyph: '⤢', title: '选择玻璃块 (V)；按住 Alt 点击拖动焊点' },
      { id: 'lead', glyph: '╱', title: '画铅条 (L)：按住拖动，松开成线' },
      { id: 'erase', glyph: '⌫', title: '擦除铅条 (E)：点击一条铅条删除' },
      { id: 'solder', glyph: '●', title: '焊点 (S)：点击并拖动焊点位置' },
    ];
    const toolbar = h('div', { class: 'toolbar' });
    for (const t of tools) {
      const b = h('button', { class: 'tool' + (this.tool === t.id ? ' active' : ''), title: t.title, text: t.glyph });
      b.dataset.tool = t.id;
      b.addEventListener('click', () => this.setTool(t.id));
      toolbar.append(b);
    }
    toolbar.append(h('div', { class: 'tool-sep' }));
    const undoBtn = h('button', { class: 'tool', title: '删除最后一条铅条 (Ctrl+Z)', text: '↶' });
    undoBtn.addEventListener('click', () => this.undoStroke());
    const clearBtn = h('button', { class: 'tool', title: '清空所有铅条', text: '⨯' });
    clearBtn.addEventListener('click', () => {
      if (!confirm('清空全部手绘铅条？')) return;
      store.project!.strokes = [];
      store.touch('project');
      void this.app.recompute();
    });
    toolbar.append(undoBtn, clearBtn);

    const rightToolbar = h('div', { class: 'toolbar right' });
    const remakeBtn = h('button', { class: 'tool', title: '重新生成示例铅条设计', text: '⟳' });
    remakeBtn.addEventListener('click', () => this.resetDesign());
    const fitBtn = h('button', { class: 'tool', title: '适应窗口', text: '⤡' });
    fitBtn.addEventListener('click', () => this.draw());
    rightToolbar.append(remakeBtn, fitBtn);

    canvasHost.append(toolbar, rightToolbar);
    this.statsHost = h('div', { class: 'badge-host' });
    canvasHost.append(this.statsHost);

    // side panel
    const panel = h('div', { class: 'panel' });
    this.inspectHost = h('div');
    this.buildPanel(panel);

    page.append(canvasHost, panel);
    host.append(page);

    this.bindCanvas();
    window.addEventListener('keydown', this.keyHandler);
    requestAnimationFrame(() => this.draw());

    const off = store.on('cells', () => {
      this.buildStats();
      this.buildInspect();
      this.draw();
    });
    this.cleanup = () => off();
    this.buildStats();
    this.buildInspect();
  }

  private cleanup: (() => void) | null = null;

  unmount(): void {
    this.cleanup?.();
    window.removeEventListener('keydown', this.keyHandler);
    cancelAnimationFrame(this.raf);
  }

  refresh(): void {
    this.buildStats();
    this.buildInspect();
    this.draw();
  }

  private setTool(t: Tool): void {
    this.tool = t;
    document.querySelectorAll('.tool[data-tool]').forEach((el) => {
      el.classList.toggle('active', (el as HTMLElement).dataset.tool === t);
    });
  }

  private onKey(e: KeyboardEvent): void {
    if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
    if (e.ctrlKey && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      this.undoStroke();
      return;
    }
    const k = e.key.toLowerCase();
    if (k === 'v') this.setTool('select');
    if (k === 'l') this.setTool('lead');
    if (k === 'e') this.setTool('erase');
    if (k === 's') this.setTool('solder');
  }

  private undoStroke(): void {
    const p = store.project;
    if (!p || !p.strokes.length) return;
    p.strokes.pop();
    store.touch('project');
    void this.app.recompute();
  }

  private resetDesign(): void {
    const p = store.project;
    if (!p) return;
    p.strokes = p.kind === 'rose' ? roseStrokes(p.widthMm / 2) : lancetStrokes(p.widthMm, p.heightMm);
    store.touch('project');
    void this.app.recompute();
  }

  // ---------- panel ----------
  private buildPanel(panel: HTMLElement): void {
    const p = store.project!;
    panel.append(
      section(
        '铅条',
        slider('铅条宽（mm）', p.lead.cameWidth, 2.5, 8, 0.5, (v) => {
          p.lead.cameWidth = v;
          store.touch('project');
          void this.app.recompute(true);
        }),
        slider('玻璃边距（mm）', p.lead.foilMm, 0, 1.5, 0.1, (v) => {
          p.lead.foilMm = v;
          store.touch('project');
          void this.app.recompute(true);
        }),
        slider('焊点半径（mm）', p.lead.solderRadius, 1.5, 6, 0.2, (v) => {
          p.lead.solderRadius = v;
          store.touch('project');
          this.draw();
        }),
      ),
      this.inspectHost,
      section(
        '可用操作',
        h(
          'div',
          { class: 'stack' },
          button('重新切分（应用勾选）', { kind: 'primary', icon: '⎇' }, () => void this.app.recompute()),
          button('清空焊点位移', { kind: 'ghost' }, () => {
            p.solders = p.solders.map((s) => ({ ...s, moved: false }));
            store.touch('project');
            void this.app.recompute();
          }),
        ),
      ),
    );
  }

  private buildStats(): void {
    clear(this.statsHost);
    const p = store.project!;
    const bad = p.cells.filter((c) => !c.cuttable).length;
    const issues = p.cells.reduce((s, c) => s + c.issues.length, 0);
    const verifyOk = store.lastVerifyOk;
    const totalArea = p.cells.reduce((s, c) => s + c.area, 0) / 1e6;
    this.statsHost.append(
      h(
        'div',
        { class: 'badge ' + (verifyOk ? 'ok' : 'bad') },
        verifyOk ? `✓ 切分校验通过 · ${p.cells.length} 块` : `✗ 切分校验未通过 · ${p.cells.length} 块`,
      ),
      bad > 0 ? h('div', { class: 'badge bad', text: `⚠ ${bad} 块无法真切 · ${issues} 项问题` }) : h('div', { class: 'badge ok', text: '✓ 全部可真切' }),
      h('div', { class: 'badge', text: `玻璃总面积 ${fmt(totalArea)} m²` }),
    );
  }

  private buildInspect(): void {
    clear(this.inspectHost);
    const p = store.project!;
    const cell = this.selCell ? p.cells.find((c) => c.id === this.selCell) : null;
    if (!cell) {
      this.inspectHost.append(
        section(
          '选中的玻璃块',
          h('p', { class: 'muted', text: '在画布上点击一块玻璃查看编号、面积与可切性。' }),
        ),
      );
      return;
    }
    const g = glassForCell(p, cell);
    const rows: HTMLElement[] = [
      h(
        'div',
        { class: 'row' },
        h('b', { style: { fontSize: '16px' }, text: cell.code }),
        cell.cuttable ? chip('可切', 'ok') : chip('不可切', 'bad'),
        h('span', { class: 'muted', text: `面积 ${(cell.area / 100).toFixed(0)} cm²` }),
      ),
      h('div', { class: 'muted', text: `可用玻璃 ${(cell.usableArea / 100).toFixed(0)} cm² · 最窄 ${cell.widthMm.toFixed(1)} mm · 最小角 ${cell.minCornerDeg.toFixed(0)}°` }),
    ];
    if (g) {
      rows.push(
        h(
          'div',
          { class: 'row', style: { marginTop: '6px' } },
          h('span', { class: 'swatch', style: { background: g.color } }),
          h('span', { text: `${g.maker} ${g.name}` }),
          h('span', { class: 'muted', text: `透光 ${(g.transmission * 100).toFixed(0)}%` }),
        ),
      );
    } else {
      rows.push(h('div', { class: 'muted', text: '未指定玻璃，可在「选玻璃」页分配。' }));
    }
    if (cell.issues.length) {
      rows.push(
        h(
          'ul',
          { style: { margin: '6px 0 0', paddingLeft: '16px', color: 'var(--bad)', fontSize: '12px' } },
          ...cell.issues.map((i) => h('li', { text: i.message })),
        ),
      );
    }
    this.inspectHost.append(section('选中的玻璃块', ...rows));
  }

  // ---------- canvas ----------
  private bindCanvas(): void {
    const c = this.canvas;
    c.addEventListener('pointerdown', (e) => this.onDown(e));
    c.addEventListener('pointermove', (e) => this.onMove(e));
    c.addEventListener('pointerup', (e) => this.onUp(e));
    c.addEventListener('pointerleave', () => {
      this.hover = null;
      this.draw();
    });
    c.addEventListener('dblclick', () => this.draw());
    const ro = new ResizeObserver(() => this.draw());
    ro.observe(c.parentElement!);
    const prev = this.cleanup;
    this.cleanup = () => {
      prev?.();
      ro.disconnect();
    };
  }

  private toMm(e: PointerEvent): Vec2 {
    const rect = this.canvas.getBoundingClientRect();
    const p = store.project!;
    const pad = 0.05;
    const s = Math.min(rect.width / (p.widthMm * (1 + pad * 2)), rect.height / (p.heightMm * (1 + pad * 2)));
    const ox = rect.width / 2 - (p.widthMm / 2) * s;
    const oy = rect.height / 2 - (p.heightMm / 2) * s;
    return {
      x: (e.clientX - rect.left - ox) / s,
      y: p.heightMm - (e.clientY - rect.top - oy) / s,
    };
  }

  private nearSolder(p: Vec2): number {
    const proj = store.project!;
    const r = proj.lead.solderRadius * 1.6;
    let best = -1;
    let bestD = r;
    proj.solders.forEach((s, i) => {
      const d = Math.hypot(s.pos.x - p.x, s.pos.y - p.y);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    });
    return best;
  }

  private onDown(e: PointerEvent): void {
    const p = this.toMm(e);
    this.canvas.setPointerCapture(e.pointerId);
    if (this.tool === 'lead' && e.button === 0) {
      this.drawing = [p];
      return;
    }
    if (this.tool === 'erase' || (e.button === 2 && this.tool === 'select')) {
      this.eraseAt(p);
      return;
    }
    // Solders are dense along every lead line, so dragging them must be an
    // explicit tool (or held Alt); otherwise a click in select mode would hit a
    // joint instead of the cell underneath it, and cells could never be picked.
    const si = this.nearSolder(p);
    if (this.tool === 'solder' || (this.tool === 'select' && e.altKey && si >= 0)) {
      if (si >= 0) {
        this.dragSolder = si;
        return;
      }
    }
    if (this.tool === 'select') {
      const cell = this.cellAt(p);
      this.selCell = cell?.id ?? null;
      store.selectedCellId = this.selCell;
      this.buildInspect();
      this.draw();
    }
  }

  private onMove(e: PointerEvent): void {
    const p = this.toMm(e);
    this.hover = p;
    if (this.drawing) {
      const last = this.drawing[this.drawing.length - 1];
      if (Math.hypot(p.x - last.x, p.y - last.y) > 3) this.drawing.push(p);
    }
    if (this.dragSolder !== null) {
      const proj = store.project!;
      const s = proj.solders[this.dragSolder];
      if (s) {
        s.pos = p;
        s.moved = true;
      }
    }
    this.hoverSolder = this.nearSolder(p);
    this.draw();
  }

  private onUp(e: PointerEvent): void {
    if (this.drawing) {
      const pts = this.drawing;
      this.drawing = null;
      if (pts.length >= 2 && polylineLen(pts) > 6) {
        const stroke: SketchStroke = {
          id: 'stroke-' + Math.random().toString(36).slice(2, 9),
          kind: 'lead',
          pts,
          closed: false,
        };
        store.project!.strokes.push(stroke);
        store.touch('project');
        void this.app.recompute();
      }
      this.draw();
    }
    if (this.dragSolder !== null) {
      this.dragSolder = null;
      store.touch('project');
      void this.app.recompute();
    }
    this.canvas.releasePointerCapture(e.pointerId);
  }

  private cellAt(p: Vec2): Cell | null {
    const proj = store.project!;
    for (const c of proj.cells) {
      if (!pointInRing(p, c.outer)) continue;
      if (c.holes.some((hh) => pointInRing(p, hh))) continue;
      return c;
    }
    return null;
  }

  private eraseAt(p: Vec2): void {
    const proj = store.project!;
    let best = -1;
    let bestD = 18 / this.currentScale();
    proj.strokes.forEach((s, i) => {
      for (let k = 0; k + 1 < s.pts.length; k++) {
        const d = segDist(p, s.pts[k], s.pts[k + 1]);
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      }
      if (s.closed && s.pts.length > 2) {
        const d = segDist(p, s.pts[s.pts.length - 1], s.pts[0]);
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      }
    });
    if (best >= 0) {
      proj.strokes.splice(best, 1);
      store.touch('project');
      void this.app.recompute();
    }
  }

  private currentScale(): number {
    const rect = this.canvas.getBoundingClientRect();
    const p = store.project!;
    const pad = 0.05;
    return Math.min(rect.width / (p.widthMm * (1 + pad * 2)), rect.height / (p.heightMm * (1 + pad * 2)));
  }

  draw(): void {
    cancelAnimationFrame(this.raf);
    this.raf = requestAnimationFrame(() => this.paint());
  }

  private paint(): void {
    const p = store.project;
    if (!p) return;
    const ctx = this.canvas.getContext('2d');
    if (!ctx) return;
    const { w, h } = fitCanvas(this.canvas);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = getComputedStyle(document.body).getPropertyValue('--glass-bg') || '#0e1015';
    ctx.fillRect(0, 0, w, h);

    const rect = this.canvas.getBoundingClientRect();
    const dpr = this.canvas.width / Math.max(1, rect.width);
    const pad = 0.05;
    const s = Math.min(rect.width / (p.widthMm * (1 + pad * 2)), rect.height / (p.heightMm * (1 + pad * 2))) * dpr;
    const mmToPx = (q: Vec2): [number, number] => {
      const x = (rect.width / 2 - (p.widthMm / 2) * (s / dpr)) * dpr + q.x * s;
      const y = (rect.height / 2 + (p.heightMm / 2) * (s / dpr)) * dpr - q.y * s;
      return [x, y];
    };

    // window outline fill
    ctx.beginPath();
    p.outline.forEach((q, i) => {
      const [x, y] = mmToPx(q);
      i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    });
    ctx.closePath();
    ctx.fillStyle = 'rgba(255,255,255,0.02)';
    ctx.fill();

    // cells
    for (const c of p.cells) {
      const g = glassForCell(p, c);
      const rgb = g ? hexToRgb(g.color) : { r: 110, g: 116, b: 128 };
      ctx.beginPath();
      drawRingPath(ctx, c.outer, mmToPx);
      for (const hole of c.holes) drawRingPath(ctx, hole, mmToPx);
      const alpha = g ? 0.24 + (g.transmission ?? 0.4) * 0.42 : 0.14;
      ctx.fillStyle = `rgba(${rgb.r},${rgb.g},${rgb.b},${alpha})`;
      ctx.fill('evenodd');
      if (!c.cuttable) {
        // hatch uncuttable cells so the designer can see at a glance
        ctx.save();
        ctx.beginPath();
        drawRingPath(ctx, c.outer, mmToPx);
        for (const hole of c.holes) drawRingPath(ctx, hole, mmToPx);
        ctx.clip('evenodd');
        ctx.strokeStyle = 'rgba(230,90,70,0.42)';
        ctx.lineWidth = 1.2 * dpr;
        const bb = cellBox(c);
        const [x0, y0] = mmToPx({ x: bb.minX, y: bb.minY });
        const [x1, y1] = mmToPx({ x: bb.maxX, y: bb.maxY });
        for (let k = -Math.abs(y1 - y0); k < Math.abs(x1 - x0); k += 12 * dpr) {
          ctx.beginPath();
          ctx.moveTo(x0 + k, y0);
          ctx.lineTo(x0 + k + Math.abs(y1 - y0), y1);
          ctx.stroke();
        }
        ctx.restore();
      }
      if (this.selCell === c.id) {
        ctx.beginPath();
        drawRingPath(ctx, c.outer, mmToPx);
        ctx.strokeStyle = '#ffcc33';
        ctx.lineWidth = 2.2 * dpr;
        ctx.stroke();
        // code label
        const [cx, cy] = mmToPx(c.centroid);
        ctx.font = `${11 * dpr}px ui-monospace, monospace`;
        ctx.fillStyle = '#ffcc33';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(c.code, cx, cy);
      }
    }

    // lead lines (strokes) with the actual came width
    const cameW = Math.max(0.45, p.lead.cameWidth * 0.55) * s;
    for (const st of p.strokes) {
      ctx.beginPath();
      st.pts.forEach((q, i) => {
        const [x, y] = mmToPx(q);
        i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
      });
      if (st.closed) ctx.closePath();
      ctx.strokeStyle = 'rgba(12,11,14,0.92)';
      ctx.lineWidth = Math.max(1.2 * dpr, cameW);
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.stroke();
      // thin highlight so the came reads as metal
      ctx.strokeStyle = 'rgba(210,205,190,0.14)';
      ctx.lineWidth = Math.max(0.8 * dpr, cameW * 0.32);
      ctx.stroke();
    }

    // border came
    ctx.beginPath();
    drawRingPath(ctx, p.outline, mmToPx);
    ctx.strokeStyle = 'rgba(12,11,14,0.95)';
    ctx.lineWidth = Math.max(2 * dpr, p.lead.cameWidth * 0.62 * s);
    ctx.stroke();

    // solder joints
    p.solders.forEach((sm, i) => {
      const [x, y] = mmToPx(sm.pos);
      const rr = Math.max(2.4 * dpr, p.lead.solderRadius * s);
      ctx.beginPath();
      ctx.arc(x, y, rr, 0, Math.PI * 2);
      ctx.fillStyle = sm.moved ? 'rgba(255,204,51,0.92)' : 'rgba(214,210,196,0.9)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(20,18,16,0.8)';
      ctx.lineWidth = 1 * dpr;
      ctx.stroke();
      if (i === this.hoverSolder) {
        ctx.beginPath();
        ctx.arc(x, y, rr + 3 * dpr, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(255,204,51,0.8)';
        ctx.lineWidth = 1.5 * dpr;
        ctx.stroke();
      }
    });

    // in-progress stroke
    if (this.drawing && this.drawing.length > 1) {
      ctx.beginPath();
      this.drawing.forEach((q, i) => {
        const [x, y] = mmToPx(q);
        i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
      });
      ctx.strokeStyle = '#5aa7c4';
      ctx.lineWidth = Math.max(1.5 * dpr, cameW);
      ctx.stroke();
    }

    // cursor crosshair for lead tool
    if (this.tool === 'lead' && this.hover) {
      const [x, y] = mmToPx(this.hover);
      ctx.strokeStyle = 'rgba(90,167,196,0.5)';
      ctx.lineWidth = 1 * dpr;
      ctx.beginPath();
      ctx.moveTo(x - 8 * dpr, y);
      ctx.lineTo(x + 8 * dpr, y);
      ctx.moveTo(x, y - 8 * dpr);
      ctx.lineTo(x, y + 8 * dpr);
      ctx.stroke();
    }
  }
}

function drawRingPath(ctx: CanvasRenderingContext2D, ring: Vec2[], toPx: (q: Vec2) => [number, number]): void {
  ring.forEach((q, i) => {
    const [x, y] = toPx(q);
    i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
  });
  ctx.closePath();
}

function polylineLen(pts: Vec2[]): number {
  let s = 0;
  for (let i = 1; i < pts.length; i++) s += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  return s;
}

function segDist(p: Vec2, a: Vec2, b: Vec2): number {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const l2 = abx * abx + aby * aby;
  const t = l2 > 1e-9 ? Math.max(0, Math.min(1, ((p.x - a.x) * abx + (p.y - a.y) * aby) / l2)) : 0;
  return Math.hypot(p.x - (a.x + abx * t), p.y - (a.y + aby * t));
}

function cellBox(c: Cell): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const q of c.outer) {
    minX = Math.min(minX, q.x);
    minY = Math.min(minY, q.y);
    maxX = Math.max(maxX, q.x);
    maxY = Math.max(maxY, q.y);
  }
  return { minX, minY, maxX, maxY };
}

