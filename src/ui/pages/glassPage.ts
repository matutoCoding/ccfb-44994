/**
 * Glass selection page.
 *
 * Left: the glass library (seed + user entries), each with colour, VLT,
 * unevenness, bubbles and texture, shown as a backlit swatch.
 * Centre: the window with cells coloured by their assigned glass.
 * Right: the selected glass's properties, and the cell → glass assignment tool.
 *
 * Selecting a cell in the window and clicking a glass assigns it. "自动配色"
 * fills unassigned cells with the current palette.
 */
import { h, button, clear, fmt, section, slider, colorField, toggle, select, toast, chip } from '../dom';
import { store } from '../../store/store';
import type { Page, App } from '../app';
import type { Cell, Glass, GlassTexture, Project, Vec2 } from '../../core/model';
import { glassForCell, autoAssign, nearestGlass, persist } from '../editorState';
import { fitCanvas } from '../../render/gl';
import { hexToRgb } from '../../core/color';
import { pointInRing } from '../../core/vec';
import { saveGlass, deleteGlass, listGlasses } from '../../db/db';

const TEXTURES: Array<{ value: GlassTexture; label: string }> = [
  { value: 'smooth', label: '平滑' },
  { value: 'seedy', label: '籽粒' },
  { value: 'cats-paw', label: '猫爪' },
  { value: 'ripple', label: '波纹' },
  { value: 'reamy', label: '条纹' },
  { value: 'granite', label: '花岗' },
];

export class GlassPage implements Page {
  private canvas!: HTMLCanvasElement;
  private libHost!: HTMLElement;
  private detailHost!: HTMLElement;
  private selGlass: string | null = null;
  private selCell: string | null = null;
  private raf = 0;
  private paletteSelected = new Set<string>();

  constructor(_app: App) {
    void _app;
  }

