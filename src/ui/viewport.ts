/** 设计坐标(mm) ↔ 屏幕坐标(px) 的视口变换 */
import { Vec2 } from '../core/geometry/vec';

export interface Viewport {
  /** 设计坐标原点在画布上的像素位置 */
  ox: number;
  oy: number;
  /** 缩放：像素/mm */
  scale: number;
}

export function fitViewport(
  canvasW: number,
  canvasH: number,
  bounds: { minX: number; minY: number; maxX: number; maxY: number },
  padding = 40,
): Viewport {
  const w = bounds.maxX - bounds.minX;
  const h = bounds.maxY - bounds.minY;
  const scale = Math.min((canvasW - padding * 2) / w, (canvasH - padding * 2) / h);
  const ox = (canvasW - w * scale) / 2 - bounds.minX * scale;
  const oy = (canvasH - h * scale) / 2 - bounds.minY * scale;
  return { ox, oy, scale };
}

export function toScreen(vp: Viewport, p: Vec2): Vec2 {
  return { x: vp.ox + p.x * vp.scale, y: vp.oy + p.y * vp.scale };
}

export function toDesign(vp: Viewport, p: Vec2): Vec2 {
  return { x: (p.x - vp.ox) / vp.scale, y: (p.y - vp.oy) / vp.scale };
}

export function boundsOf(points: Vec2[]): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  return { minX, minY, maxX, maxY };
}

export function pathFromDesign(ctx: CanvasRenderingContext2D, vp: Viewport, poly: Vec2[]): void {
  ctx.beginPath();
  poly.forEach((p, i) => {
    const s = toScreen(vp, p);
    if (i === 0) ctx.moveTo(s.x, s.y);
    else ctx.lineTo(s.x, s.y);
  });
  ctx.closePath();
}

/** 屏幕点是否落在设计多边形内 */
export function hitPolygon(screenP: Vec2, vp: Viewport, poly: Vec2[]): boolean {
  const dp = toDesign(vp, screenP);
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > dp.y !== b.y > dp.y) {
      const x = ((b.x - a.x) * (dp.y - a.y)) / (b.y - a.y) + a.x;
      if (dp.x < x) inside = !inside;
    }
  }
  return inside;
}
