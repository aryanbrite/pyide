/**
 * Local persistence adapter.
 *
 * Wraps the pyide-storage module (src/storage/store) behind the small surface
 * the app uses: projects with a flat {path: content} file map. Everything that
 * matters about durability lives in the module: IndexedDB, the synchronous
 * crash journal, snapshots, cross-tab events, and the memory fallback.
 */

import { createStore } from './store/index.js';

let storePromise = null;
const DB_NAME = 'pyide-store';
/** last content we know is on disk, per project, so saves only touch what changed */
const known = new Map();

export function getStore() {
  if (!storePromise) storePromise = createStore({ dbName: DB_NAME });
  return storePromise;
}

export async function init() {
  let store = await getStore();
  try {
    // A database left by an older build can have a different shape; if the
    // first read fails, start a clean one rather than trapping the app.
    await store.listProjects();
  } catch (err) {
    if (!/object store|transaction|not found/i.test(String(err?.message))) throw err;
    storePromise = createStore({ dbName: `${DB_NAME}-2` });
    store = await storePromise;
  }
  return {
    mode: store.mode,
    reason: store.backendReason || '',
    journal: Boolean(store.journalEnabled),
    recovered: store.recovered || [],
    persistenceState: store.persistence?.state || 'unknown',
  };
}

export function newId(prefix = 'prj') {
  const rand = crypto.randomUUID ? crypto.randomUUID().replace(/-/g, '').slice(0, 12) : Math.random().toString(36).slice(2, 14);
  return `${prefix}_${rand}`;
}

const empty = () => new Map();

export async function listProjects() {
  const store = await getStore();
  return store.listProjects();
}

export async function openProject(id) {
  const store = await getStore();
  const project = await store.readProject(id);
  if (!project) return null;
  const files = {};
  for (const entry of project.entries || []) {
    if (entry.kind === 'file') files[entry.path] = entry.content ?? '';
  }
  known.set(id, new Map(Object.entries(files)));
  return { id: project.id, name: project.name, files, createdAt: project.createdAt, updatedAt: project.updatedAt };
}

export async function createProject({ name, files }) {
  const store = await getStore();
  const project = await store.createProject({ name, seed: false });
  const map = new Map();
  for (const [path, content] of Object.entries(files || {})) {
    await store.writeFile(project.id, path, content ?? '');
    map.set(path, content ?? '');
  }
  known.set(project.id, map);
  return { id: project.id, name: project.name, files: { ...(files || {}) }, createdAt: project.createdAt, updatedAt: project.updatedAt };
}

/**
 * Write the project's file map. Only changed files are written, and each write
 * goes through autosave() so the crash journal holds the newest text.
 */
export async function saveProject(doc) {
  const store = await getStore();
  const previous = known.get(doc.id) || empty();
  const next = doc.files || {};

  const writes = [];
  for (const [path, content] of Object.entries(next)) {
    const value = content ?? '';
    if (previous.has(path) && previous.get(path) === value) continue;
    writes.push(store.autosave(doc.id, path, value));
  }

  const removals = [];
  for (const path of previous.keys()) {
    if (!(path in next)) removals.push(store.deleteEntry(doc.id, path));
  }

  await Promise.all(removals);
  await Promise.all(writes);
  await store.flushAutosave(doc.id);

  known.set(doc.id, new Map(Object.entries(next)));
  return { written: writes.length, removed: removals.length };
}

/**
 * Write one file through the module's autosave, which mirrors the text into the
 * synchronous localStorage crash journal. Call this on every keystroke: it is
 * the layer that survives a tab being killed mid-debounce.
 */
export async function autosaveFile(projectId, path, content) {
  const store = await getStore();
  store.autosave(projectId, path, content);
  const map = known.get(projectId) || empty();
  map.set(path, content ?? '');
  known.set(projectId, map);
}

/** Push the journal to IndexedDB right now, synchronously where the module allows. */
export async function flushJournal() {
  try {
    const store = await getStore();
    store.flushJournalNow?.();
    await store.flushAutosave?.();
  } catch {
    /* a closed or blocked store must not break the page going away */
  }
}

export async function createFolder(projectId, path) {
  const store = await getStore();
  return store.createFolder(projectId, path);
}

export async function renameProject(id, name) {
  const store = await getStore();
  return store.renameProject(id, name);
}

export async function deleteProject(id) {
  const store = await getStore();
  known.delete(id);
  return store.deleteProject(id);
}

export async function clearAll() {
  const store = await getStore();
  const projects = await store.listProjects();
  for (const project of projects) await store.deleteProject(project.id);
  known.clear();
}

/** Ask the browser to pin this origin's data. Call it from a real gesture. */
export async function requestPersistence() {
  try {
    const store = await getStore();
    const result = await store.persistence.request();
    return result;
  } catch {
    return { supported: false, state: 'unsupported', granted: false };
  }
}

export async function persistenceState() {
  try {
    const store = await getStore();
    await store.persistence.refresh();
    return store.persistence.state;
  } catch {
    return 'unknown';
  }
}

export async function estimate() {
  try {
    const store = await getStore();
    return await store.estimate();
  } catch {
    return null;
  }
}

export async function exportZip(id) {
  const store = await getStore();
  return store.exportZip(id);
}

export async function exportJson(id) {
  const store = await getStore();
  return store.exportProject(id);
}

export async function importJson(data, options) {
  const store = await getStore();
  const project = await store.importProject(data, options);
  known.delete(project.id);
  return project;
}

export async function subscribe(listener) {
  const store = await getStore();
  return store.subscribe(listener);
}