  mount(host: HTMLElement): void {
    this.selCell = store.selectedCellId;
    this.selGlass = store.glasses[0]?.id ?? null;
    const page = h('div', { class: 'page page-3col' });
    const left = h('div', { class: 'panel panel-left' });
    this.libHost = left;
    const canvasHost = h('div', { class: 'canvas-host' });
    this.canvas = h('canvas');
    canvasHost.append(this.canvas);
    const toolbar = h('div', { class: 'toolbar' });
    const paintBtn = h('button', { class: 'tool active', title: '点选玻璃块后点击玻璃分配', text: '🖌' });
    const autoBtn = h('button', { class: 'tool', title: '自动配色：把未分配的玻璃块按调色板填满', text: '⚄' });
    autoBtn.addEventListener('click', () => {
      const ids = this.paletteSelected.size ? [...this.paletteSelected] : store.glasses.map((g) => g.id);
      autoAssign(ids);
      this.draw();
      void persist();
      toast('已自动配色', 'ok');
    });
    const clearAssignBtn = h('button', { class: 'tool', title: '清空全部玻璃分配', text: '⨯' });
    clearAssignBtn.addEventListener('click', () => {
      if (!confirm('清空全部玻璃分配？')) return;
      const p = store.project!;
      p.assignment = {};
      p.cells.forEach((c) => (c.glassId = undefined));
      store.touch('cells');
      this.draw();
      void persist();
    });
    toolbar.append(paintBtn, autoBtn, clearAssignBtn);
    canvasHost.append(toolbar);

    const right = h('div', { class: 'panel' });
    this.detailHost = right;

    page.append(left, canvasHost, right);
    host.append(page);

    this.bindCanvas();
    this.buildLib();
    this.buildDetail();
    requestAnimationFrame(() => this.draw());
    const off = store.on('cells', () => {
      this.buildLib();
      this.buildDetail();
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
    this.buildLib();
    this.buildDetail();
    this.draw();
  }

  // ---------- library ----------
  private buildLib(): void {
    const host = this.libHost;
    clear(host);
    const glasses = store.glasses;
    host.append(
      section(
        '玻璃库',
        h('p', { class: 'muted', text: '点选玻璃设为当前色，再点窗上的玻璃块分配。勾选多块可做调色板。' }),
        h('div', { class: 'row' }, button('新建玻璃', { kind: 'subtle', icon: '＋' }, () => this.editGlass(null))),
      ),
    );
    const list = h('div', { class: 'glass-list' });
    for (const g of glasses) {
      const row = h('div', { class: 'glass-row' + (g.id === this.selGlass ? ' selected' : '') });
      const cb = h('input', { attrs: { type: 'checkbox', title: '加入调色板' } });
      cb.checked = this.paletteSelected.has(g.id);
      cb.addEventListener('click', (e) => {
        e.stopPropagation();
        if (cb.checked) this.paletteSelected.add(g.id);
        else this.paletteSelected.delete(g.id);
      });
      const sw = h('canvas', { class: 'glass-swatch' });
      sw.width = 52;
      sw.height = 52;
      paintSwatch(sw, g);
      const info = h(
        'div',
        { class: 'glass-info' },
        h('b', { text: g.name }),
        h('small', { text: `${g.maker} · 透光 ${(g.transmission * 100).toFixed(0)}% · ${g.thicknessMm} mm${g.bubbles ? ' · 有气泡' : ''}` }),
      );
      row.append(cb, sw, info);
      row.addEventListener('click', () => {
        this.selGlass = g.id;
        this.buildLib();
        this.buildDetail();
        this.assignSelectedGlass();
        this.draw();
      });
      list.append(row);
    }
    host.append(list);
  }

  private assignSelectedGlass(): void {
    if (!this.selGlass) return;
    const p = store.project!;
    if (this.selCell) {
      p.assignment[this.selCell] = this.selGlass;
      const c = p.cells.find((x) => x.id === this.selCell);
      if (c) c.glassId = this.selGlass;
      store.touch('cells');
      void persist();
    }
  }

  // ---------- detail ----------
  private buildDetail(): void {
    const host = this.detailHost;
    clear(host);
    const p = store.project!;
    const g = store.glasses.find((x) => x.id === this.selGlass) ?? null;
    const cell = this.selCell ? p.cells.find((c) => c.id === this.selCell) : null;

    const parts: HTMLElement[] = [];
    if (cell) {
      const cg = glassForCell(p, cell);
      parts.push(
        section(
          '选中的玻璃块',
          h('div', { class: 'row' }, h('b', { text: cell.code }), h('span', { class: 'muted', text: `${(cell.area / 100).toFixed(0)} cm²` })),
          cg
            ? h(
                'div',
                { class: 'row', style: { marginTop: '6px' } },
                h('span', { class: 'swatch', style: { background: cg.color } }),
                h('span', { text: cg.name }),
              )
            : h('p', { class: 'muted', text: '尚未分配玻璃' }),
          h(
            'div',
            { class: 'stack', style: { marginTop: '8px' } },
            button('按颜色最接近的玻璃替换（补配）', { kind: 'subtle' }, () => {
              const target = cg?.color ?? '#888888';
              const near = nearestGlass(store.glasses, target, cg?.id);
              if (near) {
                p.assignment[cell.id] = near.id;
                cell.glassId = near.id;
                store.touch('cells');
                void persist();
                toast(`已替换为 ${near.name}`, 'ok');
              }
            }),
          ),
        ),
      );
    } else {
      parts.push(section('选中的玻璃块', h('p', { class: 'muted', text: '在窗上点一块玻璃来分配当前玻璃。' })));
    }

    if (g) {
      parts.push(
        section(
          '玻璃属性',
          h('div', { class: 'row' }, h('canvas', { class: 'glass-swatch', style: { width: '40px', height: '40px' }, attrs: { width: 80, height: 80 }, id: 'detail-swatch' } as never), h('b', { text: g.name })),
          h('div', { class: 'muted', text: `${g.maker} · ${g.sheetW}×${g.sheetH} mm · ¥${g.costPerM2}/m²` }),
          slider('透光率 VLT', g.transmission, 0.03, 0.95, 0.01, (v) => {
            g.transmission = v;
            store.touch('cells');
            void saveGlass(g);
            this.refreshDetailSwatch(g);
            this.draw();
          }),
          slider('厚薄不匀', g.unevenness, 0, 0.6, 0.01, (v) => {
            g.unevenness = v;
            void saveGlass(g);
          }),
          slider('条纹强度', g.streak, 0, 1, 0.01, (v) => {
            g.streak = v;
            void saveGlass(g);
          }),
          h('div', { class: 'row', style: { marginTop: '8px' } }, chip(`纹理：${TEXTURES.find((t) => t.value === g.texture)?.label ?? g.texture}`, 'info'), g.bubbles ? chip('有气泡', 'warn') : chip('无气泡', 'ok')),
          h('div', { class: 'stack', style: { marginTop: '10px' } }, button('编辑完整参数', { kind: 'subtle' }, () => this.editGlass(g))),
        ),
      );
    }
    host.append(...parts);
    if (g) {
      const sw = document.getElementById('detail-swatch') as HTMLCanvasElement | null;
      if (sw) paintSwatch(sw, g);
    }
  }

  private refreshDetailSwatch(g: Glass): void {
    const sw = document.getElementById('detail-swatch') as HTMLCanvasElement | null;
    if (sw) paintSwatch(sw, g);
    this.buildLib();
  }

  // ---------- glass editor ----------
  private editGlass(existing: Glass | null): void {
    const isNew = !existing;
    const g: Glass = existing
      ? { ...existing }
      : {
          id: 'g-' + Math.random().toString(36).slice(2, 9),
          name: '新玻璃',
          maker: '自定',
          color: '#3f7fbf',
          transmission: 0.3,
          unevenness: 0.15,
          thicknessMm: 3.2,
          bubbles: true,
          texture: 'ripple',
          streak: 0.3,
          sheetW: 900,
          sheetH: 600,
          costPerM2: 1200,
          note: '',
        };
    const dlg = h('dialog', { class: 'modal' });
    const body = h(
      'div',
      { class: 'modal-body stack' },
      labelled('名称', h('input', { class: 'input', attrs: { value: g.name }, on: { input: (e) => (g.name = (e.target as HTMLInputElement).value) } })),
      labelled('厂商', h('input', { class: 'input', attrs: { value: g.maker }, on: { input: (e) => (g.maker = (e.target as HTMLInputElement).value) } })),
      labelled('颜色', colorField('', g.color, (v) => (g.color = v))),
      slider('透光率 VLT', g.transmission, 0.03, 0.95, 0.01, (v) => (g.transmission = v)),
      slider('厚薄不匀（手吹）', g.unevenness, 0, 0.6, 0.01, (v) => (g.unevenness = v)),
      slider('条纹强度', g.streak, 0, 1, 0.01, (v) => (g.streak = v)),
      slider('厚度（mm）', g.thicknessMm, 2, 8, 0.1, (v) => (g.thicknessMm = v)),
      select('纹理', g.texture, TEXTURES, (v) => (g.texture = v)),
      toggle('有气泡', g.bubbles, (v) => (g.bubbles = v)),
      labelled('原片尺寸 (mm)', h('div', { class: 'row' }, h('input', { class: 'input', attrs: { type: 'number', value: g.sheetW }, on: { change: (e) => (g.sheetW = parseFloat((e.target as HTMLInputElement).value)) } }), h('span', { text: '×' }), h('input', { class: 'input', attrs: { type: 'number', value: g.sheetH }, on: { change: (e) => (g.sheetH = parseFloat((e.target as HTMLInputElement).value)) } }))),
      labelled('单价 (¥/m²)', h('input', { class: 'input', attrs: { type: 'number', value: g.costPerM2 }, on: { change: (e) => (g.costPerM2 = parseFloat((e.target as HTMLInputElement).value)) } })),
      labelled('备注', h('input', { class: 'input', attrs: { value: g.note ?? '' }, on: { input: (e) => (g.note = (e.target as HTMLInputElement).value) } })),
    );
    const foot = h('div', { class: 'modal-foot' });
    if (!isNew) {
      foot.append(
        button('删除', { kind: 'danger' }, async () => {
          if (!confirm(`删除「${g.name}」？`)) return;
          await deleteGlass(g.id);
          store.glasses = await listGlasses();
          dlg.close();
          this.refresh();
        }),
      );
    }
    foot.append(
      button('取消', { kind: 'ghost' }, () => dlg.close()),
      button('保存', { kind: 'primary' }, async () => {
        const idx = store.glasses.findIndex((x) => x.id === g.id);
        if (idx >= 0) store.glasses[idx] = g;
        else store.glasses.push(g);
        await saveGlass(g);
        dlg.close();
        this.selGlass = g.id;
        this.refresh();
        toast('玻璃已保存', 'ok');
      }),
    );
    dlg.append(h('div', { class: 'modal-head' }, h('h2', { text: isNew ? '新建玻璃' : '编辑玻璃' })), body, foot);
    document.body.append(dlg);
    dlg.showModal();
    dlg.addEventListener('close', () => dlg.remove());
  }

  // ---------- canvas ----------
  private bindCanvas(): void {
    this.canvas.addEventListener('pointerdown', (e) => this.onDown(e));
    const ro = new ResizeObserver(() => this.draw());
    ro.observe(this.canvas.parentElement!);
    const prev = this.cleanup;
    this.cleanup = () => {
      prev?.();
      ro.disconnect();
    };
  }

  private onDown(e: PointerEvent): void {
    const p = this.toMm(e);
    const proj = store.project!;
    let hit: Cell | null = null;
    for (const c of proj.cells) {
      if (pointInRing(p, c.outer) && !c.holes.some((hh) => pointInRing(p, hh))) {
        hit = c;
        break;
      }
    }
    this.selCell = hit?.id ?? null;
    store.selectedCellId = this.selCell;
    if (hit && this.selGlass) {
      proj.assignment[hit.id] = this.selGlass;
      hit.glassId = this.selGlass;
      store.touch('cells');
      void persist();
    }
    this.buildDetail();
    this.draw();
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
      ctx.globalAlpha = g ? 0.55 + g.transmission * 0.45 : 0.3;
      ctx.fill('evenodd');
      ctx.globalAlpha = 1;
      if (this.selCell === c.id) {
        ctx.beginPath();
        traceRing(ctx, c.outer, toPx);
        ctx.strokeStyle = '#ffcc33';
        ctx.lineWidth = 2.4 * dpr;
        ctx.stroke();
        const [cx, cy] = toPx(c.centroid);
        ctx.font = `${11 * dpr}px ui-monospace`;
        ctx.fillStyle = '#ffcc33';
        ctx.textAlign = 'center';
        ctx.fillText(c.code, cx, cy);
      }
    }
    // lead overlay
    ctx.globalCompositeOperation = 'source-over';
    for (const c of p.cells) {
      for (const ring of c.rings) {
        ctx.beginPath();
        traceRing(ctx, ring, toPx);
        ctx.strokeStyle = 'rgba(14,13,16,0.9)';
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

function labelled(label: string, control: HTMLElement): HTMLElement {
  return h('label', { class: 'field field-inline' }, h('span', { class: 'field-label', text: label }), control);
}

/** Paint a backlit glass swatch with its texture. */
export function paintSwatch(cv: HTMLCanvasElement, g: Glass): void {
  const ctx = cv.getContext('2d');
  if (!ctx) return;
  const w = cv.width;
  const h = cv.height;
  const rgb = hexToRgb(g.color);
  // backlight gradient: brighter in the middle
  const grd = ctx.createRadialGradient(w / 2, h / 2, 2, w / 2, h / 2, w * 0.75);
  const lift = (v: number) => Math.min(255, v + 30 * g.transmission + 12);
  grd.addColorStop(0, `rgb(${lift(rgb.r)},${lift(rgb.g)},${lift(rgb.b)})`);
  grd.addColorStop(1, `rgb(${Math.max(0, rgb.r - 30)},${Math.max(0, rgb.g - 30)},${Math.max(0, rgb.b - 30)})`);
  ctx.fillStyle = grd;
  ctx.fillRect(0, 0, w, h);
  // streaky bands
  if (g.streak > 0.02) {
    for (let i = 0; i < 9; i++) {
      const y = (i / 9) * h + ((i * 13) % 7);
      ctx.fillStyle = `rgba(255,255,255,${g.streak * 0.06 * ((i * 37) % 10) / 10})`;
      ctx.fillRect(0, y, w, 1.5 + g.streak * 2);
    }
  }
  // texture
  if (g.texture === 'seedy' || g.bubbles) {
    let seed = 7;
    const rnd = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280);
    for (let i = 0; i < 26; i++) {
      const x = rnd() * w;
      const y = rnd() * h;
      const r = 0.6 + rnd() * 1.6;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(255,255,255,${0.35 + rnd() * 0.4})`;
      ctx.fill();
    }
  }
  if (g.texture === 'ripple') {
    for (let y = 0; y < h; y += 4) {
      ctx.fillStyle = `rgba(0,0,0,${0.05 + 0.05 * Math.sin(y * 0.4)})`;
      ctx.fillRect(0, y, w, 1);
    }
  }
  if (g.texture === 'cats-paw') {
    for (let i = 0; i < 6; i++) {
      const x = 6 + i * (w / 6);
      ctx.strokeStyle = 'rgba(255,255,255,0.18)';
      ctx.beginPath();
      ctx.arc(x, h / 2, 4 + (i % 3), 0, Math.PI * 2);
      ctx.stroke();
    }
  }
  if (g.texture === 'granite') {
    for (let i = 0; i < 60; i++) {
      ctx.fillStyle = `rgba(0,0,0,${0.06 + Math.random() * 0.1})`;
      ctx.fillRect(Math.random() * w, Math.random() * h, 1, 1);
    }
  }
  ctx.strokeStyle = 'rgba(0,0,0,0.35)';
  ctx.lineWidth = 1;
  ctx.strokeRect(0.5, 0.5, w - 1, h - 1);
}

export { fmt, Project };
