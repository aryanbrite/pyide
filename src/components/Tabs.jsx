import { extOf } from '../lib/paths.js';

const DOT_CLASS = { py: 'py', md: 'md', toml: 'toml', txt: 'txt', json: 'json' };

export default function Tabs({ tabs, activePath, dirtyPaths, onSelect, onClose, onAdd, wrap, onToggleWrap }) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map((path) => (
        <div
          key={path}
          className={`tab${path === activePath ? ' active' : ''}`}
          role="tab"
          aria-selected={path === activePath}
          tabIndex={0}
          onClick={() => onSelect(path)}
          onAuxClick={(e) => e.button === 1 && onClose(path)}
          onKeyDown={(e) => e.key === 'Enter' && onSelect(path)}
        >
          <span className={`dot ${DOT_CLASS[extOf(path)] || 'txt'}`} />
          {path}
          {dirtyPaths.has(path) ? <span className="dirty" /> : null}
          <span
            className="x"
            role="button"
            aria-label={`Close ${path}`}
            onClick={(e) => {
              e.stopPropagation();
              onClose(path);
            }}
          >
            ×
          </span>
        </div>
      ))}
      <button className="add" onClick={onAdd} title="new file (⌘N)">+</button>
      <div className="tabs-right">
        <span>spaces: 4</span>
        <span>utf-8</span>
        <button className="wrap-toggle" onClick={onToggleWrap} title="Toggle soft wrap for long lines">
          wrap: {wrap ? 'on' : 'off'}
        </button>
      </div>
    </div>
  );
}
