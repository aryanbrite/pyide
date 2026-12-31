/**
 * Turn a Python traceback into the pieces the UI needs: console lines,
 * clickable frames, and the line to mark in the gutter.
 */

const FILE_RE = /^\s*File "(?<file>[^"]+)", line (?<line>\d+)(?:, in (?<fn>.+))?/;

export function parseTraceback(raw) {
  const text = String(raw || '').replace(/\r/g, '');
  const lines = text.split('\n');
  const frames = [];
  let summary = '';

  for (const line of lines) {
    const match = line.match(FILE_RE);
    if (match) {
      frames.push({
        file: match.groups.file.replace(/^\/home\/pyide\//, ''),
        line: Number(match.groups.line),
        fn: (match.groups.fn || '<module>').trim(),
      });
      continue;
    }
    if (/^\w*(Error|Exception|Interrupt|Exit|Warning)\b.*:?/.test(line.trim()) && line.trim() && !line.startsWith(' ')) {
      summary = line.trim();
    }
  }

  // The frame that actually broke is the last one pointing at project code.
  const failing = [...frames].reverse().find((f) => !f.file.startsWith('_pyodide')) || frames[frames.length - 1] || null;

  return {
    frames,
    failing,
    summary,
    isTraceback: /Traceback \(most recent call last\)/.test(text),
    raw: text,
  };
}

/** Console rows for a traceback, keeping Python's own wording. */
export function tracebackRows(raw) {
  return String(raw || '')
    .replace(/\r/g, '')
    .split('\n')
    .filter((line, i, all) => !(i === all.length - 1 && line === ''))
    .map((line) => {
      const trimmed = line.trim();
      if (/^Traceback/.test(trimmed)) return { kind: 'tb', text: trimmed };
      if (FILE_RE.test(line)) return { kind: 'tb', text: line };
      if (/^\s{2,}\S/.test(line)) return { kind: 'tb', text: line };
      if (/^\w*(Error|Exception|Interrupt|Exit|Warning)\b/.test(trimmed)) return { kind: 'err', text: trimmed };
      return { kind: 'dim', text: line };
    });
}
