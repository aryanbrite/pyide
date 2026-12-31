import { useEffect, useRef, useState } from 'react';
import { extOf, baseName } from '../lib/paths.js';

const DOT_CLASS = {
  py: 'py',
  md: 'md',
  toml: 'toml',
  txt: 'txt',
  json: 'json',
  csv: 'txt',
  yml: 'toml',
  yaml: 'toml',
  cfg: 'toml',
  ini: 'toml',
};

/** Build one nested tree from the flat path list: no duplicate rows, no slashes in names. */
function buildTree(paths) {
  const root = { dirs: new Map(), files: [] };
  for (const path of paths) {
    const parts = path.split('/').filter(Boolean);
    if (!parts.length) continue;
    let node = root;
    for (let i = 0; i < parts.length - 1; i += 1) {
      const name = parts[i];
      if (!node.dirs.has(name)) node.dirs.set(name, { dirs: new Map(), files: [] });
      node = node.dirs.get(name);
    }
    node.files.push({ path, name: parts[parts.length - 1] });
  }
  return root;
}

function FileRow({ path, depth, active, modified, onOpen, onDelete, onRename }) {
  const [renaming, setRenaming] = useState(false);
  const [value, setValue] = useState(baseName(path));
  const inputRef = useRef(null);

  useEffect(() => {
    if (renaming) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [renaming]);

  return (
    <div
      className={`row d${Math.min(depth + 1, 3)}${active ? ' active' : ''}`}
      onClick={() => !renaming && onOpen(path)}
      onDoubleClick={() => setRenaming(true)}
      title={path}
      role="treeitem"
      aria-selected={active}
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') onOpen(path);
        if (e.key === 'F2') setRenaming(true);
      }}
    >
      <span className={`dot ${DOT_CLASS[extOf(path)] || 'txt'}`} />
      {renaming ? (
        <input
          ref={inputRef}
          value={value}
          onClick={(e) => e.stopPropagation()}
          onChange={(e) => setValue(e.target.value)}
          onBlur={() => setRenaming(false)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter') {
              const next = value.trim();
              if (next) onRename(path, next);
              setRenaming(false);
            }
            if (e.key === 'Escape') setRenaming(false);
          }}
        />
      ) : (
        <>
          <span className="name">{baseName(path)}</span>
          {modified ? <span className="tag">M</span> : null}
          <button
            className="row-btn rename"
            title={`Rename ${baseName(path)}`}
            aria-label={`Rename ${baseName(path)}`}
            onClick={(e) => {
              e.stopPropagation();
              setRenaming(true);
            }}
          >
            ✎
          </button>
          <button
            className="row-btn del"
            title={`Delete ${baseName(path)}`}
            aria-label={`Delete ${baseName(path)}`}
            onClick={(e) => {
              e.stopPropagation();
              onDelete(path);
            }}
          >
            ×
          </button>
        </>
      )}
    </div>
  );
}

function DirRows({ node, prefix, depth, closed, toggle, children }) {
  const dirs = [...node.dirs.entries()].sort(([a], [b]) => a.localeCompare(b));
  const files = [...node.files].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

  return (
    <>
      {dirs.map(([name, child]) => {
        const path = prefix ? `${prefix}/${name}` : name;
        const isClosed = closed.has(path);
        return (
          <div key={path}>
            <div
              className={`row dir d${Math.min(depth + 1, 3)}${isClosed ? '' : ' open'}`}
              onClick={() => toggle(path)}
              role="treeitem"
              tabIndex={0}
              onKeyDown={(e) => e.key === 'Enter' && toggle(path)}
            >
              <span className="chev">▶</span>
              <span className="name">{name}</span>
            </div>
            {!isClosed ? (
              <DirRows node={child} prefix={path} depth={depth + 1} closed={closed} toggle={toggle}>
                {children}
              </DirRows>
            ) : null}
          </div>
        );
      })}
      {files.map((file) => children(file.path, depth))}
    </>
  );
}

export default function Sidebar({
  files,
  activePath,
  modifiedPaths,
  onOpen,
  onCreate,
  onDelete,
  onRename,
  onNewProject,
  onBackup,
  savedLabel,
  sizeLabel,
  linkedRepo,
  onCloseMobile,
  onImport,
}) {
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState('');
  const [closed, setClosed] = useState(new Set());
  const inputRef = useRef(null);

  useEffect(() => {
    if (creating) inputRef.current?.focus();
  }, [creating]);

  const paths = Object.keys(files || {}).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const tree = buildTree(paths);

  const submit = () => {
    const path = draft.trim();
    setCreating(false);
    setDraft('');
    if (path) onCreate(path);
  };

  const toggle = (dir) =>
    setClosed((prev) => {
      const next = new Set(prev);
      if (next.has(dir)) next.delete(dir);
      else next.add(dir);
      return next;
    });

  const renderFile = (path, depth) => (
    <FileRow
      key={path}
      path={path}
      depth={depth}
      active={path === activePath}
      modified={modifiedPaths.has(path)}
      onOpen={onOpen}
      onDelete={onDelete}
      onRename={onRename}
    />
  );

  return (
    <aside className="sidebar" aria-label="Project files">
      <div className="sb-head">
        files
        <span className="acts">
          <button title="new file" onClick={() => setCreating(true)}>+</button>
          <button title="new project" onClick={onNewProject}>▤</button>
          <button className="sb-close" title="close files" onClick={onCloseMobile}>×</button>
        </span>
      </div>

      <div className="tree" role="tree">
        {creating ? (
          <div className="row d1">
            <span className="dot txt" />
            <input
              ref={inputRef}
              value={draft}
              placeholder="lib/helpers.py"
              onChange={(e) => setDraft(e.target.value)}
              onBlur={submit}
              onKeyDown={(e) => {
                if (e.key === 'Enter') submit();
                if (e.key === 'Escape') {
                  setCreating(false);
                  setDraft('');
                }
              }}
            />
          </div>
        ) : null}

        {paths.length === 0 && !creating ? <div className="tree-empty">no files yet</div> : null}

        <DirRows node={tree} prefix="" depth={0} closed={closed} toggle={toggle}>
          {renderFile}
        </DirRows>
      </div>

      <div className="sb-foot">
        <div className="store">
          <span className="live" data-dirty={savedLabel === 'saving…'} />
          {savedLabel}
          <span className="right">{sizeLabel}</span>
        </div>
        <button className="ghost-card" onClick={onBackup} title="Push this project to your GitHub">
          <span className="plus">◈</span> {linkedRepo ? `push to ${linkedRepo}` : 'back up to github'}
        </button>
        <button className="ghost-card" onClick={onImport} title="Import a project from a zip or json">
          <span className="plus">↓</span> import a project
        </button>
      </div>
    </aside>
  );
}
