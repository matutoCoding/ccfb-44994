/**
 * 点坐标捕捉与去重。
 * 所有顶点进入 PSLG 前先经过 SnapGrid：容差内的点合并为同一坐标，
 * 这是保证「无缝隙」的关键 —— 两条线视觉上相交，坐标也必须真正相同。
 */
import { Vec2, dist } from './vec';

export class PointSnapper {
  private points: Vec2[] = [];
  private grid = new Map<string, number[]>();
  private cell: number;

  constructor(public readonly tolerance = 0.25) {
    this.cell = Math.max(tolerance * 4, 1);
  }

  private key(p: Vec2): string {
    return `${Math.floor(p.x / this.cell)},${Math.floor(p.y / this.cell)}`;
  }

  private neighborKeys(p: Vec2): string[] {
    const cx = Math.floor(p.x / this.cell);
    const cy = Math.floor(p.y / this.cell);
    const keys: string[] = [];
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++) keys.push(`${cx + dx},${cy + dy}`);
    return keys;
  }

  /** 插入点，若容差内已有点则返回旧点索引 */
  add(p: Vec2): number {
    for (const k of this.neighborKeys(p)) {
      const bucket = this.grid.get(k);
      if (bucket) {
        for (const idx of bucket) {
          if (dist(this.points[idx], p) <= this.tolerance) return idx;
        }
      }
    }
    const idx = this.points.length;
    this.points.push({ ...p });
    const k = this.key(p);
    const bucket = this.grid.get(k);
    if (bucket) bucket.push(idx);
    else this.grid.set(k, [idx]);
    return idx;
  }

  /** 只查不插 */
  find(p: Vec2): number {
    for (const k of this.neighborKeys(p)) {
      const bucket = this.grid.get(k);
      if (bucket) {
        for (const idx of bucket) {
          if (dist(this.points[idx], p) <= this.tolerance) return idx;
        }
      }
    }
    return -1;
  }

  get all(): readonly Vec2[] {
    return this.points;
  }

  byIndex(i: number): Vec2 {
    return this.points[i];
  }

  get size(): number {
    return this.points.length;
  }
}
