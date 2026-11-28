/**
 * Shop order ("下料单") page.
 *
 * One row per glass piece with its fabrication code, glass, area, and cut size.
 * Grouped by glass type with sheet count and cost, plus a waste factor the shop
 * can tune. Also surfaces every cell the validator flagged so nothing
 * uncuttable reaches the cutting bench.
 */
import { h, button, clear, fmt, section, slider, toast, download, chip } from '../dom';
import { store } from '../../store/store';
import type { Page, App } from '../app';
import type { Cell, Glass, Project, ShopOrder, ShopOrderRow } from '../../core/model';
import { glassForCell } from '../editorState';
import { bbox, perimeter } from '../../core/vec';

export class OrderPage implements Page {
  private wrap!: HTMLElement;
  private waste = 1.15;

  constructor(_app: App) {
    void _app;
  }

  mount(host: HTMLElement): void {
    this.wrap = h('div', { class: 'order-wrap' });
    host.append(this.wrap);
    this.render();
    const off = store.on('cells', () => this.render());
    const prev = this.cleanup;
    this.cleanup = () => {
      prev?.();
      off();
    };
  }

  private cleanup: (() => void) | null = null;
  unmount(): void {
    this.cleanup?.();
  }
  refresh(): void {
    this.render();
  }

  private buildOrder(): ShopOrder {
    const p = store.project!;
    const pieces: ShopOrder['pieces'] = [];
    const rowMap = new Map<string, ShopOrderRow>();
    const issues: Array<{ code: string; message: string }> = [];
    for (const c of p.cells) {
      const g = glassForCell(p, c);
      const bb = bbox(c.outer);
      const w = bb.maxX - bb.minX;
      const hh = bb.maxY - bb.minY;
      pieces.push({
        code: c.code,
        glassId: g?.id ?? '',
        areaMm2: c.area,
        widthMm: w,
        heightMm: hh,
        perimeterMm: perimeter(c.outer),
        grainAngle: c.grainAngle,
      });
      for (const i of c.issues) issues.push({ code: c.code, message: i.message });
      if (!g) continue;
      const key = g.id;
      const row = rowMap.get(key) ?? {
        code: c.code,
        glassId: g.id,
        glassName: g.name,
        maker: g.maker,
        color: g.color,
        count: 0,
        areaMm2: 0,
        orderAreaMm2: 0,
        sheetCount: 0,
        cost: 0,
        broken: false,
      };
      row.count++;
      row.areaMm2 += c.area;
      row.broken = row.broken || c.broken;
      rowMap.set(key, row);
    }
    const rows = [...rowMap.values()];
    for (const row of rows) {
      const g = store.glasses.find((x) => x.id === row.glassId);
      row.orderAreaMm2 = row.areaMm2 * this.waste;
      if (g) {
        const sheetArea = g.sheetW * g.sheetH;
        row.sheetCount = Math.ceil(row.orderAreaMm2 / Math.max(1, sheetArea));
        row.cost = (row.orderAreaMm2 / 1e6) * g.costPerM2;
      }
    }
    const totalArea = rows.reduce((s, r) => s + r.areaMm2, 0);
    const totalOrder = rows.reduce((s, r) => s + r.orderAreaMm2, 0);
    const totalCost = rows.reduce((s, r) => s + r.cost, 0);
    const byGlass = rows.map((r) => ({
      glassId: r.glassId,
      name: r.glassName,
      color: r.color,
      areaMm2: r.areaMm2,
      count: r.count,
      sheetCount: r.sheetCount,
      cost: r.cost,
    }));
    return {
      projectId: p.id,
      projectName: p.name,
      generatedAt: Date.now(),
      rows: rows.sort((a, b) => b.areaMm2 - a.areaMm2),
      totalAreaMm2: totalArea,
      totalOrderAreaMm2: totalOrder,
      totalCost,
      wasteFactor: this.waste,
      pieces,
      issues,
      byGlass,
    };
  }

