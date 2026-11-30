/** 铅条设计页：Worker 切分网格、可切割性报告、铅条宽度、焊点拖拽 */
import { h } from '../dom';
import { currentProject, setState, toast, updateProject } from '../../state/store';
import { ProjectCanvas } from '../ProjectCanvas';
import { toScreen } from '../viewport';
import { Vec2 } from '../../core/geometry/vec';
import { MeshWorkerClient } from '../../workers/meshWorkerClient';
import { DEFAULT_CUT_RULES } from '../../core/geometry/validation';
import { moveJoint } from '../../core/geometry/lead';

class LeadCanvas extends ProjectCanvas {
  highlightIssue: number | null = null;
  showLabels = true;
  private dragging: number | null = null;

  draw(): void {
    const ctx = this.ctx;
    const rect = this.canvas.getBoundingClientRect();
    ctx.clearRect(0, 0, rect.width, rect.height);
    if (!this.project.mesh) {
      this.drawBoundary();
      this.drawStrokes();
      ctx.fillStyle = 'var(--fg-dim)';
      ctx.font = '14px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('点击右侧「运行铅条切分」生成玻璃块', rect.width / 2, rect.height / 2);
      return;
    }
    // 玻璃块淡色底
    this.fillFaces(() => 'rgba(127,176,217,0.10)');
    this.drawLead();
    if (this.showLabels) this.drawFaceLabels();
    this.drawIssueMarkers();
    this.drawBoundary('#c9a35c', 2.5);

    if (this.highlightIssue != null) {
      const issue = this.project.mesh!.issues[this.highlightIssue];
      if (issue) {
        const s = toScreen(this.vp, issue.at);
        ctx.beginPath();
        ctx.arc(s.x, s.y, 16, 0, Math.PI * 2);
        ctx.strokeStyle = '#e06a6a';
        ctx.lineWidth = 2;
        ctx.stroke();
      }
    }
  }

  startDrag(ev: MouseEvent): void {
    const p = this.eventPos(ev);
    const hit = this.hitJoint(p);
    if (hit) {
      this.dragging = hit.vertexIndex;
      this.canvas.style.cursor = 'grabbing';
    }
  }

  moveDrag(ev: MouseEvent): void {
    if (this.dragging == null) {
      const hit = this.hitJoint(this.eventPos(ev));
      this.canvas.style.cursor = hit ? 'grab' : 'default';
      return;
    }
    const mesh = this.project.mesh!;
    const joint = mesh.lead.joints.find((j) => j.vertexIndex === this.dragging);
    if (!joint) return;
    // 从铅条边重建该顶点的邻接关系（moveJoint 需要真实邻接来限制拖拽范围）
    const adj: number[][] = mesh.vertices.map(() => []);
    for (const e of mesh.lead.edges) {
      adj[e.u].push(e.v);
      adj[e.v].push(e.u);
    }
    const target = this.eventPos(ev);
    const moved = moveJoint(joint, { vertices: mesh.vertices, adj, edges: [] }, target);
    this.project.jointOffsets[this.dragging] = moved.offset;
    this.draw();
  }

  endDrag(): void {
    if (this.dragging != null) {
      this.dragging = null;
      void updateProject(() => {});
    }
  }
}

let workerClient: MeshWorkerClient | null = null;

