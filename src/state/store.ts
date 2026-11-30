/** 全局应用状态（轻量发布订阅 store，无框架依赖） */
import { GlassType, Project, SkyMode, ViewMode } from '../model/types';
import { idb } from '../model/idb';

export interface AppState {
  projects: Project[];
  currentProjectId: string | null;
  glassLib: GlassType[];
  activePage: PageId;
  skyMode: SkyMode;
  viewMode: ViewMode;
  previewHour: number;
  previewDate: string; // YYYY-MM-DD
  busy: boolean;
  toast: string | null;
}

export type PageId = 'projects' | 'trace' | 'lead' | 'glass' | 'preview' | 'cutlist';

type Listener = (s: AppState) => void;

const listeners = new Set<Listener>();
let state: AppState = {
  projects: [],
  currentProjectId: null,
  glassLib: [],
  activePage: 'projects',
  skyMode: 'clear',
  viewMode: 'interior',
  previewHour: 10,
  previewDate: '2026-09-23',
  busy: false,
  toast: null,
};

export function getState(): AppState {
  return state;
}

export function setState(patch: Partial<AppState>): void {
  state = { ...state, ...patch };
  for (const l of listeners) l(state);
}

export function subscribe(l: Listener): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

let toastTimer: ReturnType<typeof setTimeout> | null = null;
export function toast(message: string, ms = 2600): void {
  setState({ toast: message });
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => setState({ toast: null }), ms);
}

export function currentProject(): Project | undefined {
  return state.projects.find((p) => p.id === state.currentProjectId);
}

/** 更新当前项目并持久化 */
export async function updateProject(mutate: (p: Project) => void): Promise<Project | undefined> {
  const p = currentProject();
  if (!p) return undefined;
  mutate(p);
  p.updatedAt = Date.now();
  await idb.putProject(p);
  setState({ projects: [...state.projects] });
  return p;
}

export async function refreshProjects(): Promise<void> {
  const projects = await idb.listProjects();
  setState({ projects });
}

export async function refreshGlass(): Promise<void> {
  const glassLib = await idb.listGlass();
  setState({ glassLib });
}
