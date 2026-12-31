import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import TopBar from './components/TopBar.jsx';
import Sidebar from './components/Sidebar.jsx';
import Tabs from './components/Tabs.jsx';
import Console from './components/Console.jsx';
import StatusBar from './components/StatusBar.jsx';
import Empty from './components/Empty.jsx';
import PackagesDrawer from './components/PackagesDrawer.jsx';
import Palette from './components/Palette.jsx';
import { GithubModal, SettingsModal, ConfirmDialog, TextPrompt } from './components/Dialogs.jsx';

import { createEditor } from './editor/cm.js';
import { PyRuntime } from './runtime/pyodideClient.js';
import * as local from './storage/local.js';
import { createProjectLock } from './storage/tabLock.js';
import { tabId } from './lib/tabId.js';
import { normalizePath, isValidPath, dirName } from './lib/paths.js';
import { parseTraceback, tracebackRows } from './lib/errors.js';
import { readZip } from './lib/zipread.js';
import { runShortcut, paletteShortcut } from './lib/platform.js';
import { STARTER_FILES, EMPTY_FILES, projectNameFromDate } from './state/starter.js';
import { filesFor } from './state/templates.js';
import { createGitHubSync, GitHubConflictError } from './github/github-sync.js';

const THEME_KEY = 'pyide:theme';
const WRAP_KEY = 'pyide:wrap';
const LAST_PROJECT_KEY = 'pyide:last-project';
const metaKey = (id) => `pyide:meta:${id}`;

const gh = createGitHubSync();

function readMeta(id) {
  try {
    return JSON.parse(localStorage.getItem(metaKey(id)) || '{}');
  } catch {
    return {};
  }
}

function writeMeta(id, patch) {
  try {
    localStorage.setItem(metaKey(id), JSON.stringify({ ...readMeta(id), ...patch }));
  } catch {
    /* storage full or blocked; the project itself still saves */
  }
}

function makeRecord({ id, name, files, github = null, createdAt, updatedAt }) {
  const first = Object.keys(files)[0] || null;
  return {
    id,
    name,
    files,
    openTabs: first ? [first] : [],
    activePath: first,
    github,
    createdAt: createdAt || Date.now(),
    updatedAt: updatedAt || Date.now(),
  };
}

function preferredPath(files, wanted) {
  if (wanted && files[wanted] !== undefined) return wanted;
  if (files['main.py'] !== undefined) return 'main.py';
  const py = Object.keys(files).find((p) => p.endsWith('.py'));
  return py || Object.keys(files)[0] || null;
}

