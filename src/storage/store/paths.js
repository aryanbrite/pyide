// Path helpers. A path is a POSIX-ish relative path with no leading or trailing
// slash. The project root is the empty string ''.

export class PathError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PathError';
  }
}

export function normalizePath(input) {
  if (input === undefined || input === null) return '';
  const raw = String(input).replace(/\\/g, '/').trim();
  if (raw === '' || raw === '/' || raw === '.') return '';
  const parts = [];
  for (const seg of raw.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') throw new PathError(`Path may not contain "..": ${raw}`);
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f]/.test(seg)) throw new PathError('Path may not contain control characters');
    parts.push(seg);
  }
  return parts.join('/');
}

export function isValidName(name) {
  if (typeof name !== 'string') return false;
  const n = name.trim();
  if (n === '' || n === '.' || n === '..') return false;
  if (n.includes('/') || n.includes('\\')) return false;
  // eslint-disable-next-line no-control-regex
  return !/[\u0000-\u001f]/.test(n);
}

export function dirname(p) {
  const n = normalizePath(p);
  const i = n.lastIndexOf('/');
  return i === -1 ? '' : n.slice(0, i);
}

export function basename(p) {
  const n = normalizePath(p);
  const i = n.lastIndexOf('/');
  return i === -1 ? n : n.slice(i + 1);
}

export function joinPath(...segments) {
  const parts = [];
  for (const s of segments) {
    const n = normalizePath(s);
    if (n) parts.push(n);
  }
  return normalizePath(parts.join('/'));
}

// True when `child` is strictly inside `parent` (parent '' = root).
export function isDescendant(child, parent) {
  const c = normalizePath(child);
  const p = normalizePath(parent);
  if (p === '') return c !== '';
  return c !== p && c.startsWith(p + '/');
}

export function replacePrefix(path, oldPrefix, newPrefix) {
  const p = normalizePath(path);
  const from = normalizePath(oldPrefix);
  const to = normalizePath(newPrefix);
  if (p === from) return to;
  if (isDescendant(p, from)) return joinPath(to, p.slice(from.length + 1));
  return p;
}

export function splitExt(name) {
  const i = name.lastIndexOf('.');
  if (i <= 0) return { stem: name, ext: '' };
  return { stem: name.slice(0, i), ext: name.slice(i) };
}

export function uniqueName(taken, wanted) {
  const set = new Set(taken);
  if (!set.has(wanted)) return wanted;
  const { stem, ext } = splitExt(wanted);
  for (let i = 2; i < 1000; i += 1) {
    const candidate = `${stem}-${i}${ext}`;
    if (!set.has(candidate)) return candidate;
  }
  return `${stem}-${Date.now()}${ext}`;
}
