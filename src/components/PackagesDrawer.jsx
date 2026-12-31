import { useMemo, useState } from 'react';

/* Sizes are approximate download sizes, not exact. */
const CATALOG = [
  { name: 'numpy', note: 'wasm wheel', size: '~8 MB' },
  { name: 'pandas', note: 'wasm wheel', size: '~11 MB' },
  { name: 'matplotlib', note: 'wasm wheel', size: '~7 MB' },
  { name: 'scipy', note: 'wasm wheel', size: '~20 MB' },
  { name: 'scikit-learn', note: 'wasm wheel', size: '~12 MB' },
  { name: 'pillow', note: 'wasm wheel', size: '~4 MB' },
  { name: 'sympy', note: 'pure python', size: '~12 MB' },
  { name: 'requests', note: 'pure python', size: '~0.3 MB' },
  { name: 'rich', note: 'pure python', size: '~1 MB' },
  { name: 'pygments', note: 'pure python', size: '~4 MB' },
  { name: 'networkx', note: 'pure python', size: '~2 MB' },
  { name: 'beautifulsoup4', note: 'pure python', size: '~0.5 MB' },
];

export default function PackagesDrawer({ installed, onInstall, onClose, busy }) {
  const [query, setQuery] = useState('');
  const [custom, setCustom] = useState('');

  const available = useMemo(() => {
    const q = query.trim().toLowerCase();
    return CATALOG.filter((p) => !installed.includes(p.name) && (!q || p.name.includes(q)));
  }, [query, installed]);

  const submitCustom = (event) => {
    event.preventDefault();
    const name = custom.trim();
    if (!name) return;
    onInstall(name);
    setCustom('');
  };

  return (
    <aside className="drawer" aria-label="Packages">
      <div className="dw-head">
        <h3>packages</h3>
        <span className="badge">{installed.length} installed</span>
        <button className="x" onClick={onClose} aria-label="Close packages">×</button>
      </div>

      <div className="search">
        <span style={{ color: 'var(--c-faint)' }}>⌕</span>
        <input
          autoFocus
          value={query}
          placeholder="filter packages"
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>

      <div className="dw-body">
        <div className="dw-label">installed this session</div>
        {installed.length === 0 ? (
          <div className="pkg" style={{ color: 'var(--c-faint)', fontSize: 'var(--fs-xs)' }}>
            nothing yet. packages reset when the tab reloads.
          </div>
        ) : (
          installed.map((name) => (
            <div key={name} className="pkg">
              <span className="ic">▦</span>
              <span>
                <span className="nm">{name}</span>
                <br />
                <span className="vr">ready in this tab</span>
              </span>
              <button className="act inst" disabled>installed</button>
            </div>
          ))
        )}

        <div className="dw-label">available</div>
        {available.map((pkg) => (
          <div key={pkg.name} className="pkg">
            <span className="ic" style={{ color: 'var(--c-lilac)' }}>↓</span>
            <span>
              <span className="nm">{pkg.name}</span>
              <br />
              <span className="vr">{pkg.note}</span>
            </span>
            <span className="sz">{pkg.size}</span>
            <button className="act" onClick={() => onInstall(pkg.name)} disabled={busy}>
              install
            </button>
          </div>
        ))}

        <form className="search" onSubmit={submitCustom} style={{ marginTop: 12 }}>
          <input
            value={custom}
            placeholder="anything else on pypi…"
            onChange={(e) => setCustom(e.target.value)}
          />
          <button className="act" type="submit" disabled={busy || !custom.trim()}>install</button>
        </form>
      </div>

      <div className="dw-foot">
        Installs run inside this tab with micropip. Pure-python wheels and the packages Pyodide ships as wasm work; anything
        that needs to compile a C extension does not.
      </div>
    </aside>
  );
}
