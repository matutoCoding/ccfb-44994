/** Shared editor state: cell → glass assignment, recompute orchestration. */

import type { Cell, Glass, Project } from '../core/model';
import type { PipelineResult } from '../core/pipeline';
import { store } from '../store/store';
import { saveProject } from '../db/db';

export type { Cell, Glass, Project };

export function currentProject(): Project {
  if (!store.project) throw new Error('no project open');
  return store.project;
}

export function projectOrNull(): Project | null {
  return store.project;
}

/** Glass lookup for a cell (assignment map, then any per-cell override). */
export function glassForCell(p: Project, cell: Cell): Glass | null {
  const gid = p.assignment[cell.id] ?? cell.glassId;
  if (gid) {
    const g = p.glasses.find((x) => x.id === gid);
    if (g) return g;
  }
  return null;
}

export function setCellGlass(cellId: string, glassId: string): void {
  const p = store.project;
  if (!p) return;
  p.assignment[cellId] = glassId;
  const cell = p.cells.find((c) => c.id === cellId);
  if (cell) cell.glassId = glassId;
  store.touch('cells', 'project');
}

/** Fill every unassigned cell with a glass, cycling by position for variety. */
export function autoAssign(glassIds: string[]): void {
  const p = store.project;
  if (!p || glassIds.length === 0) return;
  const sorted = [...p.cells].sort((a, b) => b.centroid.y - a.centroid.y || a.centroid.x - b.centroid.x);
  sorted.forEach((c, i) => {
    if (!p.assignment[c.id]) {
      const gid = glassIds[i % glassIds.length];
      p.assignment[c.id] = gid;
      c.glassId = gid;
    }
  });
  store.touch('cells', 'project');
}

/** Nearest colour match in CIELAB, used by the repair mode's "match old glass". */
export function nearestGlass(glasses: Glass[], targetHex: string, excludeId?: string): Glass | null {
  let best: Glass | null = null;
  let bestD = Infinity;
  const lab = labOf(targetHex);
  for (const g of glasses) {
    if (g.id === excludeId) continue;
    const d = de(lab, labOf(g.color));
    if (d < bestD) {
      bestD = d;
      best = g;
    }
  }
  return best;
}

function srgbToLinear(v: number): number {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function labOf(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
  const r = srgbToLinear((n >> 16) & 255);
  const g = srgbToLinear((n >> 8) & 255);
  const b = srgbToLinear(n & 255);
  const x = (r * 0.4124 + g * 0.3576 + b * 0.1805) / 0.95047;
  const y = r * 0.2126 + g * 0.7152 + b * 0.0722;
  const z = (r * 0.0193 + g * 0.1192 + b * 0.9505) / 1.08883;
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(x);
  const fy = f(y);
  const fz = f(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

function de(a: [number, number, number], b: [number, number, number]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/** Persist the current project (debounced by the caller where appropriate). */
export async function persist(): Promise<void> {
  const p = store.project;
  if (!p) return;
  p.updatedAt = Date.now();
  await saveProject(p);
}

/** Apply pipeline results into the project, preserving user choices. */
export function applyPipeline(p: Project, res: PipelineResult): void {
  const prevAssign = p.assignment;
  p.cells = res.cells;
  p.solders = res.solders;
  // Carry glass assignments across recomputes. Cell ids are positional and
  // change whenever the lead layout changes, so we match by fabrication code
  // first (stable for an unchanged layout) and fall back to centroid proximity.
  const oldCells = store.lastCells;
  if (oldCells.length) {
    for (const c of p.cells) {
      let best: { id: string; d: number } | null = null;
      for (const oc of oldCells) {
        if (oc.code === c.code) {
          best = { id: oc.id, d: 0 };
          break;
        }
        const d = Math.hypot(oc.centroid.x - c.centroid.x, oc.centroid.y - c.centroid.y);
        if (!best || d < best.d) best = { id: oc.id, d };
      }
      if (best && best.d < 40) {
        const gid = prevAssign[best.id];
        if (gid) {
          p.assignment[c.id] = gid;
          c.glassId = gid;
        }
      }
    }
  }
  store.lastCells = res.cells;
}
