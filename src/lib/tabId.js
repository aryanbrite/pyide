export const tabId = (() => {
  try {
    const existing = sessionStorage.getItem('pyide:tab-id');
    if (existing) return existing;
    const id = `tab_${Math.random().toString(36).slice(2, 10)}`;
    sessionStorage.setItem('pyide:tab-id', id);
    return id;
  } catch {
    return `tab_${Math.random().toString(36).slice(2, 10)}`;
  }
})();
