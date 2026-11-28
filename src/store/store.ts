/**
 * App store: single source of truth, with a tiny pub/sub. Pages subscribe to
 * slice changes instead of diffing the whole project, which keeps dragging a
 * lead line from re-rendering the glass library.
 */
import type { Glass, Project } from '../core/model';

type Listener = () => void;

export type StoreEvent = 'project' | 'cells' | 'selection' | 'glasses' | 'busy' | 'solders' | 'view';

export class Store {
  project: Project | null = null;
  glasses: Glass[] = [];
  selectedCellId: string | null = null;
  selectedStrokeId: string | null = null;
  activePhotoId: string | null = null;
  busy = 0;
  lastVerifyOk = true;
  dirty = false;
  /** Previous cell list, used to carry glass assignments across recomputes. */
  lastCells: import('../core/model').Cell[] = [];

  private listeners = new Map<StoreEvent, Set<Listener>>();
  private saveTimer: number | undefined;

  on(ev: StoreEvent, fn: Listener): () => void {
    let set = this.listeners.get(ev);
    if (!set) {
      set = new Set();
      this.listeners.set(ev, set);
    }
    set.add(fn);
    return () => set!.delete(fn);
  }

  emit(...evs: StoreEvent[]): void {
    for (const ev of evs) for (const fn of this.listeners.get(ev) ?? []) fn();
  }

  busyStart(): void {
    this.busy++;
    this.emit('busy');
  }

  busyEnd(): void {
    this.busy = Math.max(0, this.busy - 1);
    this.emit('busy');
  }

  touch(...evs: StoreEvent[]): void {
    this.dirty = true;
    this.emit(...evs);
    this.scheduleSave();
  }

  setProject(p: Project | null): void {
    this.project = p;
    this.lastCells = p ? p.cells.slice() : [];
    this.selectedCellId = null;
    this.selectedStrokeId = null;
    this.activePhotoId = p?.photos[0]?.id ?? null;
    this.emit('project', 'cells', 'selection', 'view', 'solders');
  }

  scheduleSave(): void {
    if (this.saveTimer !== undefined) window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => {
      this.saveTimer = undefined;
      this.emit('busy'); // triggers a save indicator flip in the shell
    }, 150);
  }
}

export const store = new Store();
