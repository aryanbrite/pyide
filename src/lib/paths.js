/** Tiny path helpers for the flat project file map. */

export function normalizePath(input) {
  const cleaned = String(input || '')
    .replace(/\\/g, '/')
    .replace(/^\.?\//, '')
    .replace(/\/{2,}/g, '/')
    .trim();
  if (!cleaned) return '';
  return cleaned.replace(/\/+$/, '');
}

export function isValidPath(path) {
  const p = normalizePath(path);
  if (!p) return false;
  if (p.startsWith('/')) return false;
  if (p.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')) return false;
  return true;
}

export function extOf(path) {
  const base = path.split('/').pop() || '';
  const i = base.lastIndexOf('.');
  return i <= 0 ? '' : base.slice(i + 1).toLowerCase();
}

export function baseName(path) {
  return path.split('/').pop() || path;
}

export function dirName(path) {
  const parts = path.split('/');
  parts.pop();
  return parts.join('/');
}

/** Files that look like Python source or plain text we can show in the editor. */
export const TEXT_EXTENSIONS = new Set([
  'py', 'pyi', 'txt', 'md', 'json', 'toml', 'yaml', 'yml', 'cfg', 'ini',
  'csv', 'tsv', 'js', 'ts', 'jsx', 'tsx', 'html', 'css', 'sql', 'sh', 'env',
]);

export function isTextFile(path) {
  const ext = extOf(path);
  return ext === '' || TEXT_EXTENSIONS.has(ext);
}

export function sortPaths(paths) {
  return [...paths].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}
