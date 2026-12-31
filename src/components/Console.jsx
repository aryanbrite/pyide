import { useEffect, useRef, useState } from 'react';

export default function Console({
  lines,
  problems,
  tab,
  setTab,
  elapsed,
  running,
  onClear,
  collapsed,
  onToggleCollapse,
  height,
  setHeight,
  stdin,
  setStdin,
  showStdin,
  setShowStdin,
  onInstall,
  onJump,
  runtimeState,
}) {
  const bodyRef = useRef(null);
  const [pipOpen, setPipOpen] = useState(false);
  const [pkg, setPkg] = useState('');

  useEffect(() => {
    if (collapsed) return;
    const el = bodyRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lines, collapsed, tab]);

  const startResize = (event) => {
    event.preventDefault();
    const startY = event.clientY;
    const startH = height;
    const move = (ev) => {
      const next = Math.min(Math.max(startH - (ev.clientY - startY), 120), Math.round(window.innerHeight * 0.72));
      setHeight(next);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      document.body.style.cursor = '';
    };
    document.body.style.cursor = 'row-resize';
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const submitPip = (event) => {
    event.preventDefault();
    const name = pkg.trim();
    if (!name) return;
    onInstall(name);
    setPkg('');
    setPipOpen(false);
  };

  return (
    <section className="console" data-collapsed={collapsed} style={collapsed ? undefined : { height }}>
      <div className="splitter" onPointerDown={startResize} role="separator" aria-orientation="horizontal" />

      <div className="con-head">
        <button className={`con-tab${tab === 'console' ? ' active' : ''}`} onClick={() => setTab('console')}>
          console
        </button>
        <button className={`con-tab${tab === 'problems' ? ' active' : ''}`} onClick={() => setTab('problems')}>
          problems <span className={`count${problems.length ? ' bad' : ''}`}>{problems.length}</span>
        </button>

        <div className="con-right">
          {elapsed ? <span>{elapsed}</span> : null}
          {runtimeState === 'loading' ? <span className="dots">warming python</span> : null}
          <button title="install a package" onClick={() => setPipOpen((v) => !v)}>⌸</button>
          <button title="stdin for input()" onClick={() => setShowStdin(!showStdin)}>⌨</button>
          <button title="clear" onClick={onClear}>⌫</button>
          <button title={collapsed ? 'expand' : 'collapse'} onClick={onToggleCollapse}>
            {collapsed ? '▴' : '▾'}
          </button>
        </div>
      </div>

      {pipOpen && !collapsed ? (
        <form className="stdin-bar" onSubmit={submitPip}>
          <label htmlFor="pkg">pip</label>
          <input
            id="pkg"
            autoFocus
            value={pkg}
            placeholder="numpy, pandas, requests…"
            onChange={(e) => setPkg(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && setPipOpen(false)}
          />
          <button className="btn sm" type="submit">install</button>
        </form>
      ) : null}

      {showStdin && !collapsed ? (
        <div className="stdin-bar">
          <label htmlFor="stdin">stdin</label>
          <input
            id="stdin"
            value={stdin}
            placeholder="one line per input() call"
            onChange={(e) => setStdin(e.target.value)}
          />
        </div>
      ) : null}

      {!collapsed && tab === 'console' ? (
        <div className="con-body" ref={bodyRef} role="log" aria-live="polite">
          {lines.length === 0 ? (
            <div className="con-empty">
              nothing yet. press <b>run</b> and the output lands here.
            </div>
          ) : (
            lines.map((line) =>
              line.jump ? (
                <span
                  key={line.id}
                  className={`l ${line.kind} jump`}
                  role="button"
                  tabIndex={0}
                  title={`open ${line.jump.file}:${line.jump.line}`}
                  onClick={() => onJump({ ...line.jump, message: '' })}
                  onKeyDown={(e) => e.key === 'Enter' && onJump({ ...line.jump, message: '' })}
                >
                  {line.text}
                </span>
              ) : (
                <span key={line.id} className={`l ${line.kind}`}>
                  {line.text}
                </span>
              ),
            )
          )}
          {running ? <span className="l dim">running<span className="dots" /></span> : null}
        </div>
      ) : null}

      {!collapsed && tab === 'problems' ? (
        <div className="con-body">
          {problems.length === 0 ? (
            <div className="con-empty">no problems from the last run.</div>
          ) : (
            <div className="problems">
              {problems.map((problem, i) => (
                <div
                  key={`${problem.file}:${problem.line}:${i}`}
                  className="problem"
                  onClick={() => onJump(problem)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => e.key === 'Enter' && onJump(problem)}
                >
                  <span className="where">
                    {problem.file}:{problem.line}
                  </span>
                  <span className="msg">{problem.message}</span>
                  <span className="fn">{problem.fn}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : null}
    </section>
  );
}
