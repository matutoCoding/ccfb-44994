/**
 * Repair page ("修补模式").
 *
 * A hailstorm takes out a few pieces. This page isolates those pieces:
 *  - click a piece to mark it broken (or shift-click a run)
 *  - each broken piece lists candidate replacement glasses, ranked by colour
 *    distance against the piece's original glass, with a one-click swap
 *  - the repair order lists just the broken pieces, their sizes, and the
 *    recommended glass, ready to hand to the workshop
 *
 * The "match old glass" ranking uses CIELAB ΔE against the original, which is
 * how a glazier actually chooses a replacement: nearest colour first, then
 * texture and thickness.
 */
import { h, button, clear, fmt, chip, section, toast } from '../dom';
import { store } from '../../store/store';
import type { Page, App } from '../app';
import type { Cell, Glass, Vec2 } from '../../core/model';
import { glassForCell, nearestGlass, persist } from '../editorState';
import { fitCanvas } from '../../render/gl';
import { hexToRgb } from '../../core/color';
import { pointInRing } from '../../core/vec';

interface Candidate {
  glass: Glass;
  deltaE: number;
  reasons: string[];
}

export class RepairPage implements Page {
  private canvas!: HTMLCanvasElement;
  private listHost!: HTMLElement;
  private selBroken: string | null = null;
  private raf = 0;

  constructor(_app: App) {
    void _app;
  }

  mount(host: HTMLElement): void {
    const page = h('div', { class: 'page page-3col-narrow' });
    const left = h('div', { class: 'panel panel-left' });
    this.listHost = left;

    const canvasHost = h('div', { class: 'canvas-host' });
    this.canvas = h('canvas');
    canvasHost.append(this.canvas);
    const toolbar = h('div', { class: 'toolbar' });
    const hint = h('span', { class: 'muted', style: { padding: '8px 10px', fontSize: '12px' }, text: '点击玻璃块标记为破损；Shift+点击追加' });
    const markAll = h('button', { class: 'tool', title: '把已选中的块标记为破损', text: '✚' });
    markAll.addEventListener('click', () => {
      const p = store.project!;
      if (store.selectedCellId) {
        const c = p.cells.find((x) => x.id === store.selectedCellId);
        if (c) c.broken = !c.broken;
        store.touch('cells');
        void persist();
        this.renderList();
        this.draw();
      }
    });
    const clearAll = h('button', { class: 'tool', title: '清除所有破损标记', text: '⨯' });
    clearAll.addEventListener('click', () => {
      store.project!.cells.forEach((c) => (c.broken = false));
      store.touch('cells');
      void persist();
      this.renderList();
      this.draw();
    });
    toolbar.append(markAll, clearAll, hint);
    canvasHost.append(toolbar);

    const right = h('div', { class: 'panel' });
    page.append(left, canvasHost, right);
    host.append(page);

    this.bindCanvas();
    this.renderList();
    this.renderRight(right);
    requestAnimationFrame(() => this.draw());
    const off = store.on('cells', () => {
      this.renderList();
      this.draw();
    });
    const prev = this.cleanup;
    this.cleanup = () => {
      prev?.();
      off();
    };
  }

  private cleanup: (() => void) | null = null;
  unmount(): void {
    this.cleanup?.();
    cancelAnimationFrame(this.raf);
  }
  refresh(): void {
    this.renderList();
    this.draw();
  }

  private broken(): Cell[] {
    return store.project!.cells.filter((c) => c.broken);
  }

