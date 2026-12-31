// Storage backend: IndexedDB when available, an in-memory store when it is not
// (private windows, storage disabled, older browsers). Same interface for both,
// so nothing above this layer has to care.

export const DB_VERSION = 1;

export const STORES = {
  projects: { keyPath: 'id', indexes: [] },
  files: {
    keyPath: 'id',
    indexes: [
      { name: 'projectId', keyPath: 'projectId' },
      { name: 'projectPath', keyPath: ['projectId', 'path'], unique: true },
    ],
  },
  snapshots: { keyPath: 'id', indexes: [{ name: 'projectId', keyPath: 'projectId' }] },
  meta: { keyPath: 'k', indexes: [] },
};

function promisify(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

class IdbBackend {
  constructor(db) {
    this.kind = 'indexeddb';
    this.db = db;
  }

  #tx(store, mode) {
    const tx = this.db.transaction(store, mode);
    return { tx, os: tx.objectStore(store) };
  }

  async getAll(store) {
    const { os } = this.#tx(store, 'readonly');
    return promisify(os.getAll());
  }

  async get(store, key) {
    const { os } = this.#tx(store, 'readonly');
    return promisify(os.get(key));
  }

  async getAllBy(store, indexName, key) {
    const { os } = this.#tx(store, 'readonly');
    return promisify(os.index(indexName).getAll(key));
  }

  async put(store, value) {
    const { tx, os } = this.#tx(store, 'readwrite');
    const result = promisify(os.put(value));
    await result;
    await new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
    return value;
  }

  async putMany(store, values) {
    const { tx, os } = this.#tx(store, 'readwrite');
    for (const v of values) os.put(v);
    await new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  }

  async del(store, key) {
    const { tx, os } = this.#tx(store, 'readwrite');
    os.delete(key);
    await new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  }

  async delMany(store, keys) {
    if (!keys.length) return;
    const { tx, os } = this.#tx(store, 'readwrite');
    for (const k of keys) os.delete(k);
    await new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  }

  async clear(store) {
    const { tx, os } = this.#tx(store, 'readwrite');
    os.clear();
    await new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  }

  close() {
    try { this.db.close(); } catch { /* already closed */ }
  }
}

class MemoryBackend {
  constructor() {
    this.kind = 'memory';
    this.data = new Map();
    for (const name of Object.keys(STORES)) this.data.set(name, new Map());
  }

  #map(store) {
    if (!this.data.has(store)) this.data.set(store, new Map());
    return this.data.get(store);
  }

  #keyOf(store, value) {
    return value[STORES[store].keyPath];
  }

  async getAll(store) {
    return [...this.#map(store).values()].map((v) => structuredClone(v));
  }

  async get(store, key) {
    const v = this.#map(store).get(key);
    return v === undefined ? undefined : structuredClone(v);
  }

  async getAllBy(store, indexName, key) {
    const index = STORES[store].indexes.find((i) => i.name === indexName);
    if (!index) throw new Error(`Unknown index ${indexName}`);
    const paths = Array.isArray(index.keyPath) ? index.keyPath : [index.keyPath];
    const wanted = Array.isArray(key) ? key : [key];
    return [...this.#map(store).values()]
      .filter((v) => paths.every((p, i) => v[p] === wanted[i]))
      .map((v) => structuredClone(v));
  }

  async put(store, value) {
    this.#map(store).set(this.#keyOf(store, value), structuredClone(value));
    return value;
  }

  async putMany(store, values) {
    for (const v of values) this.#map(store).set(this.#keyOf(store, v), structuredClone(v));
  }

  async del(store, key) {
    this.#map(store).delete(key);
  }

  async delMany(store, keys) {
    for (const k of keys) this.#map(store).delete(k);
  }

  async clear(store) {
    this.#map(store).clear();
  }

  close() {}
}

function openIdb(name) {
  return new Promise((resolve, reject) => {
    let request;
    try {
      request = indexedDB.open(name, DB_VERSION);
    } catch (err) {
      reject(err);
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      for (const [storeName, spec] of Object.entries(STORES)) {
        const os = db.objectStoreNames.contains(storeName)
          ? request.transaction.objectStore(storeName)
          : db.createObjectStore(storeName, { keyPath: spec.keyPath });
        for (const index of spec.indexes) {
          if (!os.indexNames.contains(index.name)) {
            os.createIndex(index.name, index.keyPath, { unique: !!index.unique });
          }
        }
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('IndexedDB open failed'));
    request.onblocked = () => reject(new Error('IndexedDB open blocked by another tab'));
  });
}

// options: { name, force: 'memory' | 'indexeddb' | undefined }
export async function openBackend(options = {}) {
  const { name = 'pyide', force } = options;
  if (force === 'memory') return new MemoryBackend();
  if (typeof indexedDB === 'undefined' || indexedDB === null) return new MemoryBackend();
  try {
    const db = await openIdb(name);
    return new IdbBackend(db);
  } catch (err) {
    const backend = new MemoryBackend();
    backend.reason = err && err.message ? err.message : String(err);
    return backend;
  }
}
