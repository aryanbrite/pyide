// Crash journal. IndexedDB writes are async, so a tab closing mid-write can lose
// the last keystrokes. localStorage is synchronous, so the newest text of every
// dirty file is mirrored there and replayed into IndexedDB on the next boot.
// When localStorage is unavailable (or blocked), the journal degrades to memory
// and simply does nothing harmful.

export function memoryStorage() {
  const map = new Map();
  return {
    get length() { return map.size; },
    key(i) { return [...map.keys()][i] ?? null; },
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(k, String(v)); },
    removeItem(k) { map.delete(k); },
  };
}

function defaultStorage() {
  try {
    const ls = globalThis.localStorage;
    if (!ls) return null;
    const probe = '__pyide_probe__';
    ls.setItem(probe, '1');
    ls.removeItem(probe);
    return ls;
  } catch {
    return null;
  }
}

export function createJournal(options = {}) {
  const prefix = options.prefix || 'pyide.journal.';
  const throttleMs = options.throttleMs ?? 250;
  const storage = options.storage === undefined ? defaultStorage() : options.storage;
  const pending = new Map(); // key -> { projectId, path, content, timer, lastWrite }

  const keyFor = (projectId, path) => `${prefix}${projectId}:${path}`;

  function writeNow(entry) {
    if (!storage) return;
    try {
      storage.setItem(keyFor(entry.projectId, entry.path), JSON.stringify({ content: entry.content, at: Date.now() }));
      entry.lastWrite = Date.now();
    } catch {
      // Quota or blocked storage: drop the journal entry, the IDB write still runs.
    }
  }

  return {
    enabled: !!storage,
    write(projectId, path, content) {
      if (!storage) return;
      const k = keyFor(projectId, path);
      const existing = pending.get(k);
      const entry = existing || { projectId, path, content, timer: null, lastWrite: 0 };
      entry.content = content;
      pending.set(k, entry);
      const since = Date.now() - (entry.lastWrite || 0);
      if (since >= throttleMs) {
        if (entry.timer) { clearTimeout(entry.timer); entry.timer = null; }
        writeNow(entry);
      } else if (!entry.timer) {
        entry.timer = setTimeout(() => {
          entry.timer = null;
          if (pending.get(k) === entry) writeNow(entry);
        }, throttleMs - since);
      }
    },
    // Synchronous: safe to call from pagehide / beforeunload.
    flushAll() {
      for (const entry of pending.values()) {
        if (entry.timer) { clearTimeout(entry.timer); entry.timer = null; }
        writeNow(entry);
      }
    },
    clear(projectId, path) {
      const k = keyFor(projectId, path);
      const entry = pending.get(k);
      if (entry && entry.timer) clearTimeout(entry.timer);
      pending.delete(k);
      if (!storage) return;
      try { storage.removeItem(k); } catch { /* ignore */ }
    },
    readAll() {
      if (!storage) return [];
      const out = [];
      const keys = [];
      for (let i = 0; i < storage.length; i += 1) {
        const k = storage.key(i);
        if (k && k.startsWith(prefix)) keys.push(k);
      }
      for (const k of keys) {
        const raw = storage.getItem(k);
        if (!raw) continue;
        try {
          const parsed = JSON.parse(raw);
          const rest = k.slice(prefix.length);
          const sep = rest.indexOf(':');
          if (sep === -1) continue;
          out.push({
            projectId: rest.slice(0, sep),
            path: rest.slice(sep + 1),
            content: parsed.content,
            at: parsed.at || 0,
          });
        } catch {
          try { storage.removeItem(k); } catch { /* ignore */ }
        }
      }
      return out;
    },
    removeKey(key) {
      if (!storage) return;
      try { storage.removeItem(key); } catch { /* ignore */ }
    },
    keyFor,
    dispose() {
      for (const entry of pending.values()) if (entry.timer) clearTimeout(entry.timer);
      pending.clear();
    },
  };
}
