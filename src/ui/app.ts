/** App shell: top bar, routing, project lifecycle, recompute orchestration. */

import { h, toast, button, download, clear } from './dom';
import { store } from '../store/store';
import { CutClient } from './cutClient';
import {
  applyPipeline,
  persist,
  projectOrNull,
  autoAssign,
} from './editorState';
import {
  deleteProject,
  duplicateProject,
  exportProjectJson,
  importProjectJson,
  listGlasses,
  listProjects,
  saveGlasses,
  saveProject,
} from '../db/db';
import { makeDemoProject, newId } from '../data/seedProjects';
import { SEED_GLASSES } from '../data/seedGlasses';
import type { Project } from '../core/model';

export interface Page {
  mount(host: HTMLElement): void;
  unmount?(): void;
  /** Called when the store says cells changed and the page needs a redraw. */
  refresh?(): void;
}

export type PageId = 'projects' | 'trace' | 'lead' | 'glass' | 'preview' | 'order' | 'repair';

const NAV: Array<{ id: PageId; label: string; requiresProject: boolean }> = [
  { id: 'projects', label: '项目', requiresProject: false },
  { id: 'trace', label: '照片描图', requiresProject: true },
  { id: 'lead', label: '铅条设计', requiresProject: true },
  { id: 'glass', label: '选玻璃', requiresProject: true },
  { id: 'preview', label: '透光预览', requiresProject: true },
  { id: 'order', label: '下料单', requiresProject: true },
  { id: 'repair', label: '修补', requiresProject: true },
];

export class App {
  private root: HTMLElement;
  private pageHost!: HTMLElement;
  private navEl!: HTMLElement;
  private currentPage: Page | null = null;
  private currentPageId: PageId = 'projects';
  private cut: CutClient;
  private saveIndicator!: HTMLElement;
  private pages: Record<PageId, () => Promise<Page>>;

  constructor(root: HTMLElement) {
    this.root = root;
    this.cut = new CutClient();
    this.pages = {
      projects: async () => {
        const { ProjectsPage } = await import('./pages/projectsPage');
        return new ProjectsPage(this);
      },
      trace: async () => {
        const { TracePage } = await import('./pages/tracePage');
        return new TracePage(this);
      },
      lead: async () => {
        const { LeadPage } = await import('./pages/leadPage');
        return new LeadPage(this);
      },
      glass: async () => {
        const { GlassPage } = await import('./pages/glassPage');
        return new GlassPage(this);
      },
      preview: async () => {
        const { PreviewPage } = await import('./pages/previewPage');
        return new PreviewPage(this);
      },
      order: async () => {
        const { OrderPage } = await import('./pages/orderPage');
        return new OrderPage(this);
      },
      repair: async () => {
        const { RepairPage } = await import('./pages/repairPage');
        return new RepairPage(this);
      },
    };
    store.on('busy', () => this.updateSaveIndicator());
    store.on('project', () => this.updateNav());
  }

  get cutClient(): CutClient {
    return this.cut;
  }

  async start(): Promise<void> {
    this.buildShell();
    // seed glass library on first run
    const glasses = await listGlasses();
    if (glasses.length === 0) {
      await saveGlasses(SEED_GLASSES);
      store.glasses = SEED_GLASSES;
    } else {
      store.glasses = glasses;
    }
    await this.go('projects');
  }

  private buildShell(): void {
    clear(this.root);
    const brand = h(
      'div',
      { class: 'brand' },
      h('div', { class: 'brand-mark' }),
      h('span', {}, '彩窗工坊 ', h('small', { text: 'STAINED GLASS STUDIO' })),
    );
    this.navEl = h('nav', { class: 'nav' });
    this.saveIndicator = h('span', { class: 'save-state', text: '' });
    const actions = h(
      'div',
      { class: 'topbar-actions' },
      this.saveIndicator,
      button('导出项目', { kind: 'subtle', icon: '⤓' }, () => this.exportProject()),
      button('导入项目', { kind: 'subtle', icon: '⤒' }, () => this.importProject()),
    );
    const top = h('header', { class: 'topbar' }, brand, this.navEl, h('div', { class: 'topbar-spacer' }), actions);
    this.pageHost = h('main', { class: 'page-host', style: { height: '100%', minHeight: '0', overflow: 'hidden' } });
    this.root.append(h('div', { class: 'app' }, top, this.pageHost));
    this.updateNav();
  }

