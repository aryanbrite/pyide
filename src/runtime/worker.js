/**
 * Pyodide runtime, isolated in a worker.
 *
 * Everything Python happens here: the UI thread never blocks, and an infinite
 * loop can be killed with worker.terminate() from the other side.
 */

const PYODIDE_VERSION = '314.0.8';
const CDN = `https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/`;
const WORKDIR = '/home/pyide';

let pyodide = null;
let bootPromise = null;
let stdinLines = [];

const post = (msg) => self.postMessage(msg);

async function boot() {
  post({ type: 'status', state: 'loading', detail: 'downloading python' });
  const mod = await import(/* @vite-ignore */ `${CDN}pyodide.mjs`);
  const instance = await mod.loadPyodide({ indexURL: CDN });
  pyodide = instance;

  const decoder = new TextDecoder();
  pyodide.setStdout({
    write: (buf) => {
      post({ type: 'out', stream: 'stdout', text: decoder.decode(buf) });
      return buf.length;
    },
  });
  pyodide.setStderr({
    write: (buf) => {
      post({ type: 'out', stream: 'stderr', text: decoder.decode(buf) });
      return buf.length;
    },
  });
  pyodide.setStdin({
    stdin: () => (stdinLines.length ? stdinLines.shift() : ''),
  });

  pyodide.runPython(`
import os, sys
sys.path.insert(0, ${JSON.stringify(WORKDIR)})
os.makedirs(${JSON.stringify(WORKDIR)}, exist_ok=True)
os.chdir(${JSON.stringify(WORKDIR)})
`);

  post({
    type: 'ready',
    version: pyodide.version,
    python: pyodide.runPython('import sys; sys.version.split()[0]'),
  });
  return pyodide;
}

function ensure() {
  if (!bootPromise) bootPromise = boot();
  return bootPromise;
}

function removePath(full) {
  const FS = pyodide.FS;
  let stat;
  try {
    stat = FS.stat(full);
  } catch {
    return;
  }
  if (FS.isDir(stat.mode)) {
    for (const name of FS.readdir(full)) {
      if (name === '.' || name === '..') continue;
      removePath(`${full}/${name}`);
    }
    FS.rmdir(full);
  } else {
    FS.unlink(full);
  }
}

/** Mirror the project's files into the worker's virtual filesystem. */
function syncFiles(files) {
  const FS = pyodide.FS;
  if (FS.analyzePath(WORKDIR).exists) {
    for (const name of FS.readdir(WORKDIR)) {
      if (name === '.' || name === '..') continue;
      removePath(`${WORKDIR}/${name}`);
    }
  } else {
    FS.mkdirTree(WORKDIR);
  }
  for (const [path, content] of Object.entries(files || {})) {
    const full = `${WORKDIR}/${path}`;
    const dir = full.slice(0, full.lastIndexOf('/'));
    if (dir) FS.mkdirTree(dir);
    FS.writeFile(full, content ?? '', { encoding: 'utf8' });
  }
}

function formatError(err) {
  const raw = err?.message || String(err);
  const lines = raw.replace(/\r/g, '').split('\n');
  const kept = [];
  let skipping = false;
  for (const line of lines) {
    // Pyodide's own eval frames are noise for the person reading the traceback.
    const isInternal = /^\s*File "\/lib\/python[\d.]*\.zip\//.test(line);
    if (isInternal) {
      skipping = true;
      continue;
    }
    if (skipping) {
      if (/^\s{4,}\S/.test(line) || /^\s*\.\.\.<\d+ lines>\.\.\.$/.test(line)) continue;
      skipping = false;
    }
    if (/^\s*\.\.\.<\d+ lines>\.\.\.$/.test(line)) continue;
    kept.push(line.replace(/^File "<exec>".*$/g, '').replace(/\/home\/pyide\//g, ''));
  }
  return kept.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

async function run({ id, files, mainFile, stdin }) {
  try {
    await ensure();
    syncFiles(files);
    stdinLines = String(stdin || '')
      .split('\n')
      .filter((l, i, arr) => !(i === arr.length - 1 && l === ''));

    const started = performance.now();
    const code = files?.[mainFile];
    if (typeof code !== 'string') throw new Error(`Cannot find ${mainFile} in this project.`);

    // Like `python path/to/main.py`: the script's own folder goes first on
    // sys.path, so sibling and package imports resolve.
    const mainDir = mainFile.includes('/') ? mainFile.slice(0, mainFile.lastIndexOf('/')) : '.';
    pyodide.runPython(`
import sys as _sys
_p = ${JSON.stringify(mainDir)}
if _p not in _sys.path:
    _sys.path.insert(0, _p)
`);

    await pyodide.runPythonAsync(code, { filename: mainFile });
    post({ type: 'result', id, ok: true, ms: Math.round(performance.now() - started) });
  } catch (err) {
    post({
      type: 'result',
      id,
      ok: false,
      error: formatError(err),
      ms: 0,
    });
  }
}

async function install({ id, packages }) {
  try {
    await ensure();
    const names = packages.map((p) => p.trim()).filter(Boolean);
    if (!names.length) throw new Error('No package name given.');

    const micropip = pyodide.pyimport('micropip');
    for (const name of names) {
      post({ type: 'out', stream: 'sys', text: `installing ${name}…` });
      try {
        await micropip.install(name, { keep_going: false });
      } catch (err) {
        // Pure-Python wheels go through micropip; anything else may still be
        // shipped inside Pyodide itself.
        await pyodide.loadPackage(name);
      }
      post({ type: 'out', stream: 'sys', text: `${name} ready` });
    }
    post({ type: 'installed', id, ok: true, packages: names });
  } catch (err) {
    post({ type: 'installed', id, ok: false, error: formatError(err) });
  }
}

self.onmessage = async (event) => {
  const msg = event.data || {};
  switch (msg.type) {
    case 'init':
      try {
        await ensure();
      } catch (err) {
        post({ type: 'status', state: 'error', detail: formatError(err) });
      }
      break;
    case 'run':
      await run(msg);
      break;
    case 'install':
      await install(msg);
      break;
    default:
      break;
  }
};
