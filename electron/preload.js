const { contextBridge, ipcRenderer } = require('electron');

const STORAGE_KEY = 'SYNAPSEMIND_GRAPH_DATA_V2';

// Runs synchronously before index.html's inline script executes.
// If localStorage is empty (e.g., first launch after a profile/port change) but a disk mirror
// exists in %APPDATA%\SynapseMind\synapsemind-storage-mirror.json, restore it transparently.
(function restoreMirrorIfNeeded() {
  try {
    if (window.location.protocol !== 'http:' && window.location.protocol !== 'https:') return;
    if (window.localStorage.getItem(STORAGE_KEY) !== null) return;
    const mirrored = ipcRenderer.sendSync('synapse:get-mirror');
    if (mirrored && typeof mirrored === 'object') {
      for (const [k, v] of Object.entries(mirrored)) {
        if (k.startsWith(STORAGE_KEY) && typeof v === 'string') {
          window.localStorage.setItem(k, v);
        }
      }
    }
  } catch {
    // Never block page startup if storage restore fails
  }
})();

// Expose a minimal, safe bridge so SynapseMind can update the Windows System Tray badge
// and receive quick actions (Start Review, New Topic, Fit View) from Tray / Notifications.
contextBridge.exposeInMainWorld('synapseDesktop', {
  reportStatus(stats) {
    if (!stats || typeof stats !== 'object') return;
    ipcRenderer.send('synapse:status', {
      dueCount: Number(stats.dueCount) || 0,
      readDueCount: Number(stats.readDueCount) || 0,
      totalNodes: Number(stats.totalNodes) || 0,
      streak: Number(stats.streak) || 0,
    });
  },
  onAction(callback) {
    if (typeof callback !== 'function') return;
    ipcRenderer.on('synapse:action', (_event, action) => {
      if (typeof action === 'string') callback(action);
    });
  },
});