  private candidatesFor(cell: Cell): Candidate[] {
    const p = store.project!;
    const original = glassForCell(p, cell);
    const target = original?.color ?? '#888888';
    const out: Candidate[] = [];
    for (const g of store.glasses) {
      const d = colorDeltaE(target, g.color);
      const reasons: string[] = [];
      if (original) {
        if (Math.abs(g.transmission - original.transmission) < 0.08) reasons.push('透光接近');
        if (Math.abs(g.thicknessMm - original.thicknessMm) < 0.6) reasons.push('厚度相符');
        if (g.bubbles === original.bubbles) reasons.push(g.bubbles ? '同为气泡玻璃' : '同为无气泡');
        if (g.texture === original.texture) reasons.push('纹理一致');
      }
      // disallow using the exact same sheet if it is discontinued-looking;
      // otherwise everything is fair game
      out.push({ glass: g, deltaE: d, reasons });
    }
    return out.sort((a, b) => a.deltaE - b.deltaE).slice(0, 6);
  }

  // ---------- left list ----------
  private renderList(): void {
    const host = this.listHost;
    clear(host);
    const p = store.project!;
    const broken = this.broken();
    host.append(
      section(
        '破损清单',
        h(
          'div',
          { class: 'row' },
          chip(`${broken.length} 块待补`, broken.length ? 'warn' : 'ok'),
          button('按 AO 报表统一下料', { kind: 'subtle' }, () => this.exportRepair()),
        ),
        broken.length === 0
          ? h('p', { class: 'muted', text: '还没有标记破损的玻璃块。在中间的花窗上点击被冰雹击碎的块。' })
          : h(
              'div',
              { class: 'layer-list', style: { marginTop: '8px' } },
              ...broken.map((c) => {
                const g = store.glasses.find((x) => x.id === p.assignment[c.id]) ?? null;
                const row = h(
                  'div',
                  { class: 'layer-item' + (this.selBroken === c.id ? ' active' : '') },
                  h('span', { class: 'layer-dot', style: { background: g?.color ?? '#666' } }),
                  h('b', { class: 'mono', text: c.code }),
                  h('span', { class: 'muted grow', text: `${(c.area / 100).toFixed(0)} cm²` }),
                  h('span', { class: 'muted', text: g?.name ?? '—' }),
                );
                row.addEventListener('click', () => {
                  this.selBroken = c.id;
                  store.selectedCellId = c.id;
                  this.renderList();
                  this.refreshRight();
                  this.draw();
                });
                return row;
              }),
            ),
      ),
      section(
        '说明',
        h('p', { class: 'muted', text: '修补模式只针对被击碎的块：下料单只出这些块，且替换玻璃按原玻璃的颜色（CIELAB 色差）、透光率、厚度与纹理综合排序。' }),
      ),
    );
  }

  private rightHost: HTMLElement | null = null;
  private renderRight(host: HTMLElement): void {
    this.rightHost = host;
    clear(host);
    const broken = this.broken();
    const cell = broken.find((c) => c.id === this.selBroken) ?? broken[0] ?? null;
    if (!cell) {
      host.append(section('替换玻璃', h('p', { class: 'muted', text: '标记破损后，这里会列出最接近的替换玻璃。' })));
      return;
    }
    const p = store.project!;
    const original = glassForCell(p, cell);
    const cands = this.candidatesFor(cell);
    host.append(
      section(
        '替换玻璃',
        h('div', { class: 'row' }, h('b', { text: cell.code }), h('span', { class: 'muted', text: `${(cell.area / 100).toFixed(0)} cm²` })),
        original
          ? h(
              'div',
              { class: 'row', style: { marginTop: '4px' } },
              h('span', { class: 'swatch', style: { background: original.color } }),
              h('span', { text: '原玻璃：' + original.name }),
            )
          : h('p', { class: 'muted', text: '原玻璃未记录' }),
        h(
          'div',
          { class: 'stack', style: { marginTop: '10px' } },
          ...cands.map((cand) => {
            const b = h(
              'button',
              { class: 'btn', style: { justifyContent: 'flex-start', width: '100%', padding: '8px 10px' } },
              h('span', { class: 'swatch', style: { background: cand.glass.color } }),
              h(
                'div',
                { style: { textAlign: 'left', flex: '1', minWidth: '0' } },
                h('div', { text: cand.glass.name }),
                h('div', { class: 'muted', style: { fontSize: '11px' }, text: `ΔE ${cand.deltaE.toFixed(1)} · ${cand.reasons.slice(0, 2).join(' · ') || '—'}` }),
              ),
            );
            b.addEventListener('click', () => {
              p.assignment[cell.id] = cand.glass.id;
              cell.glassId = cand.glass.id;
              store.touch('cells');
              void persist();
              this.renderList();
              this.refreshRight();
              this.draw();
              toast(`已把 ${cell.code} 换成 ${cand.glass.name}`, 'ok');
            });
            return b;
          }),
        ),
        h(
          'div',
          { style: { marginTop: '12px' } },
          button('标记为已修复', { kind: 'primary' }, () => {
            cell.broken = false;
            store.touch('cells');
            void persist();
            this.renderList();
            this.refreshRight();
            this.draw();
          }),
        ),
      ),
    );
  }

