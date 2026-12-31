import { useEffect, useState } from 'react';

export function Modal({ title, onClose, children, footer, className = '' }) {
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="backdrop" onMouseDown={onClose} role="dialog" aria-modal="true" aria-label={title}>
      <div className={`modal ${className}`} onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-top">
          <h3>{title}</h3>
          <button className="x" onClick={onClose} aria-label="Close">×</button>
        </div>
        {children}
        {footer}
      </div>
    </div>
  );
}

function explain(err) {
  const name = err?.name || '';
  const code = err?.code || '';
  if (name === 'GitHubAuthError') {
    return 'GitHub rejected that token. It may be wrong, expired, or revoked. Make a new one and paste it again.';
  }
  if (name === 'GitHubPermissionError') {
    return `The token is missing a permission. ${err?.message || ''} Fine-grained tokens need Contents and Administration, both read and write.`;
  }
  if (name === 'GitHubRateLimitError') {
    const when = err?.resetAt ? new Date(err.resetAt).toLocaleTimeString() : '';
    return `GitHub is rate limiting this token${when ? ` until ${when}` : ''}. Wait, then try again.`;
  }
  if (name === 'GitHubNotFoundError') {
    return 'GitHub could not find that repo with this token. Check the name, or the token\'s repository access.';
  }
  if (name === 'GitHubConflictError') {
    return 'GitHub has commits this tab has not seen. Pull them first, or overwrite on purpose.';
  }
  if (name === 'GitHubNetworkError') {
    return 'Could not reach GitHub. Check the connection and try again.';
  }
  if (code === 'cors_blocked') {
    return 'The browser blocked that request (CORS). The pasted-token path does not need it.';
  }
  return err?.message || 'GitHub did not answer the way we expected.';
}