  private render(): void {
    const p = store.project!;
    const order = this.buildOrder();
    clear(this.wrap);
    const bad = p.cells.filter((c) => !c.cuttable);

    const head = h(
      'div',
      { class: 'order-head' },
      h(
        'div',
        {},
        h('h1', { text: '下料单' }),
        h('div', { class: 'muted', text: `${p.name} · 生成于 ${new Date(order.generatedAt).toLocaleString('zh-CN')}` }),
      ),
      h(
        'div',
        { class: 'row' },
        button('导出 CSV', { kind: 'subtle', icon: '⤓' }, () => this.exportCsv(order)),
        button('打印', { kind: 'subtle', icon: '⤓' }, () => this.print(order)),
      ),
    );

    const kpis = h(
      'div',
      { class: 'kpis' },
      kpi('玻璃块数', String(p.cells.length), '块'),
      kpi('净面积', fmt(order.totalAreaMm2 / 1e6), 'm²'),
      kpi('含损耗下单', fmt(order.totalOrderAreaMm2 / 1e6), 'm²'),
      kpi('预估成本', '¥' + fmt(order.totalCost), ''),
      kpi('玻璃种类', String(order.rows.length), '种'),
    );

    // verification banner
    const banner = h(
      'div',
      { class: 'block' },
      h(
        'div',
        { class: 'block-head' },
        h('h2', { text: '切分校验' }),
        store.lastVerifyOk ? chip('通过：无缝、无重叠、无自交', 'ok') : chip('未通过', 'bad'),
      ),
      h(
        'div',
        { style: { padding: '10px 16px' } },
        bad.length === 0
          ? h('div', { class: 'muted', text: '所有玻璃块均可真切，无尖角、窄缝或过小面积。' })
          : h(
              'div',
              { class: 'stack' },
              h('div', { class: 'badge bad', style: { alignSelf: 'flex-start' }, text: `${bad.length} 块不可切，请回到铅条页修正` }),
              ...bad.slice(0, 8).map((c) =>
                h('div', { class: 'muted', text: `${c.code}: ${c.issues.map((i) => i.message).join('；')}` }),
              ),
            ),
      ),
    );

    // by glass type
    const byGlassBlock = h(
      'div',
      { class: 'block' },
      h('div', { class: 'block-head' }, h('h2', { text: '按玻璃种类汇总' }), h('span', { class: 'muted', text: `损耗系数 ${this.waste.toFixed(2)}` })),
      buildTable(
        ['颜色', '玻璃', '厂商', '块数', '净面积', '下单面积', '整张数', '成本'],
        order.rows.map((r) => [
          h('span', { class: 'swatch', style: { background: r.color } }),
          r.glassName,
          r.maker,
          String(r.count),
          fmt(r.areaMm2 / 1e6) + ' m²',
          fmt(r.orderAreaMm2 / 1e6) + ' m²',
          String(r.sheetCount),
          '¥' + fmt(r.cost),
        ]),
        order.rows.map(() => false),
      ),
    );

    // piece table
    const sortedCells = [...p.cells].sort((a, b) => a.code.localeCompare(b.code, 'zh-CN', { numeric: true }));
    const pieceBlock = h(
      'div',
      { class: 'block' },
      h('div', { class: 'block-head' }, h('h2', { text: '逐块清单' }), h('span', { class: 'muted', text: '编号、玻璃、净面积与下料尺寸（含铅条让位）' })),
      buildTable(
        ['编号', '玻璃', '面积', '可用面积', '外接尺寸', '周长', '状态'],
        sortedCells.map((c) => {
          const g = glassForCell(p, c);
          const bb = bbox(c.outer);
          return [
            h('b', { class: 'mono', text: c.code }),
            g ? h('span', { class: 'row' }, h('span', { class: 'swatch', style: { background: g.color } }), h('span', { text: g.name })) : h('span', { class: 'muted', text: '未分配' }),
            fmt(c.area / 100) + ' cm²',
            fmt(c.usableArea / 100) + ' cm²',
            `${fmt(bb.maxX - bb.minX)}×${fmt(bb.maxY - bb.minY)}`,
            fmt(perimeter(c.outer)) + ' mm',
            c.cuttable ? chip('可切', 'ok') : chip('不可切', 'bad'),
          ];
        }),
        sortedCells.map((c) => !c.cuttable),
      ),
    );

    const notes = h(
      'div',
      { class: 'block' },
      h('div', { class: 'block-head' }, h('h2', { text: '工坊备注' })),
      h(
        'div',
        { style: { padding: '12px 16px' } },
        h('p', { class: 'muted', style: { margin: '0' }, text: p.notes ?? '' }),
        h(
          'div',
          { class: 'row', style: { marginTop: '10px' } },
          h('span', { class: 'muted', text: '损耗系数' }),
          h('input', {
            class: 'input',
            style: { width: '110px' },
            attrs: { type: 'number', value: this.waste, min: 1, max: 2, step: 0.01 },
            on: {
              change: (e) => {
                this.waste = parseFloat((e.target as HTMLInputElement).value) || 1.15;
                this.render();
              },
            },
          }),
        ),
        h('p', { class: 'muted', style: { marginTop: '8px' }, text: '面积按每块玻璃的净轮廓计算；下单面积 = 净面积 × 损耗系数，整张数按玻璃原片尺寸向上取整。' }),
      ),
    );

    this.wrap.append(head, kpis, banner, byGlassBlock, pieceBlock, notes);
  }

