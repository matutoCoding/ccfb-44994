/** 下料单页：逐块编号明细、按玻璃种类汇总、损耗与库存、CSV 导出 */
import { h } from '../dom';
import { currentProject, getState, toast } from '../../state/store';
import { buildCutList, panelLabel, DEFAULT_CUT_OPTIONS } from '../../core/cutlist/cutlist';
import { idb } from '../../model/idb';
import { download } from '../dom';

export function renderCutlistPage(stage: HTMLElement, sidebar: HTMLElement): void {
  const project = currentProject();
  if (!project || !project.mesh) {
    stage.replaceChildren(h('div', { class: 'empty' }, '请先完成铅条切分'));
    sidebar.replaceChildren();
    return;
  }
  const summary = buildCutList(project, project.mesh, getState().glassLib);
  void idb.saveCutList(project.id, summary);

  const wrap = h('div', { class: 'scroll', style: 'width:100%' });
  wrap.append(
    h('div', { style: 'padding:18px 22px 0;display:flex;justify-content:space-between;align-items:center' },
      h('h2', { style: 'margin:0' }, `下料单 · ${project.name}`),
      h('button', { class: 'btn primary', onclick: () => exportCsv(project.name, summary) }, '导出 CSV'),
    ),
  );

  // 汇总卡片
  const summaryCards = h('div', { style: 'display:grid;grid-template-columns:repeat(4,1fr);gap:12px;padding:16px 22px' });
  const card = (label: string, value: string, sub = '') =>
    h('div', { class: 'card', style: 'margin:0' },
      h('div', { style: 'font-size:12px;color:var(--fg-dim)' }, label),
      h('div', { style: 'font-size:22px;color:var(--accent);margin:6px 0' }, value),
      sub ? h('div', { style: 'font-size:11px;color:var(--fg-dim)' }, sub) : null,
    );
  summaryCards.append(
    card('玻璃块总数', String(summary.rows.length), `含修补拎出 ${project.repairFaces.length} 块`),
    card('净面积', `${summary.totalAreaM2.toFixed(3)} m²`),
    card('备料面积（含损耗）', `${summary.totalWithWasteM2.toFixed(3)} m²`, `损耗率 ${(summary.wasteRate * 100).toFixed(0)}%`),
    card('材料预估', `¥${summary.totalCost.toLocaleString()}`, '按备料面积×单价'),
  );
  wrap.append(summaryCards);

  // 按玻璃汇总
  const groupTable = h('table', { class: 'cutlist' },
    h('thead', {}, h('tr', {},
      h('th', {}, '玻璃种类'), h('th', {}, '块数'), h('th', {}, '净面积 m²'),
      h('th', {}, '备料 m²'), h('th', {}, '单价'), h('th', {}, '小计'), h('th', {}, '库存'), h('th', {}, '状态'),
    )),
    h('tbody', {},
      ...summary.byGlass.map((g) =>
        h('tr', {},
          h('td', {}, h('span', { class: 'swatch', style: `background:${g.color}` }), g.glassName),
          h('td', {}, String(g.count)),
          h('td', {}, g.areaM2.toFixed(3)),
          h('td', {}, g.areaWithWasteM2.toFixed(3)),
          h('td', {}, `¥${getState().glassLib.find((x) => x.id === g.glassId)?.costPerM2 ?? 0}`),
          h('td', {}, `¥${g.cost.toLocaleString()}`),
          h('td', {}, g.glassId === '__unassigned__' ? '—' : `${g.stockM2.toFixed(1)}`),
          h('td', {},
            g.glassId === '__unassigned__'
              ? h('span', { class: 'pill err' }, '未指定玻璃')
              : g.enoughStock
                ? h('span', { class: 'pill ok' }, '库存充足')
                : h('span', { class: 'pill err' }, `缺 ${(g.areaWithWasteM2 - g.stockM2).toFixed(2)} m²`),
          ),
        ),
      ),
    ),
  );
  wrap.append(h('div', { style: 'padding:0 22px 12px' }, h('div', { class: 'card' }, h('h3', {}, '按玻璃种类汇总'), groupTable)));

  // 逐块明细
  const detailTable = h('table', { class: 'cutlist' },
    h('thead', {}, h('tr', {},
      h('th', {}, '编号'), h('th', {}, '玻璃'), h('th', {}, '面积 m²'),
      h('th', {}, '备料 m²'), h('th', {}, '周长 m'), h('th', {}, '可切'), h('th', {}, '修补'),
    )),
    h('tbody', {},
      ...summary.rows.map((r) => {
        const issue = project.mesh!.issues.find((i) => i.faceIndex === r.faceIndex && i.severity === 'error');
        const isRepair = project.repairFaces.includes(r.faceIndex);
        return h('tr', {},
          h('td', {}, panelLabel(r.faceIndex)),
          h('td', {}, h('span', { class: 'swatch', style: `background:${r.color}` }), r.glassName),
          h('td', {}, r.areaM2.toFixed(4)),
          h('td', {}, r.areaWithWasteM2.toFixed(4)),
          h('td', {}, r.perimeterM.toFixed(3)),
          h('td', {}, issue ? h('span', { class: 'pill err' }, '不可切') : h('span', { class: 'pill ok' }, '可切')),
          h('td', {}, isRepair ? h('span', { class: 'pill warn' }, '碎块补片') : '—'),
        );
      }),
    ),
  );
  wrap.append(h('div', { style: 'padding:0 22px 24px' }, h('div', { class: 'card' }, h('h3', {}, '逐块下料明细'), detailTable)));

  stage.replaceChildren(wrap);

  sidebar.replaceChildren(
    h('div', { class: 'card' },
      h('h3', {}, '计算口径'),
      h('div', { class: 'kv' }, h('span', {}, '损耗率'), h('b', {}, `${(DEFAULT_CUT_OPTIONS.wasteRate * 100).toFixed(0)}%（掰片/磨边/补片）`)),
      h('div', { class: 'kv' }, h('span', {}, '最小备料'), h('b', {}, '50×50 mm'),),
      h('div', { class: 'kv' }, h('span', {}, '面积守恒误差'), h('b', {
        style: (project.mesh.areaConservationError < 1e-7 ? 'color:var(--ok)' : 'color:var(--error)'),
      }, `${(project.mesh.areaConservationError * 1e6).toFixed(3)} ppm`)),
    ),
    h('div', { class: 'card' },
      h('h3', {}, '库存预警'),
      ...summary.byGlass.filter((g) => !g.enoughStock).map((g) =>
        h('div', { class: 'item error', style: 'margin-bottom:6px' },
          g.glassId === '__unassigned__'
            ? `存在未指定玻璃的块，请回到选玻璃页分配`
            : `${g.glassName} 缺料 ${(g.areaWithWasteM2 - g.stockM2).toFixed(2)} m²`),
      ),
      summary.byGlass.every((g) => g.enoughStock) ? h('p', { style: 'font-size:12px;color:var(--ok)' }, '所有玻璃库存满足备料需求') : null,
    ),
  );
}