export function GithubModal({
  open,
  onClose,
  project,
  account,
  repos,
  onRefreshRepos,
  busy,
  onConnect,
  onDisconnect,
  onPush,
  onPull,
  result,
  conflict,
  onOverwrite,
  deviceFlowAvailable,
}) {
  const [tab, setTab] = useState(account ? 'push' : 'connect');
  const [token, setToken] = useState('');
  const [target, setTarget] = useState('new');
  const [repoName, setRepoName] = useState('');
  const [visibility, setVisibility] = useState('private');
  const [message, setMessage] = useState('');
  const [pullInput, setPullInput] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setTab(account ? 'push' : 'connect');
    const linked = project?.github ? `${project.github.owner}/${project.github.repo}` : null;
    setTarget(linked || 'new');
    setRepoName(project?.github?.repo || project?.name || 'my-python-project');
    setMessage(`save ${project?.name || 'project'} from pyide`);
    setError('');
    setPullInput('');
  }, [open, account, project?.github?.owner, project?.github?.repo, project?.name]);

  useEffect(() => {
    if (!open || !result?.links || !account || !repoName.trim()) return;
    setTarget(`${account.login}/${repoName.trim()}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result]);

  useEffect(() => {
    if (open && account && onRefreshRepos && (!repos || repos.length === 0)) {
      onRefreshRepos().catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, account]);

  if (!open) return null;

  const guard = async (fn) => {
    setError('');
    try {
      await fn();
    } catch (err) {
      setError(explain(err));
    }
  };

  const changed = Object.keys(project?.files || {});
  const creating = target === 'new';
  const targetName = creating ? repoName.trim() : target.split('/')[1];
  const targetOwner = creating ? account?.login : target.split('/')[0];

  return (
    <Modal title="save to github" onClose={onClose}>
      <div className="seg">
        <button className={tab === 'push' ? 'on' : ''} onClick={() => setTab('push')}>push</button>
        <button className={tab === 'connect' ? 'on' : ''} onClick={() => setTab('connect')}>connect</button>
        <button className={tab === 'device' ? 'on' : ''} onClick={() => setTab('device')}>device code</button>
      </div>

      {tab === 'push' ? (
        <>
          <div className="modal-body">
            <div className="acct">
              <span className="av">
                {account?.avatarUrl ? <img src={account.avatarUrl} alt="" /> : (account?.login || '??').slice(0, 2)}
              </span>
              <span>
                <span className="nm">{account ? `@${account.login}` : 'not connected'}</span>
                <br />
                <span className="sub">
                  {account
                    ? targetOwner
                      ? `${targetOwner} / ${targetName || '…'} · ${visibility === 'private' ? 'private' : 'visible to anyone'}`
                      : 'pick a repo'
                    : 'a token connects this browser to your account'}
                </span>
              </span>
              <span
                className="chip"
                style={account ? undefined : { color: 'var(--c-muted)', background: 'var(--c-surface-3)' }}
              >
                {account ? 'connected' : 'offline'}
              </span>
            </div>

            <div className="field">
              <label htmlFor="target">where it goes</label>
              <select id="target" value={target} onChange={(e) => setTarget(e.target.value)}>
                <option value="new">create a new repository</option>
                {target !== 'new' && !(repos || []).some((repo) => repo.fullName === target) ? (
                  <option value={target}>{target}</option>
                ) : null}
                {(repos || []).map((repo) => (
                  <option key={repo.fullName} value={repo.fullName}>
                    {repo.fullName} · {repo.private ? 'private' : 'public'}
                  </option>
                ))}
              </select>
            </div>

            {creating ? (
              <>
                <div className="field">
                  <label htmlFor="repo">repository name</label>
                  <input
                    id="repo"
                    value={repoName}
                    onChange={(e) => setRepoName(e.target.value.replace(/\s+/g, '-'))}
                    placeholder="my-python-project"
                  />
                </div>

                <div className="field">
                  <label>who can see it</label>
                  <div className="visibility">
                    <button
                      className={visibility === 'private' ? 'on' : ''}
                      onClick={() => setVisibility('private')}
                    >
                      <b>private</b>
                      <span>only you. recommended while learning</span>
                    </button>
                    <button
                      className={visibility === 'public' ? 'on' : ''}
                      onClick={() => setVisibility('public')}
                    >
                      <b>public</b>
                      <span>visible to anyone with the link</span>
                    </button>
                  </div>
                </div>
              </>
            ) : null}

            <div className="field">
              <label htmlFor="msg">commit message</label>
              <input id="msg" value={message} onChange={(e) => setMessage(e.target.value)} />
              <span className="hint">
                One commit with every file. Files you deleted here are only deleted on GitHub if you ask for it.
              </span>
            </div>

            <div className="changes">
              <div className="hd">{changed.length} files in this project</div>
              {changed.slice(0, 6).map((path) => (
                <div className="fl" key={path}>
                  <span style={{ width: 6, height: 6, borderRadius: 2, background: 'var(--c-lilac)' }} />
                  {path}
                  <span className="st a">A</span>
                </div>
              ))}
              {changed.length > 6 ? <div className="fl">…and {changed.length - 6} more</div> : null}
            </div>

            {result?.links ? (
              <div className="callout ok">
                <div style={{ marginBottom: 6 }}>Pushed. These are your links:</div>
                {result.links.repoUrl ? (
                  <div>
                    <a href={result.links.repoUrl} target="_blank" rel="noreferrer" style={{ color: 'var(--c-mint)' }}>
                      {result.links.repoUrl}
                    </a>
                  </div>
                ) : null}
                {result.links.ideUrl ? (
                  <div>
                    <a href={result.links.ideUrl} target="_blank" rel="noreferrer" style={{ color: 'var(--c-mint)' }}>
                      {result.links.ideUrl}
                    </a>
                  </div>
                ) : null}
              </div>
            ) : null}

            {conflict ? (
              <div className="callout warn">
                GitHub has newer changes in {(conflict.changedPaths || []).slice(0, 4).join(', ') || 'this repo'}.
                <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                  <button
                    className="btn sm"
                    onClick={() => guard(() => onPull(`${account.login}/${targetName}`))}
                  >
                    pull theirs
                  </button>
                  <button className="btn sm danger" onClick={() => guard(onOverwrite)}>overwrite</button>
                </div>
              </div>
            ) : null}

            <div className="field">
              <label htmlFor="open">open a project from github</label>
              <div className="inline">
                <input
                  id="open"
                  value={pullInput}
                  onChange={(e) => setPullInput(e.target.value)}
                  placeholder="owner/repo or a share link"
                />
                <button
                  className="btn sm"
                  disabled={busy || !pullInput.trim()}
                  onClick={() => guard(() => onPull(pullInput.trim()))}
                >
                  open
                </button>
              </div>
              <span className="hint">Public repos open without a token, which is how a share link works for a visitor.</span>
            </div>

            {error ? <div className="callout warn">{error}</div> : null}
          </div>

          <div className="modal-foot">
            <span className="note">{account ? (creating ? 'creates the repo, then commits' : 'commits to the existing repo') : 'connect first'}</span>
            <span className="spacer" />
            <button className="btn-line" onClick={onClose}>cancel</button>
            <button
              className="btn-solid"
              disabled={busy || !account || !targetName}
              onClick={() =>
                guard(() =>
                  onPush({
                    owner: targetOwner,
                    repoName: targetName,
                    isPrivate: visibility === 'private',
                    message,
                    existing: !creating,
                  }),
                )
              }
            >
              {busy ? 'pushing…' : 'push →'}
            </button>
          </div>
        </>
      ) : tab === 'device' ? (
        <>
          <div className="modal-body">
            <p style={{ margin: 0, color: 'var(--c-muted)', fontSize: 'var(--fs-xs)', lineHeight: 1.7 }}>
              Signing in with a code on github.com is nicer than pasting a token, and it needs one thing this page does not
              have: a server to forward two requests.
            </p>
            <div className="callout">
              GitHub's device endpoints live on <code>github.com</code>, which sends no CORS header, so a browser tab cannot
              read the reply. <code>api.github.com</code> does send one, which is why everything else works from here.
            </div>
            <div className="field">
              <label>what it would take</label>
              <ol className="steps" style={{ margin: 0, paddingLeft: 18, color: 'var(--c-muted)', fontSize: 'var(--fs-xs)', lineHeight: 1.9 }}>
                <li>register an OAuth app with device flow enabled</li>
                <li>deploy the 40-line proxy included in the module</li>
                <li>set the client id and proxy URL on this deployment</li>
              </ol>
            </div>
            <div className="callout ok">
              {deviceFlowAvailable
                ? 'This deployment is configured, so the code flow is available.'
                : 'Not configured here, so the token tab is the working path.'}
            </div>
          </div>
          <div className="modal-foot">
            <span className="note">no password is ever typed into this page</span>
            <span className="spacer" />
            <button className="btn-line" onClick={onClose}>close</button>
          </div>
        </>
      ) : (
        <>
          <div className="modal-body">
            <p style={{ margin: 0, color: 'var(--c-muted)', fontSize: 'var(--fs-xs)', lineHeight: 1.7 }}>
              A fine-grained token takes about a minute and works everywhere, with no server in between.
            </p>

            <div className="field">
              <label htmlFor="token">personal access token</label>
              <div className="inline">
                <input
                  id="token"
                  type="password"
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  placeholder="token"
                  autoComplete="off"
                  spellCheck={false}
                />
                <button
                  className="btn sm"
                  disabled={busy || !token.trim()}
                  onClick={() =>
                    guard(async () => {
                      await onConnect(token.trim());
                      setToken('');
                      setTab('push');
                    })
                  }
                >
                  connect
                </button>
              </div>
              <span className="hint">
                <a
                  href="https://github.com/settings/personal-access-tokens/new"
                  target="_blank"
                  rel="noreferrer"
                  style={{ color: 'var(--c-pink)' }}
                >
                  Create one here
                </a>{' '}
                → Repository access: the repo you want → Permissions: <b>Contents</b> read and write,{' '}
                <b>Administration</b> read and write (to create the repo), <b>Pages</b> read and write if you want a live
                link, <b>Workflows</b> if you push workflow files. It stays in this browser.
              </span>
            </div>

            {account ? (
              <div className="acct">
                <span className="av">{(account.login || '??').slice(0, 2)}</span>
                <span>
                  <span className="nm">@{account.login}</span>
                  <br />
                  <span className="sub">{account.scopes ? account.scopes.join(', ') || 'fine-grained token' : 'fine-grained token'}</span>
                </span>
                <button className="btn sm" onClick={onDisconnect} style={{ marginLeft: 'auto' }}>disconnect</button>
              </div>
            ) : null}

            <div className="callout">
              {deviceFlowAvailable
                ? 'Code sign-in is available on this deployment.'
                : 'Signing in with a code on github.com needs a small CORS proxy, because github.com does not allow browser requests. The pasted token above needs nothing.'}
            </div>

            {error ? <div className="callout warn">{error}</div> : null}
          </div>

          <div className="modal-foot">
            <span className="note">stored locally, never in a URL</span>
            <span className="spacer" />
            <button className="btn-line" onClick={onClose}>close</button>
          </div>
        </>
      )}
    </Modal>
  );
}

export function SettingsModal({ open, onClose, theme, setTheme, storage, runtimeState, python, onWarm, onClearAll, onExport, memoryMode }) {
  if (!open) return null;
  const usage = storage ? `${(storage.usage / 1e6).toFixed(2)} MB of ${(storage.quota / 1e6).toFixed(0)} MB` : '—';

  return (
    <Modal
      title="settings"
      onClose={onClose}
      footer={
        <div className="modal-foot">
          <button className="btn sm danger" onClick={onClearAll}>clear all local data</button>
          <span className="spacer" />
          <button className="btn-line" onClick={onClose}>done</button>
        </div>
      }
    >
      <div className="modal-body">
        <div className="field">
          <label>theme</label>
          <div className="inline">
            <button className={`btn sm${theme === 'dark' ? ' btn-ghost' : ''}`} onClick={() => setTheme('dark')}>dark</button>
            <button className={`btn sm${theme === 'light' ? ' btn-ghost' : ''}`} onClick={() => setTheme('light')}>light</button>
          </div>
        </div>

        <div className="field">
          <label>python runtime</label>
          <div className="callout">
            {runtimeState === 'ready' ? (
              <>Running Python {python} in WebAssembly, inside this tab.</>
            ) : runtimeState === 'loading' ? (
              <>Python is downloading. The editor stays usable while it warms.</>
            ) : (
              <>
                Python starts on the first run.{' '}
                <button className="btn sm" onClick={onWarm}>start it now</button>
              </>
            )}
          </div>
        </div>

        <div className="field">
          <label>storage</label>
          <div className="callout">
            {memoryMode ? (
              <>This browser is blocking IndexedDB, so work lives in memory only and will not survive a reload. Export or push to GitHub.</>
            ) : (
              <>
                {usage} used by this site. {storage?.persisted
                  ? 'The browser has pinned this data.'
                  : 'Saved on this device. Push to GitHub to keep it safe.'}
              </>
            )}
          </div>
          {onExport ? (
            <button className="btn sm" onClick={onExport} style={{ justifySelf: 'start' }}>
              download a .zip of this project
            </button>
          ) : null}
        </div>

        <div className="field">
          <label>keys</label>
          <div className="callout" style={{ fontFamily: 'var(--font-mono)', lineHeight: 1.9 }}>
            ⌘/Ctrl + ↵ run<br />
            ⌘/Ctrl + S save now<br />
            ⌘/Ctrl + K commands<br />
            ⌘/Ctrl + B file list<br />
            ⌘/Ctrl + F find in file
          </div>
        </div>
      </div>
    </Modal>
  );
}

export function ConfirmDialog({ open, title, message, confirmLabel = 'delete', note = '', onConfirm, onClose }) {
  if (!open) return null;
  return (
    <Modal
      title={title}
      onClose={onClose}
      footer={
        <div className="modal-foot">
          {note ? <span className="note">{note}</span> : null}
          <span className="spacer" />
          <button className="btn-line" onClick={onClose}>cancel</button>
          <button
            className="btn-solid"
            style={{ background: 'var(--c-red)', color: '#2a0b12' }}
            onClick={() => {
              onConfirm();
              onClose();
            }}
          >
            {confirmLabel}
          </button>
        </div>
      }
    >
      <div className="modal-body">
        <p style={{ margin: 0, color: 'var(--c-muted)', fontSize: 'var(--fs-xs)', lineHeight: 1.7 }}>{message}</p>
      </div>
    </Modal>
  );
}

export function TextPrompt({ open, title, label, placeholder, initial = '', submitLabel = 'create', onSubmit, onClose }) {
  const [value, setValue] = useState(initial);
  useEffect(() => {
    if (open) setValue(initial);
  }, [open, initial]);
  if (!open) return null;

  return (
    <Modal
      title={title}
      onClose={onClose}
      footer={
        <div className="modal-foot">
          <span className="spacer" />
          <button className="btn-line" onClick={onClose}>cancel</button>
          <button
            className="btn-solid"
            disabled={!value.trim()}
            onClick={() => {
              onSubmit(value.trim());
              onClose();
            }}
          >
            {submitLabel}
          </button>
        </div>
      }
    >
      <div className="modal-body">
        <div className="field">
          <label htmlFor="prompt-input">{label}</label>
          <input
            id="prompt-input"
            autoFocus
            value={value}
            placeholder={placeholder}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && value.trim()) {
                onSubmit(value.trim());
                onClose();
              }
            }}
          />
        </div>
      </div>
    </Modal>
  );
}