function relative(then, now) {
  if (!then) return 'not saved yet';
  const s = Math.round((now - then) / 1000);
  if (s < 3) return 'saved just now';
  if (s < 60) return `saved ${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `saved ${m}m ago`;
  return `saved ${Math.round(m / 60)}h ago`;
}

function parseRepoInput(input) {
  const value = String(input || '').trim();
  if (!value) return null;
  const fromQuery = value.match(/[?&]repo=([^&\s]+)/);
  if (fromQuery) return parseRepoInput(decodeURIComponent(fromQuery[1]));
  const url = value.match(/github\.com\/([^/\s]+)\/([^/\s#?]+)/i);
  if (url) return { owner: url[1], name: url[2].replace(/\.git$/, '') };
  const pair = value.match(/^([\w.-]+)\/([\w.-]+)$/);
  if (pair) return { owner: pair[1], name: pair[2] };
  return null;
}

export default function App() {
  const [booted, setBooted] = useState(false);
  const [bootError, setBootError] = useState('');
  const [shareState, setShareState] = useState(() => {
    const repo = new URLSearchParams(location.search).get('repo');
    return repo ? { repo, loading: true, error: '' } : null;
  });
  const [storeInfo, setStoreInfo] = useState(null);
  const [doc, setDoc] = useState(null);
  const [dirty, setDirty] = useState(false);
  const [savedAt, setSavedAt] = useState(null);
  const [now, setNow] = useState(Date.now());
  const [storage, setStorage] = useState(null);
  const [modified, setModified] = useState(() => new Set());

  const [theme, setTheme] = useState(() => localStorage.getItem(THEME_KEY) || 'dark');
  const [wrap, setWrap] = useState(() => localStorage.getItem(WRAP_KEY) !== 'off');
  const [isMobile, setIsMobile] = useState(() => window.innerWidth <= 860);
  const [navOpen, setNavOpen] = useState(() => window.innerWidth > 860);

  const [runtimeState, setRuntimeState] = useState('idle');
  const [python, setPython] = useState(null);
  const [lines, setLines] = useState([]);
  const [problems, setProblems] = useState([]);
  const [consoleTab, setConsoleTab] = useState('console');
  const [elapsed, setElapsed] = useState('');
  const [cursor, setCursor] = useState({ line: 1, col: 1 });
  const [consoleHeight, setConsoleHeight] = useState(208);
  const [consoleCollapsed, setConsoleCollapsed] = useState(false);
  const [stdin, setStdin] = useState('');
  const [showStdin, setShowStdin] = useState(false);

  const [paletteOpen, setPaletteOpen] = useState(false);
  const [packagesOpen, setPackagesOpen] = useState(false);
  const [installed, setInstalled] = useState([]);
  const [packagesBusy, setPackagesBusy] = useState(false);
  const [githubOpen, setGithubOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [toasts, setToasts] = useState([]);

  const [account, setAccount] = useState(null);
  const [repos, setRepos] = useState([]);
  const [ghBusy, setGhBusy] = useState(false);
  const [ghResult, setGhResult] = useState(null);
  const [ghConflict, setGhConflict] = useState(null);

  const [pendingDelete, setPendingDelete] = useState(null);
  const [prompt, setPrompt] = useState(null);
  const [lockOwner, setLockOwner] = useState(null);

  const hostRef = useRef(null);
  const editorRef = useRef(null);
  const runtimeRef = useRef(null);
  const docRef = useRef(null);
  const activePathRef = useRef(null);
  const applyingRef = useRef(null);
  const lockRef = useRef(null);
  const skipSaveRef = useRef(null);
  const lineSeq = useRef(0);
  const runRef = useRef(() => {});
  const errorLineRef = useRef(null);
  const persistenceAskedRef = useRef(false);
  const importRef = useRef(null);

  docRef.current = doc;

  const toast = useCallback((text, kind = 'info') => {
    const id = `t_${Math.random().toString(36).slice(2, 8)}`;
    setToasts((prev) => [...prev.slice(-2), { id, text, kind }]);
    setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 4200);
  }, []);

  /* ---------------- output ---------------- */
  const append = useCallback((kind, text, jump = null) => {
    const raw = String(text ?? '');
    if (!raw) return;
    const parts = raw.split('\n');
    if (parts.length > 1 && parts[parts.length - 1] === '') parts.pop();
    setLines((prev) => {
      const next = prev.concat(parts.map((p) => ({ id: ++lineSeq.current, kind, text: p, jump })));
      return next.length > 600 ? next.slice(-600) : next;
    });
  }, []);

  /* ---------------- runtime ---------------- */
  useEffect(() => {
    const runtime = new PyRuntime({
      onStatus: ({ state, python: version }) => {
        setRuntimeState(state);
        if (version) setPython(version);
      },
      onOutput: ({ stream, text }) => append(stream === 'stderr' ? 'err' : 'out', text),
    });
    runtimeRef.current = runtime;
    return () => runtime.dispose();
  }, [append]);

  /* ---------------- boot ---------------- */
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const info = await local.init();
        if (!cancelled) setStoreInfo(info);

        const projects = await local.listProjects();
        if (cancelled) return;

        if (shareState) {
          // A share link decides which project opens; do not open a local one
          // underneath it, or a failed link silently shows someone else's work.
          setBooted(true);
          return;
        }

        let chosenId = projects[0]?.id;
        if (!projects.length) {
          const created = await local.createProject({ name: projectNameFromDate(), files: STARTER_FILES });
          chosenId = created.id;
        } else {
          const lastId = localStorage.getItem(LAST_PROJECT_KEY);
          chosenId = projects.find((p) => p.id === lastId)?.id || projects[0].id;
        }

        const record = await local.openProject(chosenId);
        if (cancelled || !record) return;
        const meta = readMeta(record.id);
        const first = preferredPath(record.files, meta.activePath);
        const full = {
          ...record,
          github: meta.github || null,
          openTabs: meta.openTabs?.length ? meta.openTabs.filter((p) => p in record.files) : first ? [first] : [],
          activePath: first,
        };
        skipSaveRef.current = full.id;
        setDoc(full);
        setSavedAt(Date.now());
        localStorage.setItem(LAST_PROJECT_KEY, full.id);

        const estimate = await local.estimate();
        setStorage({ usage: estimate?.usage || 0, quota: estimate?.quota || 0, persisted: info.persistenceState === 'granted' });
      } catch (err) {
        if (!cancelled) setBootError(err?.message || 'Local storage is unavailable in this browser.');
      } finally {
        if (!cancelled) setBooted(true);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem(THEME_KEY, theme);
  }, [theme]);

  useEffect(() => {
    localStorage.setItem(WRAP_KEY, wrap ? 'on' : 'off');
    editorRef.current?.setWrap(wrap);
  }, [wrap]);

  useEffect(() => {
    const onResize = () => {
      const narrow = window.innerWidth <= 860;
      setIsMobile(narrow);
      if (narrow) setNavOpen(false);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 10_000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (!booted) return;
    const id = setTimeout(() => runtimeRef.current?.warm(), 2500);
    return () => clearTimeout(id);
  }, [booted]);

  /* ---------------- editor ---------------- */
  const handleEditorChange = useCallback((text) => {
    if (applyingRef.current) return;
    const path = activePathRef.current;
    if (!path) return;
    setDoc((prev) => (prev ? { ...prev, files: { ...prev.files, [path]: text } } : prev));
    // Straight to the store: autosave() mirrors the text into the synchronous
    // localStorage journal, so a tab killed inside the debounce loses nothing.
    const projectId = docRef.current?.id;
    if (projectId) local.autosaveFile(projectId, path, text);
    setModified((prev) => {
      if (prev.has(path)) return prev;
      const next = new Set(prev);
      next.add(path);
      return next;
    });
  }, []);

  useEffect(() => {
    if (!hostRef.current || editorRef.current) return;
    editorRef.current = createEditor({
      parent: hostRef.current,
      doc: '',
      onChange: handleEditorChange,
      onRun: () => runRef.current?.(),
      onCursor: setCursor,
    });
    editorRef.current.setWrap(localStorage.getItem(WRAP_KEY) !== 'off');
    return () => {
      editorRef.current?.destroy();
      editorRef.current = null;
    };
  }, [handleEditorChange]);

  useEffect(() => {
    const path = doc?.activePath || null;
    activePathRef.current = path;
    if (!editorRef.current || !path) return;
    const content = doc?.files?.[path] ?? '';
    if (editorRef.current.getDoc() === content) return;
    applyingRef.current = true;
    editorRef.current.setDoc(content);
    applyingRef.current = false;
    editorRef.current.focus();
  }, [doc?.activePath, doc?.id]);

  useEffect(() => {
    editorRef.current?.setReadOnly(Boolean(lockOwner));
  }, [lockOwner, doc?.id]);

  useEffect(() => {
    const failing = errorLineRef.current;
    const editor = editorRef.current;
    if (!editor) return;
    if (failing && doc?.activePath === failing.file) editor.setErrorLine(failing.line);
    else editor.setErrorLine(null);
  }, [doc?.activePath, problems]);

  /* ---------------- autosave ---------------- */
  useEffect(() => {
    if (!doc || !booted) return;
    if (skipSaveRef.current === doc.id) {
      skipSaveRef.current = null;
      return;
    }
    setDirty(true);
    const timer = setTimeout(async () => {
      if (lockRef.current?.isBlocked?.()) return;
      try {
        await local.saveProject(doc);
        writeMeta(doc.id, {
          github: doc.github || null,
          openTabs: doc.openTabs,
          activePath: doc.activePath,
        });
        localStorage.setItem(LAST_PROJECT_KEY, doc.id);
        setSavedAt(Date.now());
        setDirty(false);
      } catch (err) {
        if (err?.code === 'quota') {
          toast('This browser is out of space for the project. Export a zip or push to GitHub.', 'error');
        } else {
          toast(`Could not save locally: ${err.message}`, 'error');
        }
      }
    }, 450);
    return () => clearTimeout(timer);
  }, [doc, booted, toast]);

  /* ---------------- flush the journal when the page goes away ---------------- */
  useEffect(() => {
    const flush = () => {
      local.flushJournal();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    window.addEventListener('pagehide', flush);
    window.addEventListener('beforeunload', flush);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('pagehide', flush);
      window.removeEventListener('beforeunload', flush);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  /* ---------------- one editor per project ---------------- */
  useEffect(() => {
    if (!doc?.id) return;
    const lock = createProjectLock({
      projectId: doc.id,
      tabId,
      onConflict: () => {
        setLockOwner(true);
        toast('This project is open in another tab. Editing is paused here.', 'error');
      },
      onCleared: () => setLockOwner(null),
    });
    lockRef.current = lock;
    lock.start();
    return () => {
      lock.stop();
      lockRef.current = null;
    };
  }, [doc?.id, toast]);

  /* ---------------- persistence is asked for on a gesture, once ---------------- */
  const askPersistence = useCallback(() => {
    if (persistenceAskedRef.current) return;
    persistenceAskedRef.current = true;
    local.requestPersistence().then((result) => {
      setStorage((prev) => ({ ...(prev || {}), persisted: Boolean(result?.granted) }));
    });
  }, []);

  /* ---------------- running ---------------- */
  const run = useCallback(async () => {
    const current = docRef.current;
    if (!current) return;
    if (!current.activePath || !(current.activePath in current.files)) {
      toast('Open a file first.', 'error');
      return;
    }
    if (lockOwner) {
      toast('This tab is read-only right now.', 'error');
      return;
    }
    if (runtimeRef.current?.state === 'running') return;

    askPersistence();
    setConsoleCollapsed(false);
    setConsoleTab('console');
    setElapsed('');
    append('cmd', `python ${current.activePath}`);

    try {
      const result = await runtimeRef.current.run({
        files: current.files,
        mainFile: current.activePath,
        stdin,
      });
      setElapsed(result.ok ? `${(result.ms / 1000).toFixed(2)}s` : '');
      if (result.ok) {
        setProblems([]);
        errorLineRef.current = null;
        editorRef.current?.setErrorLine(null);
        append('ok', `✓ finished in ${(result.ms / 1000).toFixed(2)}s`);
      } else {
        const parsed = parseTraceback(result.error || 'run failed');
        // One run that raises once is one problem, marked where it actually broke.
        const failing = parsed.failing;
        const list = failing
          ? [{ file: failing.file, line: failing.line, fn: failing.fn, message: parsed.summary || 'error' }]
          : [{ file: current.activePath, line: 0, fn: '', message: parsed.summary || 'run failed' }];
        setProblems(list.filter((p) => p.file));
        errorLineRef.current = parsed.failing ? { file: parsed.failing.file, line: parsed.failing.line } : null;
        if (parsed.failing && current.activePath === parsed.failing.file) {
          editorRef.current?.setErrorLine(parsed.failing.line);
        }

        if (parsed.isTraceback) {
          for (const row of tracebackRows(result.error)) {
            const match = row.text.match(/File "([^"]+)", line (\d+)/);
            append(
              row.kind,
              row.text,
              match ? { file: match[1].replace(/^\/home\/pyide\//, ''), line: Number(match[2]) } : null,
            );
          }
        } else {
          append('err', parsed.summary || result.error || 'run failed');
        }
      }
    } catch (err) {
      if (err?.message !== 'stopped') append('err', err?.message || 'run failed');
    }
  }, [append, askPersistence, lockOwner, stdin, toast]);

  useEffect(() => {
    runRef.current = run;
  }, [run]);

  const stop = useCallback(() => {
    runtimeRef.current?.stop();
    append('dim', 'stopped');
  }, [append]);

  const install = useCallback(
    async (name) => {
      setPackagesBusy(true);
      setConsoleCollapsed(false);
      setConsoleTab('console');
      append('cmd', `pip install ${name}`);
      try {
        const result = await runtimeRef.current.install([name]);
        if (result.ok) {
          setInstalled((prev) => (prev.includes(name) ? prev : [...prev, name]));
          append('ok', `✓ ${name} installed`);
        } else {
          append('err', result.error || `could not install ${name}`);
        }
      } catch (err) {
        append('err', err?.message || `could not install ${name}`);
      } finally {
        setPackagesBusy(false);
      }
    },
    [append],
  );

  /* ---------------- projects ---------------- */
  const openRecord = useCallback((record, meta = {}) => {
    const first = preferredPath(record.files, meta.activePath);
    const full = {
      ...record,
      github: meta.github || null,
      openTabs: meta.openTabs?.length ? meta.openTabs.filter((p) => p in record.files) : first ? [first] : [],
      activePath: first,
    };
    skipSaveRef.current = full.id;
    setDoc(full);
    setSavedAt(Date.now());
    setDirty(false);
    setModified(new Set());
    setLines([]);
    setProblems([]);
    setElapsed('');
    setLockOwner(null);
    setGhResult(null);
    errorLineRef.current = null;
    localStorage.setItem(LAST_PROJECT_KEY, full.id);
    if (editorRef.current && first) {
      applyingRef.current = true;
      editorRef.current.setDoc(record.files[first] ?? '');
      applyingRef.current = false;
    }
  }, []);

  const newProject = useCallback(() => {
    setPrompt({
      title: 'new project',
      label: 'project name',
      initial: projectNameFromDate(),
      submitLabel: 'create',
      onSubmit: async (name) => {
        const created = await local.createProject({ name, files: EMPTY_FILES });
        openRecord(makeRecord(created));
        toast('New project created', 'ok');
      },
    });
  }, [openRecord, toast]);

  const newFilePrompt = useCallback(() => {
    setPrompt({
      title: 'new file',
      label: 'file path',
      initial: 'main.py',
      submitLabel: 'create',
      onSubmit: (path) => createFileRef.current(path),
    });
  }, []);

  const loadTemplate = useCallback(
    async (templateId) => {
      const created = await local.createProject({
        name: `${projectNameFromDate()}-${templateId}`,
        files: filesFor(templateId),
      });
      openRecord(makeRecord(created));
      toast('Template loaded', 'ok');
    },
    [openRecord, toast],
  );

  /* ---------------- files ---------------- */
  const openFile = useCallback((path) => {
    setDoc((prev) =>
      prev
        ? {
            ...prev,
            activePath: path,
            openTabs: prev.openTabs.includes(path) ? prev.openTabs : [...prev.openTabs, path],
          }
        : prev,
    );
    if (window.innerWidth <= 860) setNavOpen(false);
  }, []);

  const closeTab = useCallback((path) => {
    setDoc((prev) => {
      if (!prev) return prev;
      const openTabs = prev.openTabs.filter((p) => p !== path);
      const activePath = prev.activePath === path ? openTabs[openTabs.length - 1] || null : prev.activePath;
      return { ...prev, openTabs, activePath };
    });
  }, []);

  const createFile = useCallback(
    (rawPath) => {
      const path = normalizePath(rawPath);
      if (!isValidPath(path)) {
        toast('That file name will not work. Try helpers.py', 'error');
        return;
      }
      setDoc((prev) =>
        prev
          ? {
              ...prev,
              files: { ...prev.files, [path]: prev.files[path] ?? '' },
              openTabs: prev.openTabs.includes(path) ? prev.openTabs : [...prev.openTabs, path],
              activePath: path,
            }
          : prev,
      );
    },
    [toast],
  );

  const createFileRef = useRef(createFile);
  createFileRef.current = createFile;

  const confirmDelete = useCallback(() => {
    const path = pendingDelete;
    if (!path) return;
    setDoc((prev) => {
      if (!prev) return prev;
      const files = { ...prev.files };
      delete files[path];
      const openTabs = prev.openTabs.filter((p) => p !== path);
      const activePath = prev.activePath === path ? openTabs[openTabs.length - 1] || null : prev.activePath;
      return { ...prev, files, openTabs, activePath };
    });
    toast(`Deleted ${path}`, 'ok');
  }, [pendingDelete, toast]);

  const renameFile = useCallback(
    (path, newName) => {
      const dir = dirName(path);
      const next = normalizePath(dir ? `${dir}/${newName}` : newName);
      if (!isValidPath(next)) {
        toast('That name will not work.', 'error');
        return;
      }
      if (next === path) return;
      setDoc((prev) => {
        if (!prev) return prev;
        const files = {};
        for (const [key, value] of Object.entries(prev.files)) files[key === path ? next : key] = value;
        return {
          ...prev,
          files,
          openTabs: prev.openTabs.map((p) => (p === path ? next : p)),
          activePath: prev.activePath === path ? next : prev.activePath,
        };
      });
    },
    [toast],
  );

  /* ---------------- github ---------------- */
  const refreshRepos = useCallback(async () => {
    if (!gh.auth.hasToken()) return [];
    const list = await gh.repos.list({ perPage: 50, sort: 'updated' });
    setRepos(list);
    return list;
  }, []);

  const connect = useCallback(
    async (token) => {
      setGhBusy(true);
      try {
        gh.auth.setToken(token);
        const me = await gh.auth.verify();
        setAccount({ login: me.login, name: me.name, avatarUrl: me.avatarUrl, scopes: me.scopes });
        toast(`Connected as @${me.login}`, 'ok');
        askPersistence();
        refreshRepos().catch(() => {});
        return me;
      } catch (err) {
        gh.auth.clearToken();
        throw err;
      } finally {
        setGhBusy(false);
      }
    },
    [askPersistence, refreshRepos, toast],
  );

  const disconnect = useCallback(() => {
    gh.auth.clearToken();
    setAccount(null);
    setRepos([]);
    setGhResult(null);
    toast('GitHub disconnected', 'ok');
  }, [toast]);

  const push = useCallback(
    async ({ owner, repoName, isPrivate, message, existing }) => {
      const current = docRef.current;
      if (!current) throw new Error('Nothing to push yet.');
      if (!gh.auth.hasToken()) throw new Error('Connect GitHub first.');

      const targetOwner = owner || current.github?.owner || account?.login;
      if (!targetOwner) throw new Error('Connect GitHub first.');

      setGhBusy(true);
      setGhConflict(null);
      try {
        let repo;
        if (existing) {
          repo = await gh.repos.get(targetOwner, repoName);
          if (!repo) throw new Error('GitHub could not find that repository.');
        } else {
          const ensured = await gh.repos.ensure(targetOwner, repoName, {
            private: isPrivate,
            description: `${current.name} — a Python project from pyide`,
            create: true,
            autoInit: false,
          });
          repo = ensured.repo;
        }

        const branch = repo.defaultBranch || 'main';
        const state = gh.state.get(targetOwner, repo.name, branch);
        // First push to a repo that already has commits: base on its head instead
        // of pretending the repo is empty, which would look like a conflict.
        const head = state?.commitSha ? null : await gh.sync.head(targetOwner, repo.name, branch);
        const baseSha = state?.commitSha || head || undefined;

        const result = await gh.pushProject({
          owner: targetOwner,
          name: repo.name,
          branch,
          files: current.files,
          message: message || `save ${current.name}`,
          baseSha,
          onWorkflowError: 'skip',
          author: account?.login
            ? { name: account.name || account.login, email: `${account.login}@users.noreply.github.com` }
            : undefined,
        });

        const links = gh.repos.shareLinks(targetOwner, repo.name, {
          ideBaseUrl: `${location.origin}${location.pathname}`,
          hasPages: repo.hasPages,
          pagesUrl: repo.pagesUrl,
        });

        setGhResult({ links, push: result });
        setDoc((prev) => (prev ? { ...prev, github: { owner: targetOwner, repo: repo.name, branch, url: links.repoUrl } } : prev));
        writeMeta(current.id, { github: { owner: targetOwner, repo: repo.name, branch, url: links.repoUrl } });
        setModified(new Set());
        refreshRepos().catch(() => {});
        toast(result.noop ? 'Nothing changed on GitHub' : `Pushed to ${targetOwner}/${repo.name}`, 'ok');
        return result;
      } catch (err) {
        if (err instanceof GitHubConflictError || err?.name === 'GitHubConflictError') {
          setGhConflict({ changedPaths: err.changedPaths || [], remoteSha: err.remoteSha });
        }
        throw err;
      } finally {
        setGhBusy(false);
      }
    },
    [account, refreshRepos, toast],
  );

  const pull = useCallback(
    async (input) => {
      const parsed = parseRepoInput(input);
      if (!parsed) throw new Error('Paste owner/repo, a GitHub URL, or a share link.');

      setGhBusy(true);
      try {
        let branch;
        try {
          const repo = await gh.repos.get(parsed.owner, parsed.name);
          branch = repo?.defaultBranch;
        } catch (err) {
          if (err?.status === 404 || err?.name === 'GitHubNotFoundError') {
            const missing = new Error(
              'That repository does not exist, or it is private. A share link only opens public repositories.',
            );
            missing.name = 'GitHubNotFoundError';
            missing.status = 404;
            throw missing;
          }
          throw err;
        }

        const pulled = await gh.pullProject({ owner: parsed.owner, name: parsed.name, branch });
        if (!pulled.files.length) throw new Error('That repository opened, but it has no text files to show.');

        const files = {};
        for (const file of pulled.files) files[file.path] = file.text;

        const created = await local.createProject({ name: parsed.name, files });
        const meta = {
          github: {
            owner: parsed.owner,
            repo: parsed.name,
            branch: pulled.branch,
            url: `https://github.com/${parsed.owner}/${parsed.name}`,
          },
        };
        openRecord(makeRecord(created), meta);
        writeMeta(created.id, meta);
        setGithubOpen(false);
        toast(`Opened ${pulled.files.length} files from ${parsed.owner}/${parsed.name}`, 'ok');
        return pulled;
      } finally {
        setGhBusy(false);
      }
    },
    [openRecord, toast],
  );

  const overwrite = useCallback(async () => {
    const current = docRef.current;
    const target = current?.github;
    if (!target) throw new Error('Push once before overwriting.');
    setGhBusy(true);
    try {
      const result = await gh.pushProject({
        owner: target.owner,
        name: target.repo,
        branch: target.branch || 'main',
        files: current.files,
        message: `overwrite from pyide — ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`,
        onConflict: 'overwrite',
        onWorkflowError: 'skip',
      });
      setGhConflict(null);
      setModified(new Set());
      toast('Overwrote the remote', 'ok');
      return result;
    } finally {
      setGhBusy(false);
    }
  }, [toast]);

  const share = useCallback(async () => {
    const current = docRef.current;
    if (current?.github?.owner) {
      const links = gh.repos.shareLinks(current.github.owner, current.github.repo, {
        ideBaseUrl: `${location.origin}${location.pathname}`,
        hasPages: false,
        pagesUrl: null,
      });
      try {
        await navigator.clipboard.writeText(links.ideUrl);
        toast('Share link copied', 'ok');
      } catch {
        toast(links.ideUrl, 'ok');
      }
      return links;
    }
    setGithubOpen(true);
    return null;
  }, [toast]);

  const exportZip = useCallback(async () => {
    const current = docRef.current;
    if (!current) return;
    try {
      const { blob, filename } = await local.exportZip(current.id);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename || `${current.name}.zip`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      toast('Zip downloaded', 'ok');
    } catch (err) {
      toast(err.message || 'Could not build the zip', 'error');
    }
  }, [toast]);

  const importFile = useCallback(
    async (file) => {
      if (!file) return;
      try {
        const base = file.name.replace(/\.(zip|json)$/i, '');
        if (/\.json$/i.test(file.name)) {
          const data = JSON.parse(await file.text());
          const imported = await local.importJson(data, { name: base || 'imported' });
          const record = await local.openProject(imported.id);
          openRecord(makeRecord(record));
        } else {
          const files = await readZip(await file.arrayBuffer());
          if (!Object.keys(files).some((path) => path.endsWith('.py'))) {
            throw new Error('That zip has no .py files in it, so there is nothing to run. Nothing was imported.');
          }
          const created = await local.createProject({ name: base || 'imported', files });
          openRecord(makeRecord(created));
        }
        toast('Project imported', 'ok');
      } catch (err) {
        toast(err?.message || 'That file could not be imported', 'error');
      }
    },
    [openRecord, toast],
  );

  /* share links: the link owns what opens, and a failure says so */
  useEffect(() => {
    if (!booted || !shareState || !shareState.loading) return;
    let cancelled = false;
    (async () => {
      try {
        await pull(shareState.repo);
        if (!cancelled) setShareState(null);
      } catch (err) {
        if (cancelled) return;
        const notFound = err?.name === 'GitHubNotFoundError' || err?.status === 404;
        setShareState({
          repo: shareState.repo,
          loading: false,
          error: notFound
            ? 'That repository does not exist, or it is private. A share link only opens public repositories.'
            : err?.message || 'That link could not be opened.',
        });
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [booted, shareState?.repo, shareState?.loading]);

  /* reconnect with a stored token */
  useEffect(() => {
    if (!gh.auth.hasToken()) return;
    let cancelled = false;
    gh.auth
      .verify()
      .then((me) => {
        if (cancelled) return;
        setAccount({ login: me.login, name: me.name, avatarUrl: me.avatarUrl, scopes: me.scopes });
        refreshRepos().catch(() => {});
      })
      .catch(() => {
        if (!cancelled) gh.auth.clearToken();
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---------------- shortcuts ---------------- */
  useEffect(() => {
    const onKeyDown = (event) => {
      const mod = event.metaKey || event.ctrlKey;
      const target = event.target;
      const inEditor = target?.closest?.('.cm-editor');
      const inField = target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA' || target?.isContentEditable;

      if (mod && event.key === 'Enter') {
        if (inEditor) return;
        event.preventDefault();
        runRef.current?.();
        return;
      }
      if (mod && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setPaletteOpen((v) => !v);
        return;
      }
      if (mod && event.key.toLowerCase() === 'b') {
        if (inField) return;
        event.preventDefault();
        setNavOpen((v) => !v);
        return;
      }
      if (mod && event.key.toLowerCase() === 's') {
        event.preventDefault();
        if (docRef.current) {
          local.saveProject(docRef.current).then(() => {
            setSavedAt(Date.now());
            setDirty(false);
            toast('Saved locally', 'ok');
          });
        }
        return;
      }
      if (mod && event.key.toLowerCase() === 'n') {
        if (inField) return;
        event.preventDefault();
        newFilePrompt();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [newFilePrompt, toast]);

  /* ---------------- palette ---------------- */
  const commands = useMemo(
    () => [
      { id: 'run', label: 'run the active file', hint: runShortcut, run: () => runRef.current?.() },
      { id: 'new-file', label: 'new file', hint: '⌘N', run: newFilePrompt },
      { id: 'new-project', label: 'new project', run: newProject },
      { id: 'template-hello', label: 'template: hello world', run: () => loadTemplate('hello') },
      { id: 'template-numpy', label: 'template: numpy playground', run: () => loadTemplate('numpy') },
      { id: 'template-dsa', label: 'template: dsa scratchpad', run: () => loadTemplate('dsa') },
      { id: 'packages', label: 'packages', run: () => setPackagesOpen(true) },
      { id: 'github', label: 'github: push or open', run: () => setGithubOpen(true) },
      { id: 'share', label: 'copy a share link', run: () => share() },
      { id: 'export', label: 'download a zip of this project', run: () => exportZip() },
      { id: 'import', label: 'import a project from a zip or json', run: () => importRef.current?.click() },
      { id: 'wrap', label: `soft wrap: turn ${wrap ? 'off' : 'on'}`, run: () => setWrap((v) => !v) },
      { id: 'clear', label: 'clear output', run: () => { setLines([]); setProblems([]); setElapsed(''); } },
      { id: 'theme', label: `switch to ${theme === 'dark' ? 'light' : 'dark'} theme`, run: () => setTheme((t) => (t === 'dark' ? 'light' : 'dark')) },
      { id: 'settings', label: 'settings', run: () => setSettingsOpen(true) },
    ],
    [exportZip, loadTemplate, newFilePrompt, newProject, share, theme, wrap],
  );

  /* ---------------- derived ---------------- */
  const files = doc?.files || {};
  const openTabs = doc?.openTabs || [];
  const activePath = doc?.activePath || null;
  const hasFiles = Object.keys(files).length > 0;
  const dirtyPaths = dirty && activePath ? new Set([activePath]) : new Set();
  const modifiedPaths = doc?.github ? modified : new Set();
  const sizeLabel = useMemo(() => {
    const bytes = Object.values(files).reduce((sum, content) => sum + new Blob([content ?? '']).size, 0);
    return bytes > 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${bytes} B`;
  }, [files]);
  const memoryMode = storeInfo?.mode === 'memory';

  if (bootError) {
    return (
      <div className="app">
        <div className="empty">
          <div className="empty-in">
            <div className="spark">✦ ✦</div>
            <h2>storage is blocked</h2>
            <p>
              This browser is not letting the page keep files. Private windows and some locked-down profiles do that.
              Try a normal window.
            </p>
            <div className="callout warn">{bootError}</div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="app">
      <TopBar
        project={doc}
        account={account}
        runtimeState={runtimeState}
        packagesOpen={packagesOpen}
        onRun={run}
        onStop={stop}
        onToggleNav={() => setNavOpen((v) => !v)}
        onPackages={() => setPackagesOpen((v) => !v)}
        onGithub={() => setGithubOpen(true)}
        onShare={share}
        onRename={(name) => setDoc((prev) => (prev ? { ...prev, name } : prev))}
        onAvatar={() => setGithubOpen(true)}
        runShortcut={runShortcut}
      />

      <div className="main" data-nav={navOpen ? 'open' : 'closed'}>
        <Sidebar
          files={files}
          activePath={activePath}
          modifiedPaths={modifiedPaths}
          onOpen={openFile}
          onCreate={createFile}
          onDelete={setPendingDelete}
          onRename={renameFile}
          onNewProject={newProject}
          onBackup={() => setGithubOpen(true)}
          savedLabel={dirty ? 'saving…' : 'saved locally'}
          sizeLabel={sizeLabel}
          linkedRepo={doc?.github ? `${doc.github.owner}/${doc.github.repo}` : null}
          onCloseMobile={() => setNavOpen(false)}
          onImport={() => importRef.current?.click()}
        />
        {isMobile && navOpen ? <div className="scrim" onClick={() => setNavOpen(false)} /> : null}

        <section className="work">
          <Tabs
            tabs={openTabs}
            activePath={activePath}
            dirtyPaths={dirtyPaths}
            onSelect={openFile}
            onClose={closeTab}
            onAdd={newFilePrompt}
            wrap={wrap}
            onToggleWrap={() => setWrap((v) => !v)}
          />

          <div className="stage">
            {lockOwner ? (
              <div className="lockbar" style={{ position: 'absolute', top: 0, left: 0, right: 0, zIndex: 6 }}>
                <span>open in another tab. this one is read-only so the two cannot overwrite each other.</span>
                <button
                  className="btn sm"
                  onClick={() => {
                    lockRef.current?.claim();
                    setLockOwner(null);
                  }}
                >
                  take over here
                </button>
              </div>
            ) : null}

            <div className="editor-wrap" style={{ display: activePath ? 'block' : 'none' }}>
              <div ref={hostRef} style={{ height: '100%' }} />
            </div>

            {!activePath && shareState ? (
              <div className="empty">
                <div className="empty-in">
                  <div className="spark">↗</div>
                  <h2>{shareState.loading ? 'opening the shared project' : 'that link did not open'}</h2>
                  <p style={{ wordBreak: 'break-word' }}>
                    {shareState.loading ? shareState.repo : shareState.error}
                  </p>
                  {!shareState.loading ? (
                    <div className="empty-acts">
                      <button
                        className="btn-solid"
                        onClick={() => setShareState({ ...shareState, loading: true, error: '' })}
                      >
                        try again
                      </button>
                      <button
                        className="btn-line"
                        onClick={() => {
                          history.replaceState({}, '', location.pathname);
                          setShareState(null);
                          location.reload();
                        }}
                      >
                        start a local project
                      </button>
                    </div>
                  ) : null}
                </div>
              </div>
            ) : null}

            {!activePath && !shareState ? (
              <Empty
                hasFiles={hasFiles}
                files={files}
                onOpen={openFile}
                onNewFile={newFilePrompt}
                onGithub={() => setGithubOpen(true)}
                onTemplate={loadTemplate}
              />
            ) : null}

            <Console
              lines={lines}
              problems={problems}
              tab={consoleTab}
              setTab={setConsoleTab}
              elapsed={elapsed}
              running={runtimeState === 'running'}
              onClear={() => {
                setLines([]);
                setProblems([]);
                setElapsed('');
                errorLineRef.current = null;
                editorRef.current?.setErrorLine(null);
              }}
              collapsed={consoleCollapsed}
              onToggleCollapse={() => setConsoleCollapsed((v) => !v)}
              height={consoleHeight}
              setHeight={setConsoleHeight}
              stdin={stdin}
              setStdin={setStdin}
              showStdin={showStdin}
              setShowStdin={setShowStdin}
              onInstall={install}
              onJump={(problem) => {
                if (!problem.file) return;
                openFile(problem.file);
                errorLineRef.current = { file: problem.file, line: problem.line };
                setTimeout(() => {
                  editorRef.current?.setErrorLine(problem.line);
                  editorRef.current?.jumpTo(problem.line);
                }, 40);
              }}
              runtimeState={runtimeState}
            />
          </div>
        </section>
      </div>

      <input
        ref={importRef}
        type="file"
        accept=".zip,.json"
        style={{ display: 'none' }}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          importFile(file);
        }}
      />

      <StatusBar
        runtimeState={runtimeState}
        python={python}
        savedLabel={dirty ? 'saving…' : memoryMode ? 'memory only' : relative(savedAt, now)}
        cursor={cursor}
        activePath={activePath}
        modifiedCount={modifiedPaths.size}
        storage={storage}
      />

      {packagesOpen ? (
        <PackagesDrawer
          installed={installed}
          onInstall={install}
          onClose={() => setPackagesOpen(false)}
          busy={packagesBusy}
        />
      ) : null}

      <Palette open={paletteOpen} commands={commands} onClose={() => setPaletteOpen(false)} />

      <GithubModal
        open={githubOpen}
        onClose={() => {
          setGithubOpen(false);
          setGhConflict(null);
        }}
        project={doc}
        account={account}
        repos={repos}
        onRefreshRepos={refreshRepos}
        busy={ghBusy}
        onConnect={connect}
        onDisconnect={disconnect}
        onPush={push}
        onPull={pull}
        result={ghResult}
        conflict={ghConflict}
        onOverwrite={overwrite}
        deviceFlowAvailable={gh.auth.deviceFlowAvailable()}
      />

      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        theme={theme}
        setTheme={setTheme}
        storage={storage}
        runtimeState={runtimeState}
        python={python}
        onWarm={() => runtimeRef.current?.warm()}
        onClearAll={() => setPendingDelete('__all__')}
        onExport={exportZip}
        memoryMode={memoryMode}
      />

      <ConfirmDialog
        open={Boolean(pendingDelete)}
        title={pendingDelete === '__all__' ? 'clear all local data?' : `delete ${pendingDelete}?`}
        message={
          pendingDelete === '__all__'
            ? 'Every project saved in this browser is removed. Anything you pushed to GitHub stays there.'
            : 'The file goes out of this project. If it is already on GitHub, the next push removes it there too. Your other files are untouched.'
        }
        confirmLabel="delete"
        note={pendingDelete === '__all__' ? 'projects in this browser only' : 'this project only'}
        onConfirm={async () => {
          if (pendingDelete === '__all__') {
            await local.clearAll();
            const created = await local.createProject({ name: projectNameFromDate(), files: STARTER_FILES });
            openRecord(makeRecord(created));
            toast('Local data cleared', 'ok');
          } else {
            confirmDelete();
          }
        }}
        onClose={() => setPendingDelete(null)}
      />

      <TextPrompt
        open={Boolean(prompt)}
        title={prompt?.title || ''}
        label={prompt?.label || 'name'}
        initial={prompt?.initial || ''}
        placeholder={prompt?.initial || ''}
        submitLabel={prompt?.submitLabel || 'create'}
        onSubmit={(value) => prompt?.onSubmit?.(value)}
        onClose={() => setPrompt(null)}
      />

      <div className="toasts">
        {toasts.map((t) => (
          <div key={t.id} className="toast" data-kind={t.kind}>
            {t.kind === 'ok' ? '✓' : t.kind === 'error' ? '!' : '·'} {t.text}
          </div>
        ))}
      </div>
    </div>
  );
}
