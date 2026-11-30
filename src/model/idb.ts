/** IndexedDB 持久化：项目、玻璃库、参考照片（Blob）、下料单快照 */
import { CutListSummary, GlassType, Project, ReferenceImage } from './types';

const DB_NAME = 'stained-glass-studio';
const DB_VERSION = 1;
const STORES = {
  projects: 'projects',
  glass: 'glass',
  images: 'images',
  cutlists: 'cutlists',
} as const;

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORES.projects)) db.createObjectStore(STORES.projects, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(STORES.glass)) db.createObjectStore(STORES.glass, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(STORES.images)) db.createObjectStore(STORES.images, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(STORES.cutlists)) db.createObjectStore(STORES.cutlists, { keyPath: 'projectId' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(store, mode);
        const req = fn(t.objectStore(store));
        req.onsuccess = () => resolve(req.result as T);
        req.onerror = () => reject(req.error);
      }),
  );
}

export const idb = {
  // ---------- 项目 ----------
  async listProjects(): Promise<Project[]> {
    const rows = await tx<Project[]>(STORES.projects, 'readonly', (s) => s.getAll());
    return rows.sort((a, b) => b.updatedAt - a.updatedAt);
  },
  async getProject(id: string): Promise<Project | undefined> {
    return tx<Project | undefined>(STORES.projects, 'readonly', (s) => s.get(id));
  },
  async putProject(p: Project): Promise<void> {
    await tx(STORES.projects, 'readwrite', (s) => s.put(p));
  },
  async deleteProject(id: string): Promise<void> {
    await tx(STORES.projects, 'readwrite', (s) => s.delete(id));
  },

  // ---------- 玻璃库 ----------
  async listGlass(): Promise<GlassType[]> {
    const rows = await tx<GlassType[]>(STORES.glass, 'readonly', (s) => s.getAll());
    return rows.sort((a, b) => a.name.localeCompare(b.name, 'zh'));
  },
  async putGlass(g: GlassType): Promise<void> {
    await tx(STORES.glass, 'readwrite', (s) => s.put(g));
  },
  async deleteGlass(id: string): Promise<void> {
    await tx(STORES.glass, 'readwrite', (s) => s.delete(id));
  },

  // ---------- 参考照片 ----------
  async putImage(id: string, blob: Blob, meta: Omit<ReferenceImage, 'id'>): Promise<void> {
    await tx(STORES.images, 'readwrite', (s) => s.put({ id, blob, ...meta }));
  },
  async getImage(id: string): Promise<{ blob: Blob; meta: Omit<ReferenceImage, 'id'> } | undefined> {
    const row = await tx<any>(STORES.images, 'readonly', (s) => s.get(id));
    if (!row) return undefined;
    const { blob, ...meta } = row;
    return { blob, meta };
  },
  async deleteImage(id: string): Promise<void> {
    await tx(STORES.images, 'readwrite', (s) => s.delete(id));
  },

  // ---------- 下料单 ----------
  async saveCutList(projectId: string, summary: CutListSummary): Promise<void> {
    await tx(STORES.cutlists, 'readwrite', (s) => s.put({ projectId, ...summary }));
  },
  async getCutList(projectId: string): Promise<(CutListSummary & { projectId: string }) | undefined> {
    return tx(STORES.cutlists, 'readwrite', (s) => s.get(projectId));
  },
};

export function uid(prefix = 'id'): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
