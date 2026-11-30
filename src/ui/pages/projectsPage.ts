/** 项目页：项目列表、新建、删除 */
import { h, clear } from '../dom';
import { getState, setState, refreshProjects, toast } from '../../state/store';
import { Project, ProjectKind } from '../../model/types';
import { idb, uid } from '../../model/idb';
import { createProject } from '../../data/seedProjects';

const KIND_LABEL: Record<ProjectKind, string> = {
  'pointed-arch': '尖拱窗',
  rose: '圆形玫瑰窗',
  custom: '自定义',
};

export function renderProjectsPage(root: HTMLElement): void {
  const wrap = h('div', { class: 'scroll', style: 'width:100%' });
  const header = h('div', { style: 'display:flex;justify-content:space-between;align-items:center;padding:22px 22px 0' },
    h('h2', { style: 'margin:0' }, '修缮项目'),
    h('div', { class: 'row', style: 'flex:0 0 auto' },
      h('button', {
        class: 'btn primary',
        onclick: () => createAndOpen('pointed-arch'),
      }, '＋ 新建尖拱窗'),
      h('button', {
        class: 'btn',
        onclick: () => createAndOpen('rose'),
      }, '＋ 新建玫瑰窗'),
    ),
  );
  wrap.append(header);

  const list = h('div', { class: 'proj-list' });
  wrap.append(list);
  root.replaceChildren(wrap);

  function paint(): void {
    clear(list);
    const { projects } = getState();
    if (!projects.length) {
      list.append(h('div', { class: 'empty' }, '还没有项目，点右上角新建一扇花窗'));
      return;
    }
    for (const p of projects) list.append(projCard(p));
  }

  function projCard(p: Project): HTMLElement {
    const faceCount = p.mesh?.faces.length ?? 0;
    const issueCount = p.mesh?.issues.filter((i) => i.severity === 'error').length ?? 0;
    return h('div', {
      class: 'proj-card',
      onclick: () => openProject(p.id),
    },
      h('h2', {}, p.name),
      h('div', { class: 'meta' },
        h('div', {}, `窗型：${KIND_LABEL[p.kind]}`),
        h('div', {}, `窗洞面积：${(p.mesh?.boundaryArea ? p.mesh.boundaryArea / 1e6 : 0).toFixed(2)} m²`),
        h('div', {}, faceCount ? `玻璃块：${faceCount} 块` : '尚未切分网格'),
        h('div', { style: 'margin-top:8px;display:flex;gap:8px;align-items:center' },
          faceCount === 0
            ? h('span', { class: 'pill warn' }, '待切分')
            : issueCount > 0
              ? h('span', { class: 'pill err' }, `${issueCount} 处不可切`)
              : h('span', { class: 'pill ok' }, '可切割'),
          h('button', {
            class: 'btn danger',
            style: 'margin-left:auto;padding:3px 10px',
            onclick: async (e: Event) => {
              e.stopPropagation();
              if (!confirm(`删除项目「${p.name}」？该操作不可恢复。`)) return;
              await idb.deleteProject(p.id);
              if (p.reference) await idb.deleteImage(p.reference.id);
              await refreshProjects();
              toast('项目已删除');
            },
          }, '删除'),
        ),
      ),
    );
  }

  async function createAndOpen(kind: ProjectKind): Promise<void> {
    const name = kind === 'pointed-arch' ? `尖拱花窗 ${new Date().toLocaleDateString('zh-CN')}` : `玫瑰窗 ${new Date().toLocaleDateString('zh-CN')}`;
    const p = createProject(name, kind, getState().glassLib);
    p.id = uid('proj');
    await idb.putProject(p);
    await refreshProjects();
    openProject(p.id);
  }

  function openProject(id: string): void {
    setState({ currentProjectId: id, activePage: 'trace' });
  }

  paint();
}