function exportCsv(projectName: string, s: ReturnType<typeof buildCutList>): void {
  const rows: string[][] = [
    ['编号', '玻璃种类', '颜色', '净面积m2', '备料面积m2', '周长m', '状态'],
    ...s.rows.map((r) => [
      panelLabel(r.faceIndex),
      r.glassName,
      r.color,
      r.areaM2.toFixed(4),
      r.areaWithWasteM2.toFixed(4),
      r.perimeterM.toFixed(3),
      '可切',
    ]),
    [],
    ['== 按玻璃汇总 =='],
    ['玻璃种类', '块数', '净面积m2', '备料m2', '小计元', '库存m2', '是否充足'],
    ...s.byGlass.map((g) => [
      g.glassName, String(g.count), g.areaM2.toFixed(3), g.areaWithWasteM2.toFixed(3),
      g.cost.toFixed(0), g.stockM2.toFixed(1), g.enoughStock ? '是' : '否',
    ]),
    [],
    ['总净面积m2', s.totalAreaM2.toFixed(3)],
    ['总备料m2', s.totalWithWasteM2.toFixed(3)],
    ['损耗率', (s.wasteRate * 100).toFixed(0) + '%'],
    ['材料总价元', s.totalCost.toFixed(0)],
  ];
  const csv = '﻿' + rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n');
  download(`${projectName}-下料单.csv`, csv, 'text/csv;charset=utf-8');
  toast('下料单 CSV 已导出');
}