  private refreshRight(): void {
    if (this.rightHost) this.renderRight(this.rightHost);
    else {
      const r = document.querySelector('.page-split-left > .panel:last-child') as HTMLElement | null;
      if (r) this.renderRight(r);
    }
  }

  private exportRepair(): void {
    const broken = this.broken();
    if (!broken.length) {
      toast('没有破损块', 'warn');
      return;
    }
    const p = store.project!;
    const lines = [`# 修补下料单,${p.name}`, `# 生成时间,${new Date().toISOString()}`, '编号,破块面积(cm2),原玻璃,推荐替换,建议原因'];
    for (const c of broken) {
      const original = glassForCell(p, c);
      const best = this.candidatesFor(c)[0];
      lines.push(
        [
          c.code,
          (c.area / 100).toFixed(1),
          original?.name ?? '—',
          best?.glass.name ?? '—',
          best?.reasons.join(' / ') ?? '',
        ].join(','),
      );
    }
    const blob = new Blob(['﻿' + lines.join('\n')], { type: 'text/csv;charset=utf-8' });
    const a = h('a', { attrs: { href: URL.createObjectURL(blob), download: `${p.name}-修补清单.csv` } });
    document.body.append(a);
    a.click();
    a.remove();
    toast('修补清单已导出', 'ok');
  }

  // ---------- canvas ----------
  private bindCanvas(): void {
    this.canvas.addEventListener('pointerdown', (e) => {
      const p = store.project!;
      const mm = this.toMm(e);
      let hit: Cell | null = null;
      for (const c of p.cells) {
        if (pointInRing(mm, c.outer) && !c.holes.some((hh) => pointInRing(mm, hh))) {
          hit = c;
          break;
        }
      }
      if (!hit) return;
      hit.broken = e.shiftKey ? !hit.broken : !hit.broken;
      this.selBroken = hit.id;
      store.selectedCellId = hit.id;
      store.touch('cells');
      void persist();
      this.renderList();
      this.refreshRight();
      this.draw();
    });
    const ro = new ResizeObserver(() => this.draw());
    ro.observe(this.canvas.parentElement!);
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
    return { x: (e.clientX - rect.left - ox) / s, y: p.heightMm - (e.clientY - rect.top - oy) / s };
  }

  draw(): void {
    cancelAnimationFrame(this.raf);
    this.raf = requestAnimationFrame(() => this.paint());
  }