  private exportCsv(order: ShopOrder): void {
    const p = store.project!;
    const lines: string[] = [];
    lines.push(`# 下料单,${order.projectName}`);
    lines.push(`# 生成时间,${new Date(order.generatedAt).toISOString()}`);
    lines.push(`# 损耗系数,${order.wasteFactor}`);
    lines.push('');
    lines.push('编号,玻璃名称,厂商,面积(cm2),可用面积(cm2),外接宽(mm),外接高(mm),周长(mm),可切');
    for (const piece of order.pieces) {
      const c = p.cells.find((x) => x.code === piece.code);
      const g = store.glasses.find((x) => x.id === piece.glassId);
      lines.push(
        [
          piece.code,
          g ? csvEsc(g.name) : '未分配',
          g ? csvEsc(g.maker) : '',
          (piece.areaMm2 / 100).toFixed(1),
          c ? (c.usableArea / 100).toFixed(1) : '',
          piece.widthMm.toFixed(1),
          piece.heightMm.toFixed(1),
          piece.perimeterMm.toFixed(1),
          c?.cuttable ? '是' : '否',
        ].join(','),
      );
    }
    lines.push('');
    lines.push('汇总,净面积(m2),下单面积(m2),整张数,成本');
    for (const r of order.rows) {
      lines.push([csvEsc(r.glassName), (r.areaMm2 / 1e6).toFixed(3), (r.orderAreaMm2 / 1e6).toFixed(3), String(r.sheetCount), r.cost.toFixed(0)].join(','));
    }
    download(`${order.projectName}-下料单.csv`, '﻿' + lines.join('\n'), 'text/csv;charset=utf-8');
    toast('下料单已导出', 'ok');
  }

  private print(order: ShopOrder): void {
    const p = store.project!;
    const rows = [...p.cells]
      .sort((a, b) => a.code.localeCompare(b.code, 'zh-CN', { numeric: true }))
      .map((c) => {
        const g = glassForCell(p, c);
        const bb = bbox(c.outer);
        return `<tr><td>${c.code}</td><td>${g ? g.name : '未分配'}</td><td>${(c.area / 100).toFixed(0)}</td><td>${fmt(bb.maxX - bb.minX)}×${fmt(bb.maxY - bb.minY)}</td><td>${c.cuttable ? '可切' : '不可切'}</td></tr>`;
      })
      .join('');
    const win = window.open('', '_blank');
    if (!win) {
      toast('浏览器拦截了打印窗口', 'warn');
      return;
    }
    win.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${order.projectName} 下料单</title>
      <style>body{font:13px/1.5 system-ui,'Microsoft YaHei';margin:24px;color:#222}
      h1{font-size:19px;margin:0 0 4px} .meta{color:#777;margin-bottom:16px}
      table{border-collapse:collapse;width:100%;margin:10px 0 20px}
      th,td{border:1px solid #bbb;padding:5px 8px;text-align:left}
      th{background:#f2f0ea} td:nth-child(3),td:nth-child(4){text-align:right}
      .kpi{display:inline-block;margin-right:24px;font-size:13px}
      @media print{body{margin:12mm}}</style></head><body>
      <h1>${order.projectName} · 下料单</h1>
      <div class="meta">生成于 ${new Date(order.generatedAt).toLocaleString('zh-CN')} · 损耗系数 ${order.wasteFactor}</div>
      <div><span class="kpi">玻璃块数：${p.cells.length}</span><span class="kpi">净面积：${(order.totalAreaMm2 / 1e6).toFixed(2)} m²</span><span class="kpi">下单面积：${(order.totalOrderAreaMm2 / 1e6).toFixed(2)} m²</span><span class="kpi">预估成本：¥${order.totalCost.toFixed(0)}</span></div>
      <table><thead><tr><th>编号</th><th>玻璃</th><th>面积 cm²</th><th>外接 mm</th><th>状态</th></tr></thead><tbody>${rows}</tbody></table>
      <div style="color:#777">${p.notes ?? ''}</div>
      </body></html>`);
    win.document.close();
    win.focus();
    setTimeout(() => win.print(), 300);
  }
}

function kpi(k: string, v: string, u: string): HTMLElement {
  return h('div', { class: 'kpi' }, h('div', { class: 'k', text: k }), h('div', { class: 'v', text: v }, u ? h('span', { class: 'u', text: ' ' + u }) : null));
}

function buildTable(headers: string[], rows: Array<Array<string | Node>>, badRows: boolean[]): HTMLElement {
  const table = h('table', { class: 'data' });
  const thead = h('thead');
  const tr = h('tr');
  headers.forEach((hd, i) => tr.append(h('th', { class: i > 1 ? 'num' : '', text: hd })));
  thead.append(tr);
  const tbody = h('tbody');
  rows.forEach((row, ri) => {
    const rtr = h('tr', { class: badRows[ri] ? 'bad' : '' });
    row.forEach((cell, ci) => {
      const td = h('td', { class: ci > 1 ? 'num' : '' });
      if (typeof cell === 'string') td.textContent = cell;
      else td.append(cell as Node);
      rtr.append(td);
    });
    tbody.append(rtr);
  });
  table.append(thead, tbody);
  return h('div', { style: { maxHeight: '520px', overflow: 'auto' } }, table);
}

function csvEsc(s: string): string {
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

export { slider, section, Cell, Glass, Project };
