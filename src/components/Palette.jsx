import { useEffect, useMemo, useRef, useState } from 'react';

export default function Palette({ open, commands, onClose }) {
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const inputRef = useRef(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setIndex(0);
      setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return commands;
    return commands.filter((c) => `${c.label} ${c.hint || ''}`.toLowerCase().includes(q));
  }, [commands, query]);

  if (!open) return null;

  const run = (command) => {
    if (!command) return;
    onClose();
    command.run();
  };

  return (
    <div className="overlay palette-wrap" onClick={onClose} role="dialog" aria-label="Command palette">
      <div className="palette" onClick={(e) => e.stopPropagation()}>
        <input
          ref={inputRef}
          value={query}
          placeholder="what do you want to do?"
          onChange={(e) => {
            setQuery(e.target.value);
            setIndex(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') onClose();
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setIndex((i) => Math.min(i + 1, filtered.length - 1));
            }
            if (e.key === 'ArrowUp') {
              e.preventDefault();
              setIndex((i) => Math.max(i - 1, 0));
            }
            if (e.key === 'Enter') run(filtered[index]);
          }}
        />
        <div className="palette-list">
          {filtered.length === 0 ? <div className="palette-empty">nothing matches that</div> : null}
          {filtered.map((command, i) => (
            <div
              key={command.id}
              className="palette-item"
              data-sel={i === index}
              onMouseEnter={() => setIndex(i)}
              onClick={() => run(command)}
            >
              {command.icon || null}
              <span>{command.label}</span>
              {command.hint ? <span className="k">{command.hint}</span> : null}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
