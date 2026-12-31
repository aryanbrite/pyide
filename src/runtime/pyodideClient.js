/**
 * Main-thread wrapper around the Pyodide worker.
 *
 * The runtime boots lazily: the editor is usable while Python downloads.
 * A run that hangs can be stopped by terminating the worker, and the next run
 * boots a fresh one.
 */

export class PyRuntime {
  constructor({ onStatus = () => {}, onOutput = () => {} } = {}) {
    this.onStatus = onStatus;
    this.onOutput = onOutput;
    this.worker = null;
    this.state = 'idle'; // idle | loading | ready | running | error
    this.pythonVersion = null;
    this.pending = new Map();
    this.seq = 0;
  }

  #setState(state, detail) {
    this.state = state;
    this.onStatus({ state, detail, python: this.pythonVersion });
  }

  #spawn() {
    if (this.worker) return this.worker;
    this.worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    this.worker.onmessage = (event) => this.#handle(event.data || {});
    this.worker.onerror = (event) => {
      this.#setState('error', event.message || 'runtime crashed');
      this.#failAll(new Error(event.message || 'runtime crashed'));
    };
    return this.worker;
  }

  #handle(msg) {
    switch (msg.type) {
      case 'status':
        this.#setState(msg.state, msg.detail);
        break;
      case 'ready':
        this.pythonVersion = msg.python || msg.version;
        this.#setState('ready');
        break;
      case 'out':
        this.onOutput({ stream: msg.stream, text: msg.text });
        break;
      case 'result': {
        const pending = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (this.state === 'running') this.#setState('ready');
        pending?.resolve({ ok: msg.ok, error: msg.error, ms: msg.ms });
        break;
      }
      case 'installed': {
        const pending = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        pending?.resolve({ ok: msg.ok, error: msg.error, packages: msg.packages });
        break;
      }
      default:
        break;
    }
  }

  #failAll(err) {
    for (const [, pending] of this.pending) pending.reject(err);
    this.pending.clear();
  }

  /** Start downloading/booting Python without waiting for it. */
  warm() {
    if (this.state === 'ready' || this.state === 'loading') return;
    this.#setState('loading', 'starting python');
    this.#spawn().postMessage({ type: 'init' });
  }

  async #awaitReady() {
    if (this.state === 'ready') return;
    if (this.state === 'idle' || this.state === 'error') {
      if (this.state === 'error') this.#reset();
      this.#setState('loading', 'starting python');
      this.#spawn().postMessage({ type: 'init' });
    }
    await new Promise((resolve, reject) => {
      const started = Date.now();
      const tick = () => {
        if (this.state === 'ready') return resolve();
        if (this.state === 'error') return reject(new Error('Python failed to start. Check your connection and try again.'));
        if (Date.now() - started > 90_000) return reject(new Error('Python is taking too long to start.'));
        setTimeout(tick, 120);
      };
      tick();
    });
  }

  async run({ files, mainFile, stdin = '' }) {
    await this.#awaitReady();
    const id = ++this.seq;
    this.#setState('running');
    const promise = new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
    });
    this.#spawn().postMessage({ type: 'run', id, files, mainFile, stdin });
    return promise;
  }

  async install(packages) {
    await this.#awaitReady();
    const id = ++this.seq;
    const promise = new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
    });
    this.#spawn().postMessage({ type: 'install', id, packages });
    return promise;
  }

  /** Kill a runaway run and leave a clean worker behind. */
  stop() {
    this.#failAll(new Error('stopped'));
    this.#reset();
    this.#setState('idle', 'stopped');
  }

  #reset() {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.pending.clear();
    this.pythonVersion = null;
  }

  dispose() {
    this.#reset();
    this.#setState('idle');
  }
}
