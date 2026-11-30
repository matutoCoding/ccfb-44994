import './ui/styles.css';
import { h, mount } from './ui/dom';
import { getState, refreshGlass, refreshProjects, setState, subscribe, toast } from './state/store';
import { seedIfEmpty } from './data/seedProjects';
import { renderProjectsPage } from './ui/pages/projectsPage';
import { renderTracePage } from './ui/pages/tracePage';
import { renderLeadPage } from './ui/pages/leadPage';
import { renderGlassPage } from './ui/pages/glassPage';
import { renderPreviewPage } from './ui/pages/previewPage';
import { renderCutlistPage } from './ui/pages/cutlistPage';
import type { PageId } from './state/store';

const PAGE_LABELS: Array<[PageId, string]> = [
  ['projects', '项目'],
  ['trace', '照片描图'],
  ['lead', '铅条设计'],
  ['glass', '选玻璃'],
  ['preview', '透光预览'],
  ['cutlist', '下料单'],
];

const app = document.getElementById('app')!;
const topbar = h('header', { class: 'topbar' });
const main = h('main', {});
const sidebar = h('aside', { class: 'sidebar' });
const stage = h('section', { class: 'stage' });
main.append(sidebar, stage);
app.append(topbar, main);

let toastEl: HTMLElement | null = null;

function renderChrome(): void {
  const s = getState();
  const proj = s.projects.find((p) => p.id === s.currentProjectId);
  const nav = h('nav', { class: 'pages' },
    ...PAGE_LABELS.map(([id, label]) =>
      h('button', {
        class: s.activePage === id ? 'active' : '',
        disabled: id !== 'projects' && !proj ? true : false,
        onclick: () => setState({ activePage: id }),
      }, label),
    ),
  );
  topbar.replaceChildren(
    h('div', { class: 'brand' }, '彩窗工坊'),
    h('div', { class: 'proj-name' }, proj ? `${proj.name} · ${proj.kind === 'rose' ? '玫瑰窗' : '尖拱窗'}` : '彩色玻璃花窗设计与透光预览'),
    nav,
  );

  if (s.toast) {
    if (!toastEl) {
      toastEl = h('div', { class: 'toast' });
      app.append(toastEl);
    }
    toastEl.textContent = s.toast;
  } else if (toastEl) {
    toastEl.remove();
    toastEl = null;
  }
}

function renderPage(): void {
  const s = getState();
  if (s.activePage === 'projects' || !s.currentProjectId) {
    sidebar.replaceChildren();
    renderProjectsPage(stage);
    return;
  }
  switch (s.activePage) {
    case 'trace':
      renderTracePage(stage, sidebar);
      break;
    case 'lead':
      renderLeadPage(stage, sidebar);
      break;
    case 'glass':
      renderGlassPage(stage, sidebar);
      break;
    case 'preview':
      renderPreviewPage(stage, sidebar);
      break;
    case 'cutlist':
      renderCutlistPage(stage, sidebar);
      break;
  }
}

let lastPage: PageId | null = null;
let lastProjectId: string | null = null;
subscribe((s) => {
  renderChrome();
  if (s.activePage !== lastPage || s.currentProjectId !== lastProjectId) {
    lastPage = s.activePage;
    lastProjectId = s.currentProjectId;
    renderPage();
  }
});

async function boot(): Promise<void> {
  try {
    await seedIfEmpty();
    await Promise.all([refreshProjects(), refreshGlass()]);
    renderChrome();
    renderPage();
  } catch (e) {
    mount(app, h('div', { class: 'empty', style: 'padding:60px' }, '初始化失败：' + (e as Error).message));
  }
}

void boot();
export { toast };
