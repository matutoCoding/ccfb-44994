/**
 * IndexedDB persistence for projects and the glass library.
 *
 * Two stores:
 *   projects   — the full project document, keyed by id
 *   glasses    — the shared glass library, keyed by id
 * Photos live inline in the project as data URLs (compressed on import), which
 * keeps a project self-contained and makes export/import a single JSON file.
 */
import type { Glass, Project } from '../core/model';

const DB_NAME = 'stainedglass';
const DB_VERSION = 2;
const STORE_PROJECTS = 'projects';
const STORE_GLASSES = 'glasses';

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_PROJECTS)) {
        db.createObjectStore(STORE_PROJECTS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_GLASSES)) {
        db.createObjectStore(STORE_GLASSES, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(store, mode);
        const req = fn(t.objectStore(store));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      }),
  );
}

export async function listProjects(): Promise<Project[]> {
  const all = await tx<Project[]>(STORE_PROJECTS, 'readonly', (s) => s.getAll());
  return all.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function getProject(id: string): Promise<Project | undefined> {
  return tx<Project | undefined>(STORE_PROJECTS, 'readonly', (s) => s.get(id));
}

export async function saveProject(p: Project): Promise<void> {
  p.updatedAt = Date.now();
  await tx(STORE_PROJECTS, 'readwrite', (s) => s.put(JSON.parse(JSON.stringify(p))));
}

export async function deleteProject(id: string): Promise<void> {
  await tx(STORE_PROJECTS, 'readwrite', (s) => s.delete(id));
}

export async function duplicateProject(id: string): Promise<Project | null> {
  const p = await getProject(id);
  if (!p) return null;
  const copy: Project = JSON.parse(JSON.stringify(p));
  copy.id = 'proj-' + crypto.randomUUID();
  copy.name = p.name + ' 副本';
  copy.createdAt = Date.now();
  copy.updatedAt = Date.now();
  await saveProject(copy);
  return copy;
}

export async function listGlasses(): Promise<Glass[]> {
  const all = await tx<Glass[]>(STORE_GLASSES, 'readonly', (s) => s.getAll());
  return all.sort((a, b) => a.maker.localeCompare(b.maker) || a.name.localeCompare(b.name));
}

export async function saveGlass(g: Glass): Promise<void> {
  await tx(STORE_GLASSES, 'readwrite', (s) => s.put(JSON.parse(JSON.stringify(g))));
}

export async function saveGlasses(gs: Glass[]): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const t = db.transaction(STORE_GLASSES, 'readwrite');
    const store = t.objectStore(STORE_GLASSES);
    for (const g of gs) store.put(JSON.parse(JSON.stringify(g)));
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
}

export async function deleteGlass(id: string): Promise<void> {
  await tx(STORE_GLASSES, 'readwrite', (s) => s.delete(id));
}

/** Export a project as a downloadable JSON blob. */
export function exportProjectJson(p: Project): string {
  return JSON.stringify(p, null, 2);
}

export async function importProjectJson(text: string): Promise<Project> {
  const p = JSON.parse(text) as Project;
  if (!p.id || !Array.isArray(p.outline)) throw new Error('不是有效的花窗项目文件');
  p.id = 'proj-' + crypto.randomUUID();
  p.updatedAt = Date.now();
  await saveProject(p);
  return p;
}