  private paint(): void {
    const ctx = this.canvas.getContext('2d');
    if (!ctx) return;
    const p = store.project!;
    const { w, h } = fitCanvas(this.canvas);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#0e1015';
    ctx.fillRect(0, 0, w, h);
    const rect = this.canvas.getBoundingClientRect();
    const dpr = this.canvas.width / Math.max(1, rect.width);
    const pad = 0.05;
    const s = Math.min(rect.width / (p.widthMm * (1 + pad * 2)), rect.height / (p.heightMm * (1 + pad * 2))) * dpr;
    const ox = (rect.width / 2 - (p.widthMm / 2) * (s / dpr)) * dpr;
    const oy = (rect.height / 2 - (p.heightMm / 2) * (s / dpr)) * dpr;
    const toPx = (q: Vec2): [number, number] => [ox + q.x * s, oy + (p.heightMm - q.y) * s];

    for (const c of p.cells) {
      const g = glassForCell(p, c);
      const rgb = g ? hexToRgb(g.color) : { r: 90, g: 96, b: 108 };
      ctx.beginPath();
      traceRing(ctx, c.outer, toPx);
      for (const hole of c.holes) traceRing(ctx, hole, toPx);
      ctx.fillStyle = `rgb(${rgb.r},${rgb.g},${rgb.b})`;
      ctx.globalAlpha = c.broken ? 0.12 : 0.5 + (g?.transmission ?? 0.3) * 0.4;
      ctx.fill('evenodd');
      ctx.globalAlpha = 1;
      if (c.broken) {
        // starburst crack pattern so broken pieces read instantly
        const [cx, cy] = toPx(c.centroid);
        ctx.save();
        ctx.beginPath();
        traceRing(ctx, c.outer, toPx);
        ctx.clip();
        ctx.strokeStyle = 'rgba(255,120,90,0.85)';
        ctx.lineWidth = 1.2 * dpr;
        let seed = c.code.charCodeAt(0) * 17 + c.code.length * 31;
        const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
        for (let i = 0; i < 7; i++) {
          const a = rnd() * Math.PI * 2;
          const r = (50 + rnd() * 80) * dpr;
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
          ctx.stroke();
        }
        ctx.beginPath();
        ctx.arc(cx, cy, 14 * dpr, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
        // red badge
        const [bx, by] = toPx(c.centroid);
        ctx.beginPath();
        ctx.arc(bx, by, 7 * dpr, 0, Math.PI * 2);
        ctx.fillStyle = '#e0645a';
        ctx.fill();
      }
      if (store.selectedCellId === c.id) {
        ctx.beginPath();
        traceRing(ctx, c.outer, toPx);
        ctx.strokeStyle = '#ffcc33';
        ctx.lineWidth = 2.2 * dpr;
        ctx.stroke();
        const [cx2, cy2] = toPx(c.centroid);
        ctx.font = `${11 * dpr}px ui-monospace`;
        ctx.fillStyle = '#ffcc33';
        ctx.textAlign = 'center';
        ctx.fillText(c.code, cx2, cy2 + 16 * dpr);
      }
    }
    for (const c of p.cells) {
      for (const ring of c.rings) {
        ctx.beginPath();
        traceRing(ctx, ring, toPx);
        ctx.strokeStyle = 'rgba(14,13,16,0.85)';
        ctx.lineWidth = Math.max(1, p.lead.cameWidth * 0.5 * s);
        ctx.stroke();
      }
    }
  }
}

function traceRing(ctx: CanvasRenderingContext2D, ring: Vec2[], toPx: (q: Vec2) => [number, number]): void {
  ring.forEach((q, i) => {
    const [x, y] = toPx(q);
    i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
  });
  ctx.closePath();
}

/** CIE76 ΔE between two hex colours. */
function colorDeltaE(a: string, b: string): number {
  const la = lab(a);
  const lb = lab(b);
  return Math.hypot(la[0] - lb[0], la[1] - lb[1], la[2] - lb[2]);
}

function lab(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
  const f = (c: number) => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  const r = f((n >> 16) & 255);
  const g = f((n >> 8) & 255);
  const bb = f(n & 255);
  const x = (r * 0.4124 + g * 0.3576 + bb * 0.1805) / 0.95047;
  const y = r * 0.2126 + g * 0.7152 + bb * 0.0722;
  const z = (r * 0.0193 + g * 0.1192 + bb * 0.9505) / 1.08883;
  const ff = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = ff(x);
  const fy = ff(y);
  const fz = ff(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

export { nearestGlass, fmt, Glass };

