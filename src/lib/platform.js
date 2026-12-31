const isMac = (() => {
  if (typeof navigator === 'undefined') return false;
  const platform = navigator.userAgentData?.platform || navigator.platform || '';
  return /mac|iphone|ipad|ipod/i.test(platform) || (/Mac/.test(navigator.userAgent) && !/iPhone|iPad/.test(navigator.userAgent));
})();

export const modKey = isMac ? '⌘' : 'Ctrl';

/** "⌘↵" on a Mac, "Ctrl ↵" everywhere else. */
export const runShortcut = isMac ? '⌘↵' : 'Ctrl ↵';
export const saveShortcut = isMac ? '⌘S' : 'Ctrl S';
export const paletteShortcut = isMac ? '⌘K' : 'Ctrl K';
export const navShortcut = isMac ? '⌘B' : 'Ctrl B';
export const newFileShortcut = isMac ? '⌘N' : 'Ctrl N';
export { isMac };
