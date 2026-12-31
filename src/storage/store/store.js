import {
  normalizePath, dirname, basename, isValidName, joinPath, isDescendant, replacePrefix, PathError,
} from './paths.js';
import { openBackend } from './backend.js';
import { createJournal } from './journal.js';
import { createZip } from './zip.js';

export const PROJECT_FORMAT = 'pyide-project';
export const PROJECT_FORMAT_VERSION = 1;

export class StoreError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'StoreError';
    this.code = code;
    Object.assign(this, extra);
  }
}

function uid() {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function now() {
  return Date.now();
}

function isQuotaError(err) {
  if (!err) return false;
  const name = err.name || '';
  return name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED' || /quota/i.test(err.message || '');
}

function meta(entry) {
  if (!entry) return null;
  const { content, ...rest } = entry;
  return { ...rest, size: entry.kind === 'file' ? (typeof content === 'string' ? content.length : content ? content.byteLength ?? content.length ?? 0 : 0) : 0 };
}

function fullEntry(entry) {
  return entry ? { ...entry } : null;
}

export async function createStore(options = {}) {
  const cfg = {
    dbName: 'pyide',
    autosaveDelay: 400,
    snapshotLimit: 20,
    journalThrottleMs: 250,
    journalStorage: undefined,
    autoRecoverJournal: true,
    storage: 'auto',
    ...options,
  };

  const backend = await openBackend({ name: cfg.dbName, force: cfg.storage === 'memory' ? 'memory' : undefined });
  const journal = createJournal({
    storage: cfg.journalStorage,
    throttleMs: cfg.journalThrottleMs,
    prefix: `pyide.journal.${cfg.dbName}.`,
  });

  const listeners = new Set();
  const instanceId = uid();
  // Two tabs on the same database would otherwise clobber each other silently.
  const channel = (cfg.broadcast !== false && typeof BroadcastChannel !== 'undefined')
    ? new BroadcastChannel(`pyide:${cfg.dbName}`)
    : null;
  const pending = new Map(); // "projectId\0path" -> { projectId, path, content, timer }
  let closed = false;
  let recovered = [];
  let listenersAttached = false;

  function emit(event) {
    for (const fn of listeners) {
      try { fn(event); } catch { /* a bad listener must not break storage */ }
    }
    if (channel && !event.remote) {
      try { channel.postMessage({ ...event, origin: instanceId }); } catch { /* unclonable event */ }
    }
  }

  if (channel) {
    // Node's BroadcastChannel holds the event loop open; browsers have no unref.
    if (typeof channel.unref === 'function') channel.unref();
    channel.onmessage = (message) => {
      const data = message && message.data;
      if (!data || data.origin === instanceId) return;
      for (const fn of listeners) {
        try { fn({ ...data, remote: true }); } catch { /* ignore */ }
      }
    };
  }

  async function guard(fn) {
    if (closed) throw new StoreError('closed', 'Store is closed');
    try {
      return await fn();
    } catch (err) {
      if (err instanceof StoreError || err instanceof PathError) throw err;
      if (isQuotaError(err)) throw new StoreError('quota', 'Browser storage is full', { cause: err });
      throw new StoreError('storage', err && err.message ? err.message : String(err), { cause: err });
    }
  }

  // ---- projects -----------------------------------------------------------

  async function listProjects() {
    return guard(async () => {
      const all = await backend.getAll('projects');
      return all.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    });
  }

  async function getProject(projectId) {
    return guard(async () => {
      const project = await backend.get('projects', projectId);
      if (!project) throw new StoreError('not-found', `No project ${projectId}`);
      return project;
    });
  }

  async function createProject(input = {}) {
    return guard(async () => {
      const name = (input.name || 'Untitled project').trim() || 'Untitled project';
      const ts = now();
      const project = { id: uid(), name, createdAt: ts, updatedAt: ts };
      await backend.put('projects', project);
      if (Array.isArray(input.files) && input.files.length) {
        await writeEntries(project.id, input.files);
      } else if (input.seed !== false) {
        const main = input.mainPath || 'main.py';
        await writeFileInternal(project.id, main, input.seedContent ?? '# hello\nprint("hello from Pyodide")\n');
      }
      emit({ type: 'project', action: 'create', projectId: project.id });
      return project;
    });
  }

  async function renameProject(projectId, name) {
    return guard(async () => {
      const project = await getProject(projectId);
      const next = (name || '').trim();
      if (!next) throw new StoreError('invalid', 'Project name cannot be empty');
      project.name = next;
      project.updatedAt = now();
      await backend.put('projects', project);
      emit({ type: 'project', action: 'update', projectId });
      return project;
    });
  }

  async function deleteProject(projectId) {
    return guard(async () => {
      const files = await backend.getAllBy('files', 'projectId', projectId);
      const snaps = await backend.getAllBy('snapshots', 'projectId', projectId);
      await backend.delMany('files', files.map((f) => f.id));
      await backend.delMany('snapshots', snaps.map((s) => s.id));
      await backend.del('projects', projectId);
      for (const f of files) journal.clear(projectId, f.path);
      emit({ type: 'project', action: 'delete', projectId });
      return true;
    });
  }

  async function touchProject(projectId) {
    const project = await backend.get('projects', projectId);
    if (!project) return;
    project.updatedAt = now();
    await backend.put('projects', project);
  }

  // ---- files --------------------------------------------------------------

  async function getEntry(projectId, path) {
    const p = normalizePath(path);
    const found = await backend.getAllBy('files', 'projectPath', [projectId, p]);
    return found[0] || null;
  }

  async function listEntries(projectId) {
    return guard(async () => {
      const files = await backend.getAllBy('files', 'projectId', projectId);
      return files
        .map(meta)
        .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    });
  }

  async function readProject(projectId) {
    return guard(async () => {
      const project = await getProject(projectId);
      const files = await backend.getAllBy('files', 'projectId', projectId);
      files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
      return { ...project, entries: files.map(fullEntry) };
    });
  }

  async function readFile(projectId, path) {
    return guard(async () => {
      const entry = await getEntry(projectId, path);
      if (!entry) return null;
      if (entry.kind !== 'file') throw new StoreError('invalid', `${path} is a folder`);
      return fullEntry(entry);
    });
  }

  async function ensureParents(projectId, path) {
    const parts = normalizePath(path).split('/').slice(0, -1);
    let acc = '';
    for (const part of parts) {
      acc = acc ? `${acc}/${part}` : part;
      const existing = await getEntry(projectId, acc);
      if (existing && existing.kind !== 'folder') {
        throw new StoreError('conflict', `${acc} is a file, cannot contain ${path}`);
      }
      if (!existing) await createFolderInternal(projectId, acc);
    }
  }

  async function createFolderInternal(projectId, path) {
    const p = normalizePath(path);
    const existing = await getEntry(projectId, p);
    if (existing) return existing;
    const ts = now();
    const entry = {
      id: uid(), projectId, path: p, name: basename(p), kind: 'folder', createdAt: ts, updatedAt: ts,
    };
    await backend.put('files', entry);
    return entry;
  }

  async function writeFileInternal(projectId, path, content) {
    const p = normalizePath(path);
    if (!p) throw new StoreError('invalid', 'Cannot write to the project root');
    const existing = await getEntry(projectId, p);
    if (existing && existing.kind === 'folder') {
      throw new StoreError('conflict', `${p} is a folder`);
    }
    const ts = now();
    const entry = existing || {
      id: uid(), projectId, path: p, name: basename(p), kind: 'file', createdAt: ts,
    };
    entry.path = p;
    entry.name = basename(p);
    entry.kind = 'file';
    entry.content = content;
    entry.updatedAt = ts;
    await backend.put('files', entry);
    return entry;
  }

  async function writeEntries(projectId, entries) {
    const written = [];
    for (const raw of entries) {
      const p = normalizePath(raw.path);
      if (!p) continue;
      if (raw.kind === 'folder') {
        written.push(await createFolderInternal(projectId, p));
        continue;
      }
      await ensureParents(projectId, p);
      written.push(await writeFileInternal(projectId, p, raw.content ?? ''));
    }
    return written;
  }

  // ---- public file operations --------------------------------------------

  async function writeFile(projectId, path, content) {
    return guard(async () => {
      const p = normalizePath(path);
      if (!p) throw new StoreError('invalid', 'Cannot write to the project root');
      const parent = await getEntry(projectId, dirname(p));
      if (parent && parent.kind !== 'folder') {
        throw new StoreError('conflict', `${dirname(p)} is a file`);
      }
      await ensureParents(projectId, p);
      const entry = await writeFileInternal(projectId, p, content);
      journal.clear(projectId, p);
      const key = pendingKey(projectId, p);
      const queued = pending.get(key);
      if (queued && queued.timer) clearTimeout(queued.timer);
      pending.delete(key);
      await touchProject(projectId);
      emit({ type: 'file', action: 'update', projectId, path: p });
      return fullEntry(entry);
    });
  }

  async function createFolder(projectId, path) {
    return guard(async () => {
      const p = normalizePath(path);
      if (!p) throw new StoreError('invalid', 'Cannot create the project root');
      const existing = await getEntry(projectId, p);
      if (existing) {
        if (existing.kind === 'folder') return fullEntry(existing);
        throw new StoreError('conflict', `${p} is a file`);
      }
      await ensureParents(projectId, p);
      const entry = await createFolderInternal(projectId, p);
      await touchProject(projectId);
      emit({ type: 'file', action: 'create', projectId, path: p });
      return fullEntry(entry);
    });
  }

  function movePendingEntries(projectId, from, to) {
    for (const [key, entry] of [...pending.entries()]) {
      if (entry.projectId !== projectId) continue;
      if (entry.path !== from && !isDescendant(entry.path, from)) continue;
      const nextPath = replacePrefix(entry.path, from, to);
      pending.delete(key);
      journal.clear(projectId, entry.path);
      entry.path = nextPath;
      pending.set(pendingKey(projectId, nextPath), entry);
      journal.write(projectId, nextPath, entry.content);
    }
  }

  async function moveEntry(projectId, fromPath, toPath) {
    return guard(async () => {
      const from = normalizePath(fromPath);
      const to = normalizePath(toPath);
      if (!from) throw new StoreError('invalid', 'Cannot move the project root');
      if (!to) throw new StoreError('invalid', 'Destination cannot be the project root');
      if (from === to) {
        const same = await getEntry(projectId, from);
        if (!same) throw new StoreError('not-found', `${from} does not exist`);
        return fullEntry(same);
      }
      const entry = await getEntry(projectId, from);
      if (!entry) throw new StoreError('not-found', `${from} does not exist`);
      if (entry.kind === 'folder' && isDescendant(to, from)) {
        throw new StoreError('invalid', 'Cannot move a folder inside itself');
      }
      if (await getEntry(projectId, to)) throw new StoreError('conflict', `${to} already exists`);
      const parent = await getEntry(projectId, dirname(to));
      if (parent && parent.kind !== 'folder') throw new StoreError('conflict', `${dirname(to)} is a file`);
      if (entry.kind === 'file') await ensureParents(projectId, to);

      const all = await backend.getAllBy('files', 'projectId', projectId);
      const affected = all.filter((f) => f.path === from || isDescendant(f.path, from));
      const ts = now();
      const updated = affected.map((f) => {
        const path = replacePrefix(f.path, from, to);
        return { ...f, path, name: basename(path), updatedAt: ts };
      });
      await backend.delMany('files', affected.map((f) => f.id));
      await backend.putMany('files', updated);
      movePendingEntries(projectId, from, to);
      await touchProject(projectId);
      emit({ type: 'file', action: 'move', projectId, path: to, fromPath: from });
      return fullEntry(updated.find((f) => f.path === to) || null);
    });
  }

  async function renameEntry(projectId, path, newName) {
    const p = normalizePath(path);
    if (!p) throw new StoreError('invalid', 'Cannot rename the project root');
    if (!isValidName(newName)) throw new StoreError('invalid', `Invalid name: ${newName}`);
    const to = joinPath(dirname(p), newName.trim());
    if (to === p) {
      const same = await getEntry(projectId, p);
      if (!same) throw new StoreError('not-found', `${p} does not exist`);
      return fullEntry(same);
    }
    return moveEntry(projectId, p, to);
  }

  async function deleteEntry(projectId, path) {
    return guard(async () => {
      const p = normalizePath(path);
      if (!p) throw new StoreError('invalid', 'Cannot delete the project root');
      const entry = await getEntry(projectId, p);
      if (!entry) throw new StoreError('not-found', `${p} does not exist`);
      const all = await backend.getAllBy('files', 'projectId', projectId);
      const affected = all.filter((f) => f.path === p || isDescendant(f.path, p));
      await backend.delMany('files', affected.map((f) => f.id));
      for (const f of affected) {
        journal.clear(projectId, f.path);
        const key = pendingKey(projectId, f.path);
        const queued = pending.get(key);
        if (queued && queued.timer) clearTimeout(queued.timer);
        pending.delete(key);
      }
      await touchProject(projectId);
      emit({ type: 'file', action: 'delete', projectId, path: p });
      return affected.length;
    });
  }

  async function exists(projectId, path) {
    return guard(async () => !!(await getEntry(projectId, path)));
  }

  // ---- autosave -----------------------------------------------------------

  function pendingKey(projectId, path) {
    return `${projectId}\u0000${path}`;
  }

  async function flushEntry(entry) {
    const key = pendingKey(entry.projectId, entry.path);
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    if (pending.get(key) === entry) pending.delete(key);
    try {
      await writeFileInternal(entry.projectId, entry.path, entry.content);
      journal.clear(entry.projectId, entry.path);
      await touchProject(entry.projectId);
      emit({ type: 'file', action: 'update', projectId: entry.projectId, path: entry.path });
      for (const resolve of entry.waiters || []) resolve();
    } catch (err) {
      const wrapped = isQuotaError(err) ? new StoreError('quota', 'Browser storage is full') : err;
      for (const reject of entry.rejecters || []) reject(wrapped);
      throw wrapped;
    }
  }

  // Debounced write. Returns a promise that settles when this content is on disk.
  function autosave(projectId, path, content) {
    const p = normalizePath(path);
    const key = pendingKey(projectId, p);
    const existing = pending.get(key);
    if (existing && existing.timer) clearTimeout(existing.timer);
    const entry = existing || { projectId, path: p, content, timer: null, waiters: [], rejecters: [] };
    entry.content = content;
    entry.timer = setTimeout(() => { entry.timer = null; flushEntry(entry).catch(() => {}); }, cfg.autosaveDelay);
    pending.set(key, entry);
    journal.write(projectId, p, content);
    return new Promise((resolve, reject) => {
      entry.waiters.push(resolve);
      entry.rejecters.push(reject);
    });
  }

  async function flushAutosave(projectId) {
    const targets = [...pending.values()].filter((e) => !projectId || e.projectId === projectId);
    await Promise.all(targets.map((e) => flushEntry(e).catch(() => {})));
    return targets.length;
  }

  function pendingCount() {
    return pending.size;
  }

  // Synchronous; safe inside pagehide / beforeunload.
  function flushJournalNow() {
    journal.flushAll();
  }

  async function recoverJournal() {
    const entries = journal.readAll();
    const recoveredPaths = [];
    for (const item of entries) {
      const project = await backend.get('projects', item.projectId);
      if (!project) {
        journal.removeKey(journal.keyFor(item.projectId, item.path));
        continue;
      }
      try {
        const existing = await getEntry(item.projectId, item.path);
        if (!existing || existing.kind !== 'folder') {
          // Journal content is the newest text by construction, so a tie goes to the journal.
          if (!existing || (existing.updatedAt || 0) <= item.at) {
            await writeFileInternal(item.projectId, item.path, item.content);
            recoveredPaths.push({ projectId: item.projectId, path: item.path });
          }
        }
      } catch { /* skip unreadable journal entries */ }
      journal.removeKey(journal.keyFor(item.projectId, item.path));
    }
    return recoveredPaths;
  }

  // ---- snapshots ----------------------------------------------------------

  async function projectEntries(projectId) {
    const files = await backend.getAllBy('files', 'projectId', projectId);
    return files
      .map((f) => ({ path: f.path, kind: f.kind, content: f.kind === 'file' ? f.content : undefined }))
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  }

  async function createSnapshot(projectId, label = '', opts = {}) {
    return guard(async () => {
      const entries = await projectEntries(projectId);
      const fingerprint = JSON.stringify(entries);
      const all = (await backend.getAllBy('snapshots', 'projectId', projectId))
        .sort((a, b) => b.createdAt - a.createdAt);
      if (opts.force !== true && all[0] && all[0].fingerprint === fingerprint) {
        return { ...all[0], entries: undefined, unchanged: true };
      }
      const snapshot = {
        id: uid(),
        projectId,
        label: (label || '').trim(),
        createdAt: now(),
        fingerprint,
        entryCount: entries.length,
        entries,
      };
      await backend.put('snapshots', snapshot);
      const limit = opts.limit ?? cfg.snapshotLimit;
      if (all.length + 1 > limit) {
        const extra = all.slice(limit - 1).map((s) => s.id);
        if (extra.length) await backend.delMany('snapshots', extra);
      }
      emit({ type: 'snapshot', action: 'create', projectId, snapshotId: snapshot.id });
      return { ...snapshot, entries: undefined };
    });
  }

  async function listSnapshots(projectId) {
    return guard(async () => {
      const all = await backend.getAllBy('snapshots', 'projectId', projectId);
      return all
        .sort((a, b) => b.createdAt - a.createdAt)
        .map((s) => ({
          id: s.id, projectId: s.projectId, label: s.label, createdAt: s.createdAt, entryCount: s.entryCount ?? (s.entries ? s.entries.length : 0),
        }));
    });
  }

  async function getSnapshot(snapshotId) {
    return guard(async () => {
      const snapshot = await backend.get('snapshots', snapshotId);
      if (!snapshot) throw new StoreError('not-found', `No snapshot ${snapshotId}`);
      return snapshot;
    });
  }

  async function restoreSnapshot(snapshotId) {
    return guard(async () => {
      const snapshot = await getSnapshot(snapshotId);
      await createSnapshot(snapshot.projectId, 'before restore', { force: true });
      const files = await backend.getAllBy('files', 'projectId', snapshot.projectId);
      await backend.delMany('files', files.map((f) => f.id));
      for (const f of files) {
        journal.clear(snapshot.projectId, f.path);
        const queued = pending.get(pendingKey(snapshot.projectId, f.path));
        if (queued && queued.timer) clearTimeout(queued.timer);
        pending.delete(pendingKey(snapshot.projectId, f.path));
      }
      const ts = now();
      const restored = snapshot.entries.map((e) => ({
        id: uid(),
        projectId: snapshot.projectId,
        path: e.path,
        name: basename(e.path),
        kind: e.kind,
        content: e.kind === 'file' ? e.content : undefined,
        createdAt: ts,
        updatedAt: ts,
      }));
      await backend.putMany('files', restored);
      await touchProject(snapshot.projectId);
      emit({ type: 'snapshot', action: 'restore', projectId: snapshot.projectId, snapshotId });
      return { projectId: snapshot.projectId, entryCount: restored.length };
    });
  }

  async function deleteSnapshot(snapshotId) {
    return guard(async () => {
      const snapshot = await getSnapshot(snapshotId);
      await backend.del('snapshots', snapshotId);
      emit({ type: 'snapshot', action: 'delete', projectId: snapshot.projectId, snapshotId });
      return true;
    });
  }

  // ---- export / import ----------------------------------------------------

  async function exportProject(projectId) {
    return guard(async () => {
      const project = await getProject(projectId);
      return {
        format: PROJECT_FORMAT,
        version: PROJECT_FORMAT_VERSION,
        exportedAt: new Date().toISOString(),
        project: { name: project.name },
        entries: await projectEntries(projectId),
      };
    });
  }

  async function importProject(data, opts = {}) {
    return guard(async () => {
      const parsed = typeof data === 'string' ? JSON.parse(data) : data;
      if (!parsed || parsed.format !== PROJECT_FORMAT || !Array.isArray(parsed.entries)) {
        throw new StoreError('invalid', 'Not a pyide project file');
      }
      const name = opts.name || (parsed.project && parsed.project.name) || 'Imported project';
      return createProject({ name, files: parsed.entries, seed: false });
    });
  }

  async function zipBytes(projectId) {
    const data = await exportProject(projectId);
    const entries = data.entries.map((e) => (e.kind === 'folder'
      ? { path: e.path, dir: true }
      : { path: e.path, data: e.content ?? '' }));
    return createZip(entries);
  }

  async function exportZip(projectId, opts = {}) {
    const bytes = await zipBytes(projectId);
    const project = await getProject(projectId);
    const filename = opts.filename || `${project.name.replace(/[^\w.-]+/g, '-').toLowerCase() || 'project'}.zip`;
    if (typeof Blob === 'undefined') return { bytes, filename };
    return { blob: new Blob([bytes], { type: 'application/zip' }), filename, bytes };
  }

  // ---- persistence + quota ------------------------------------------------

  const persistence = {
    supported: typeof navigator !== 'undefined' && !!navigator.storage
      && typeof navigator.storage.persist === 'function',
    state: 'unknown',
    async refresh() {
      if (!persistence.supported) {
        persistence.state = 'unsupported';
        return persistence.snapshot();
      }
      try {
        const granted = typeof navigator.storage.persisted === 'function'
          ? await navigator.storage.persisted()
          : false;
        persistence.state = granted ? 'granted' : 'prompt';
      } catch {
        persistence.state = 'unknown';
      }
      return persistence.snapshot();
    },
    async request() {
      if (!persistence.supported) {
        persistence.state = 'unsupported';
        const result = persistence.snapshot();
        emit({ type: 'persistence', ...result });
        return result;
      }
      try {
        const granted = await navigator.storage.persist();
        persistence.state = granted ? 'granted' : 'denied';
      } catch {
        persistence.state = 'denied';
      }
      const result = persistence.snapshot();
      emit({ type: 'persistence', ...result });
      return result;
    },
    snapshot() {
      return { supported: persistence.supported, state: persistence.state, granted: persistence.state === 'granted' };
    },
  };

  async function estimate() {
    if (typeof navigator === 'undefined' || !navigator.storage || typeof navigator.storage.estimate !== 'function') {
      return null;
    }
    try {
      const { usage = 0, quota = 0 } = await navigator.storage.estimate();
      return { usage, quota, available: Math.max(0, quota - usage) };
    } catch {
      return null;
    }
  }

  // ---- lifecycle ----------------------------------------------------------

  function subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  async function close() {
    if (closed) return;
    await flushAutosave().catch(() => {});
    journal.flushAll();
    journal.dispose();
    if (listenersAttached && typeof globalThis.removeEventListener === 'function') {
      globalThis.removeEventListener('pagehide', onPageHide);
      globalThis.removeEventListener('visibilitychange', onPageHide);
      globalThis.removeEventListener('beforeunload', onPageHide);
      listenersAttached = false;
    }
    if (channel) { try { channel.close(); } catch { /* already closed */ } }
    closed = true;
    backend.close();
  }

  function onPageHide() {
    // localStorage is synchronous, so the newest text survives a hard tab close.
    journal.flushAll();
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      flushAutosave().catch(() => {});
    }
  }

  if (cfg.autoRecoverJournal) recovered = await recoverJournal();
  await persistence.refresh();

  if (typeof globalThis.addEventListener === 'function' && typeof globalThis.removeEventListener === 'function') {
    globalThis.addEventListener('pagehide', onPageHide);
    globalThis.addEventListener('visibilitychange', onPageHide);
    globalThis.addEventListener('beforeunload', onPageHide);
    listenersAttached = true;
  }

  return {
    dbName: cfg.dbName,
    mode: backend.kind,
    backendReason: backend.reason || null,
    journalEnabled: journal.enabled,
    recovered,
    persistence,
    estimate,
    subscribe,
    // projects
    listProjects,
    getProject,
    createProject,
    renameProject,
    deleteProject,
    // files
    listEntries,
    readProject,
    readFile,
    writeFile,
    createFolder,
    renameEntry,
    moveEntry,
    deleteEntry,
    exists,
    // autosave
    autosave,
    flushAutosave,
    flushJournalNow,
    pendingCount,
    recoverJournal,
    // snapshots
    createSnapshot,
    listSnapshots,
    getSnapshot,
    restoreSnapshot,
    deleteSnapshot,
    // export / import
    exportProject,
    importProject,
    exportZip,
    zipBytes,
    close,
  };
}

export default createStore;