export function renderLeadPage(stage: HTMLElement, sidebar: HTMLElement): void {
  const project = currentProject()!;
  if (!project) return;
  const cv = new LeadCanvas(project);
  cv.attach(stage);
  cv.canvas.addEventListener('mousedown', (e) => cv.startDrag(e));
  cv.canvas.addEventListener('mousemove', (e) => cv.moveDrag(e));
  cv.canvas.addEventListener('mouseup', () => cv.endDrag());

  const statusBox = h('div', {});
  const issueBox = h('div', { class: 'issue-list' });

  function paintReport(): void {
    const mesh = project.mesh;
    statusBox.replaceChildren();
    issueBox.replaceChildren();
    if (!mesh) {
      statusBox.append(h('p', { class: 'kv' }, h('span', {}, '尚未切分')));
      return;
    }
    const errors = mesh.issues.filter((i) => i.severity === 'error');
    const warns = mesh.issues.filter((i) => i.severity === 'warning');
    statusBox.append(
      h('div', { class: 'kv' }, h('span', {}, '顶点 / 铅条 / 玻璃块'), h('b', {}, `${mesh.vertices.length} / ${mesh.lead.edges.length} / ${mesh.faces.length}`)),
      h('div', { class: 'kv' }, h('span', {}, '窗洞面积'), h('b', {}, `${(mesh.boundaryArea / 1e6).toFixed(3)} m²`)),
      h('div', { class: 'kv' }, h('span', {}, '块面积之和'), h('b', {}, `${(mesh.totalFaceArea / 1e6).toFixed(3)} m²`)),
      h('div', { class: 'kv' }, h('span', {}, '面积守恒误差'), h('b', { style: mesh.areaConservationError < 1e-7 ? 'color:var(--ok)' : 'color:var(--error)' }, (mesh.areaConservationError * 1e6).toFixed(3) + ' ppm')),
      h('div', { class: 'kv' }, h('span', {}, '铅条总长'), h('b', {}, `${(mesh.lead.totalLength / 1000).toFixed(2)} m`)),
      h('div', { style: 'margin-top:8px' },
        errors.length === 0
          ? h('span', { class: 'pill ok' }, '全部玻璃块可切割')
          : h('span', { class: 'pill err' }, `${errors.length} 处错误 / ${warns.length} 处警告`),
      ),
    );
    mesh.issues.forEach((issue, idx) => {
      issueBox.append(h('div', {
        class: `item ${issue.severity} clickable`,
        onclick: () => {
          cv.highlightIssue = idx;
          cv.draw();
        },
      },
        h('b', {}, `G${issue.faceIndex + 1} · ${issue.kind}`),
        h('div', { style: 'margin-top:2px' }, issue.message),
      ));
    });
  }
  paintReport();

  const widthInput = h('input', { type: 'range', min: '3', max: '12', step: '0.5', value: String(project.leadCameWidth) }) as HTMLInputElement;
  const widthLabel = h('span', {}, `铅条面宽 ${project.leadCameWidth} mm`);
  widthInput.addEventListener('input', () => {
    project.leadCameWidth = Number(widthInput.value);
    widthLabel.textContent = `铅条面宽 ${project.leadCameWidth} mm`;
  });
  widthInput.addEventListener('change', () => void updateProject(() => {}));

  const runBtn = h('button', { class: 'btn primary', style: 'width:100%' }, '⚙ 运行铅条切分（Worker）');
  runBtn.addEventListener('click', async () => {
    runBtn.setAttribute('disabled', 'true');
    runBtn.textContent = '切分中…';
    if (!workerClient) workerClient = new MeshWorkerClient();
    const res = await workerClient.run({
      boundary: project.boundary,
      edges: project.strokes,
      cameWidth: project.leadCameWidth,
      rules: {
        minInteriorAngleDeg: DEFAULT_CUT_RULES.minInteriorAngleDeg,
        maxReflexAngleDeg: DEFAULT_CUT_RULES.maxReflexAngleDeg,
        minEdgeLength: DEFAULT_CUT_RULES.minEdgeLength,
        minFaceArea: DEFAULT_CUT_RULES.minFaceArea,
        minWidth: DEFAULT_CUT_RULES.minWidth,
      },
    });
    runBtn.removeAttribute('disabled');
    runBtn.textContent = '⚙ 重新运行铅条切分';
    if (!res.ok || !res.data) {
      toast('切分失败：' + res.error);
      return;
    }
    // 重建网格后顶点/面索引可能变化：面数一致时保留玻璃分配，焊点偏移重置
    const oldAssign = { ...project.assignments };
    await updateProject((p) => {
      p.mesh = res.data!;
      p.assignments = Object.keys(oldAssign).length === res.data!.faces.length ? oldAssign : {};
      p.repairFaces = [];
      p.jointOffsets = {};
    });
    cv.project = currentProject()!;
    cv.resize();
    paintReport();
    toast(`切分完成：${res.stats?.faceCount} 块，耗时 ${res.stats?.buildMs.toFixed(1)}ms`);
  });

  sidebar.replaceChildren(
    h('div', { class: 'card' },
      h('h3', {}, '铅条切分'),
      h('p', { style: 'font-size:12px;color:var(--fg-dim);line-height:1.7;margin:0 0 10px' },
        '所有线段在交点处显式切开，半边遍历提取最小面，保证无自交、无缝隙；尖角 <25°、内凹 >240°、窄条 <6mm 会报不可切。'),
      h('div', { class: 'field' }, widthLabel, widthInput),
      runBtn,
      h('div', { class: 'row', style: 'margin-top:8px' },
        h('button', {
          class: 'btn',
          onclick: () => { cv.showLabels = !cv.showLabels; cv.draw(); },
        }, '编号显隐'),
        h('button', {
          class: 'btn',
          onclick: async () => {
            await updateProject((p) => { p.jointOffsets = {}; });
            cv.draw();
            toast('焊点已复位');
          },
        }, '焊点复位'),
      ),
    ),
    h('div', { class: 'card' }, h('h3', {}, '切分结果'), statusBox),
    h('div', { class: 'card' }, h('h3', {}, `不可切问题（${project.mesh?.issues.length ?? 0}）`), issueBox),
    h('div', { class: 'card' },
      h('h3', {}, '焊点编辑'),
      h('p', { style: 'font-size:12px;color:var(--fg-dim);line-height:1.7;margin:0' },
        '直接拖动画布上的焊斑调整观感。切割顶点保持锁定，拖拽被限制在相邻铅条 1/3 内，不影响可切割性。'),
      h('button', {
        class: 'btn primary', style: 'width:100%;margin-top:10px',
        onclick: () => setState({ activePage: 'glass' }),
      }, '前往选玻璃 →'),
    ),
  );
}