  private updateNav(): void {
    clear(this.navEl);
    const hasProject = !!store.project;
    for (const n of NAV) {
      if (!hasProject && n.id !== 'projects') {
        const b = h('button', { class: 'disabled', text: n.label, title: '请先打开一个项目' });
        b.disabled = true;
        b.style.opacity = '0.4';
        this.navEl.append(b);
        continue;
      }
      const b = h('button', {
        class: this.currentPageId === n.id ? 'active' : '',
        text: n.label,
        on: { click: () => void this.go(n.id) },
      });
      this.navEl.append(b);
    }
  }

  private updateSaveIndicator(): void {
    this.saveIndicator.textContent = store.busy > 0 ? '计算中…' : '';
    this.saveIndicator.classList.toggle('busy', store.busy > 0);
  }

  async go(id: PageId): Promise<void> {
    const def = NAV.find((n) => n.id === id);
    if (!def) return;
    if (def.requiresProject && !store.project) {
      toast('请先打开或新建一个项目', 'warn');
      id = 'projects';
    }
    this.currentPage?.unmount?.();
    this.currentPage = null;
    this.currentPageId = id;
    this.updateNav();
    clear(this.pageHost);
    const host = h('div', { style: { height: '100%', minHeight: '0' } });
    this.pageHost.append(host);
    const page = await this.pages[id]();
    this.currentPage = page;
    page.mount(host);
  }

  async openProject(p: Project): Promise<void> {
    store.setProject(p);
    this.currentPageId = 'lead';
    await this.recompute(true);
    // Give a fresh demo a working palette and a plausible hail-strike zone so
    // every page has something real to show on first open.
    if (Object.keys(p.assignment).length === 0) {
      this.autoPalette();
      if (p.kind === 'lancet') {
        for (const c of p.cells) {
          if (c.centroid.y < p.heightMm * 0.17) c.broken = true;
        }
        await persist();
      }
    }
    await this.go('lead');
  }

  async createDemo(kind: 'lancet' | 'rose'): Promise<void> {
    const p = makeDemoProject(kind);
    await saveProject(p);
    await this.openProject(p);
  }

  async createBlank(): Promise<void> {
    const p = makeDemoProject('lancet');
    p.id = newId('proj');
    p.name = '未命名花窗';
    p.strokes = [];
    p.photos = [];
    p.cells = [];
    p.assignment = {};
    p.solders = [];
    await saveProject(p);
    await this.openProject(p);
  }

  async listProjects(): Promise<Project[]> {
    return listProjects();
  }

  async removeProject(id: string): Promise<void> {
    await deleteProject(id);
  }

  async duplicate(id: string): Promise<void> {
    await duplicateProject(id);
  }

  /** Recompute cells from strokes, applying glass assignments back. */
  async recompute(quiet = false): Promise<void> {
    const p = projectOrNull();
    if (!p) return;
    store.busyStart();
    try {
      const res = await this.cut.cut({
        outline: p.outline,
        strokes: p.strokes,
        lead: p.lead,
        solders: p.solders,
      });
      applyPipeline(p, res);
      store.lastVerifyOk = res.verify.ok;
      await persist();
      store.emit('cells', 'project');
      if (!quiet) {
        if (res.verify.ok) toast(`切分完成：${res.cells.length} 块玻璃，校验通过`, 'ok');
        else toast(res.verify.messages[0] ?? '切分有问题', 'bad');
      }
      if (res.warnings.length && !quiet) toast(res.warnings[0], 'warn');
    } catch (err) {
      toast('切分失败：' + (err instanceof Error ? err.message : String(err)), 'bad');
    } finally {
      store.busyEnd();
    }
  }

  private async exportProject(): Promise<void> {
    const p = store.project;
    if (!p) return;
    await persist();
    download(`${p.name}.json`, exportProjectJson(p), 'application/json');
    toast('项目已导出', 'ok');
  }

  private importProject(): void {
    const input = h('input', { attrs: { type: 'file', accept: '.json,application/json' } });
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        const p = await importProjectJson(text);
        toast('项目已导入', 'ok');
        await this.openProject(p);
      } catch (err) {
        toast('导入失败：' + (err instanceof Error ? err.message : String(err)), 'bad');
      }
    };
    input.click();
  }

  /** Assign a default palette so a fresh project opens looking like a window. */
  autoPalette(): void {
    autoAssign(store.glasses.map((g) => g.id));
  }
}
