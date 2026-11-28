/** Project gallery: open, duplicate, delete, and start the two demos. */
import { h, button, clear, toast, fmt } from '../dom';
import { store } from '../../store/store';
import type { Page, App } from '../app';
import type { Project } from '../../core/model';
import { drawWindow2D } from '../../render/windowRenderer';
import { glassForCell } from '../editorState';
import { saveProject, getProject } from '../../db/db';

export class ProjectsPage implements Page {
  private app: App;
  constructor(app: App) {
    this.app = app;
  }

  async mount(host: HTMLElement): Promise<void> {
    const wrap = h('div', { class: 'projects' });
    wrap.append(
      h('h1', { text: '花窗项目' }),
      h('p', {
        class: 'lede',
        text: '教堂花窗的补做工程。每个项目包含老照片描图、铅条切分、玻璃选配与透光校核；下料单与修补清单从同一份数据生成。',
      }),
    );
    const grid = h('div', { class: 'proj-grid' });
    wrap.append(grid);
    host.append(wrap);
    await this.renderCards(grid);
  }

  private async renderCards(grid: HTMLElement): Promise<void> {
    clear(grid);
    const projects = await this.app.listProjects();

    const newCard = h('div', { class: 'proj-card new' }, h('div', { style: { fontSize: '26px' }, text: '+' }), h('div', { text: '新建花窗' }));
    newCard.addEventListener('click', () => this.showNewDialog());
    grid.append(newCard);

    for (const p of projects) {
      const card = h('div', { class: 'proj-card' });
      const thumb = h('div', { class: 'proj-thumb' });
      const canvas = h('canvas', { style: { width: '100%', height: '100%' } });
      thumb.append(canvas);
      const meta = h(
        'div',
        { class: 'proj-meta' },
        h('h3', { text: p.name }),
        h(
          'div',
          { class: 'muted', text: `${p.kind === 'rose' ? '玫瑰窗' : p.kind === 'lancet' ? '尖拱窗' : '矩形窗'} · ${p.cells.length} 块玻璃 · ${fmt((p.widthMm / 1000) * (p.heightMm / 1000))} m² 框内` },
        ),
        h('div', { class: 'muted', text: new Date(p.updatedAt).toLocaleString('zh-CN') }),
      );
      const actions = h(
        'div',
        { class: 'row', style: { marginTop: '8px' } },
        button('打开', { kind: 'primary' }, () => void this.app.openProject(p)),
        button('复制', { kind: 'ghost' }, async () => {
          await this.app.duplicate(p.id);
          await this.renderCards(grid);
        }),
        button('删除', { kind: 'ghost' }, async () => {
          if (!confirm(`删除「${p.name}」？此操作不可撤销。`)) return;
          await this.app.removeProject(p.id);
          toast('已删除', 'ok');
          await this.renderCards(grid);
        }),
      );
      meta.append(actions);
      card.append(thumb, meta);
      card.addEventListener('dblclick', () => void this.app.openProject(p));
      grid.append(card);
      requestAnimationFrame(() => this.paintThumb(canvas, p));
    }
  }

  private paintThumb(canvas: HTMLCanvasElement, p: Project): void {
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 4) return;
    canvas.width = Math.round(rect.width * 2);
    canvas.height = Math.round(rect.height * 2);
    const proj: Project = { ...p, glasses: store.glasses.length ? store.glasses : p.glasses };
    drawWindow2D(canvas, proj, (cell) => glassForCell(proj, cell), { showLead: true });
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = 'rgba(0,0,0,0)';
    }
  }

  private showNewDialog(): void {
    const dlg = h('dialog', { class: 'modal' });
    const body = h(
      'div',
      { class: 'modal-body' },
      h('p', { class: 'muted', text: '选择一种标准窗型开始，或从空白尖拱窗起步。示例包含从老照片重建的铅条设计。' }),
      h(
        'div',
        { class: 'stack' },
        this.choice('尖拱窗（示例：圣米迦勒教堂北窗）', '900 × 2400 mm，带三竖框、菱形碎石与圆形徽章。', () => this.app.createDemo('lancet')),
        this.choice('玫瑰窗（示例：圣米迦勒教堂西窗）', 'Ø2800 mm，同心环、24 辐条与 8 枚圆章。', () => this.app.createDemo('rose')),
        this.choice('空白尖拱窗', '只保留窗框，铅条从零开始画。', () => this.app.createBlank()),
      ),
    );
    dlg.append(
      h('div', { class: 'modal-head' }, h('h2', { text: '新建花窗' })),
      body,
      h('div', { class: 'modal-foot' }, button('取消', { kind: 'ghost' }, () => dlg.close())),
    );
    dlg.addEventListener('click', (e) => {
      if (e.target === dlg) dlg.close();
    });
    document.body.append(dlg);
    dlg.showModal();
    dlg.addEventListener('close', () => dlg.remove());
  }

  private choice(title: string, desc: string, run: () => Promise<void>): HTMLElement {
    const el = h(
      'button',
      { class: 'btn', style: { width: '100%', textAlign: 'left', padding: '12px 14px', alignItems: 'flex-start', flexDirection: 'column' } },
      h('b', { text: title }),
      h('span', { class: 'muted', text: desc }),
    );
    el.addEventListener('click', async () => {
      el.closest('dialog')?.remove();
      await run();
    });
    return el;
  }
}

export { getProject, saveProject };
