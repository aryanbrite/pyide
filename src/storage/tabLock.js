/**
 * One editor per project, across tabs.
 *
 * Two tabs on the same project would each autosave their own copy of the file
 * map, so the slower tab silently overwrites the other's work. This is a
 * best-effort advisory lock over BroadcastChannel: one tab owns the project,
 * the others go read-only until they take over.
 */

const CHANNEL = 'pyide:project-lock';

export function createProjectLock({ projectId, tabId, onConflict, onCleared }) {
  if (typeof BroadcastChannel === 'undefined' || !projectId) {
    return { start() {}, stop() {}, claim() {}, isBlocked: () => false, owner: null };
  }

  const channel = new BroadcastChannel(CHANNEL);
  let blockedBy = null;
  let beat = null;

  const send = (type) => channel.postMessage({ type, projectId, tabId, at: Date.now() });

  const block = (owner) => {
    if (blockedBy === owner) return;
    blockedBy = owner;
    onConflict?.(owner);
  };

  channel.onmessage = (event) => {
    const msg = event.data || {};
    if (msg.projectId !== projectId || msg.tabId === tabId) return;

    if (msg.type === 'release') {
      if (blockedBy === msg.tabId) {
        blockedBy = null;
        onCleared?.();
      }
      return;
    }

    if (msg.type === 'takeover') {
      // The other tab is taking the project; we give it up.
      blockedBy = msg.tabId;
      onConflict?.(msg.tabId);
      return;
    }

    // Any live beat or claim from another tab means someone else is editing.
    // Deterministic tie-break so two simultaneous opens don't deadlock: the
    // lower tab id wins and the other one yields.
    if (Date.now() - (msg.at || 0) < 12_000) {
      if (msg.tabId < tabId) block(msg.tabId);
      else send('beat');
    }
  };

  return {
    start() {
      send('claim');
      beat = setInterval(() => send('beat'), 4000);
    },
    stop() {
      clearInterval(beat);
      send('release');
      channel.close();
    },
    claim() {
      blockedBy = null;
      send('takeover');
      onCleared?.();
    },
    isBlocked: () => Boolean(blockedBy),
    owner: () => blockedBy,
  };
}
