/** 2D 画布基类：视口适配、窗洞与网格绘制、鼠标坐标换算 */
import { Project } from '../model/types';
import { Vec2, dist } from '../core/geometry/vec';
import { boundsOf, fitViewport, toDesign, toScreen, Viewport } from './viewport';
import { panelLabel } from '../core/cutlist/cutlist';

export abstract class ProjectCanvas {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  vp: Viewport = { ox: 0, oy: 0, scale: 1 };
  protected ro = new ResizeObserver(() => this.resize());

  constructor(public project: Project) {
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'canvas-host';
    this.ctx = this.canvas.getContext('2d')!;
    this.ro.observe(this.canvas);
  }

  attach(host: HTMLElement): void {
    host.replaceChildren(this.canvas);
    this.resize();
  }

  detach(): void {
    this.ro.disconnect();
    this.canvas.remove();
  }

  resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.max(50, Math.floor(rect.width * dpr));
    this.canvas.height = Math.max(50, Math.floor(rect.height * dpr));
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.vp = fitViewport(rect.width, rect.height, boundsOf(this.project.boundary), 48);
    this.draw();
  }

  eventPos(ev: MouseEvent): Vec2 {
    const r = this.canvas.getBoundingClientRect();
    return toDesign(this.vp, { x: ev.clientX - r.left, y: ev.clientY - r.top });
  }

  protected drawBoundary(color = '#c9a35c', width = 2): void {
    const ctx = this.ctx;
    ctx.beginPath();
    this.project.boundary.forEach((p, i) => {
      const s = toScreen(this.vp, p);
      if (i === 0) ctx.moveTo(s.x, s.y);
      else ctx.lineTo(s.x, s.y);
    });
    ctx.closePath();
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke();
  }

  protected drawStrokes(): void {
    const ctx = this.ctx;
    ctx.strokeStyle = 'rgba(127,176,217,0.9)';
    ctx.lineWidth = 1.5;
    for (const s of this.project.strokes) {
      const a = toScreen(this.vp, s.a);
      const b = toScreen(this.vp, s.b);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
  }

  protected fillFaces(fillFor: (faceIndex: number) => string | null, stroke = '#101216'): void {
    const mesh = this.project.mesh;
    if (!mesh) return;
    const ctx = this.ctx;
    mesh.faces.forEach((face, fi) => {
      const fill = fillFor(fi);
      if (!fill) return;
      ctx.beginPath();
      face.forEach((vi, i) => {
        const s = toScreen(this.vp, mesh.vertices[vi]);
        if (i === 0) ctx.moveTo(s.x, s.y);
        else ctx.lineTo(s.x, s.y);
      });
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1;
      ctx.stroke();
    });
  }

  protected drawLead(): void {
    const mesh = this.project.mesh;
    if (!mesh) return;
    const ctx = this.ctx;
    // 铅条两翼
    ctx.strokeStyle = '#2a2d33';
    ctx.lineCap = 'round';
    for (const e of mesh.lead.edges) {
      const a = toScreen(this.vp, e.centerA);
      const b = toScreen(this.vp, e.centerB);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.lineWidth = Math.max(2, e.width * this.vp.scale);
      ctx.stroke();
    }
    // 焊点（含拖拽偏移）
    for (const j of mesh.lead.joints) {
      const off = this.project.jointOffsets[j.vertexIndex];
      const pos = off ? { x: j.base.x + off.x, y: j.base.y + off.y } : j.pos;
      const s = toScreen(this.vp, pos);
      ctx.beginPath();
      ctx.arc(s.x, s.y, Math.max(2.5, j.radius * this.vp.scale), 0, Math.PI * 2);
      ctx.fillStyle = j.kind === 'junction' ? '#3c414b' : '#32363d';
      ctx.fill();
      ctx.strokeStyle = '#4d5560';
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  }

  protected drawFaceLabels(color = 'rgba(255,255,255,0.85)'): void {
    const mesh = this.project.mesh;
    if (!mesh) return;
    const ctx = this.ctx;
    ctx.fillStyle = color;
    ctx.font = `${Math.max(9, 11 * this.vp.scale + 4)}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    mesh.faces.forEach((face, fi) => {
      let cx = 0;
      let cy = 0;
      for (const vi of face) {
        cx += mesh.vertices[vi].x;
        cy += mesh.vertices[vi].y;
      }
      cx /= face.length;
      cy /= face.length;
      const s = toScreen(this.vp, { x: cx, y: cy });
      ctx.strokeStyle = 'rgba(0,0,0,0.7)';
      ctx.lineWidth = 3;
      ctx.strokeText(panelLabel(fi), s.x, s.y);
      ctx.fillText(panelLabel(fi), s.x, s.y);
    });
  }

  protected drawIssueMarkers(): void {
    const mesh = this.project.mesh;
    if (!mesh) return;
    const ctx = this.ctx;
    for (const issue of mesh.issues) {
      const s = toScreen(this.vp, issue.at);
      ctx.beginPath();
      ctx.arc(s.x, s.y, 7, 0, Math.PI * 2);
      ctx.fillStyle = issue.severity === 'error' ? 'rgba(224,106,106,0.9)' : 'rgba(217,161,43,0.9)';
      ctx.fill();
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  }

  hitJoint(p: Vec2, tolMm = 14): { jointId: string; vertexIndex: number } | null {
    const mesh = this.project.mesh;
    if (!mesh) return null;
    for (const j of mesh.lead.joints) {
      const off = this.project.jointOffsets[j.vertexIndex];
      const pos = off ? { x: j.base.x + off.x, y: j.base.y + off.y } : j.pos;
      if (dist(p, pos) <= tolMm) return { jointId: j.id, vertexIndex: j.vertexIndex };
    }
    return null;
  }

  abstract draw(): void;
}
