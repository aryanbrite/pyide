import { useEffect, useRef, useState } from 'react';

export default function TopBar({
  project,
  account,
  runtimeState,
  packagesOpen,
  onRun,
  onStop,
  onToggleNav,
  onPackages,
  onGithub,
  onShare,
  onRename,
  onAvatar,
  runShortcut = '⌘↵',
}) {
  const [editing, setEditing] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [value, setValue] = useState(project?.name || '');
  const inputRef = useRef(null);

  useEffect(() => setValue(project?.name || ''), [project?.name]);
  useEffect(() => {
    if (editing) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [editing]);

  const commit = () => {
    setEditing(false);
    const next = value.trim();
    if (next && next !== project?.name) onRename(next);
  };

  const running = runtimeState === 'running';
  const initials = account?.login ? account.login.slice(0, 2) : 'me';

  return (
    <header className="hdr">
      <button className="btn btn-icon nav-toggle" onClick={onToggleNav} aria-label="files">
        ≡
      </button>

      <div className="brand">
        <div className="mark" aria-hidden="true">✦</div>
        <div className="wordmark">
          py<b>ide</b>
        </div>
      </div>

      <div className="sep" />

      <button className="project" onClick={() => setEditing(true)} title="Rename project">
        {editing ? (
          <input
            ref={inputRef}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commit();
              if (e.key === 'Escape') {
                setValue(project?.name || '');
                setEditing(false);
              }
            }}
          />
        ) : (
          <>
            <span className="nm">{project?.name || 'untitled'}</span>
            <span className="caret">▾</span>
          </>
        )}
      </button>

      <div className="hdr-right">
        <button className="btn btn-ghost" onClick={onPackages} data-active={packagesOpen} title="Packages">
          <span className="ico">▦</span>
          <span className="label">packages</span>
        </button>
        <button className="btn btn-ghost" onClick={onGithub} title="GitHub">
          <span className="ico">◈</span>
          <span className="label">github</span>
        </button>
        <button className="btn btn-ghost share-btn" onClick={onShare} title="Share a link">
          <span className="ico">↗</span>
          <span className="label">share</span>
        </button>

        <button
          className={`btn-run${running ? ' is-running' : ''}`}
          onClick={running ? onStop : onRun}
          title={running ? 'Stop' : 'Run (⌘↵)'}
        >
          <span className="ico when-idle">▶</span>
          <span className="ico when-run">◐</span>
          {running ? (
            <span className="when-run">running</span>
          ) : (
            <span className="when-idle">
              run <kbd>{runShortcut}</kbd>
            </span>
          )}
        </button>

        <button className="avatar" onClick={onAvatar} title={account ? `@${account.login}` : 'Connect GitHub'}>
          {account?.avatarUrl ? <img src={account.avatarUrl} alt="" /> : initials}
        </button>

        <button
          className="btn btn-icon nav-menu"
          onClick={() => setMenuOpen((v) => !v)}
          aria-label="more actions"
          aria-expanded={menuOpen}
        >
          ⋯
        </button>
      </div>

      {menuOpen ? (
        <>
          <div className="menu-scrim" onClick={() => setMenuOpen(false)} />
          <div className="hdr-menu" role="menu">
            <button role="menuitem" onClick={() => { setMenuOpen(false); onPackages(); }}>▦ packages</button>
            <button role="menuitem" onClick={() => { setMenuOpen(false); onGithub(); }}>◈ github</button>
            <button role="menuitem" onClick={() => { setMenuOpen(false); onShare(); }}>↗ share project</button>
            <button role="menuitem" onClick={() => { setMenuOpen(false); onAvatar(); }}>
              {account ? `◉ @${account.login}` : '◉ connect github'}
            </button>
          </div>
        </>
      ) : null}
    </header>
  );
}
