const fs = require('fs');
const path = require('path');

const STORAGE_PREFIX = 'SYNAPSEMIND_GRAPH_DATA_V2';
const MIRROR_FILENAME = 'synapsemind-storage-mirror.json';
const WINDOW_STATE_FILENAME = 'window-state.json';

function atomicWriteJson(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function safeReadJson(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function getMirrorPath(userDataDir) {
  return path.join(userDataDir, MIRROR_FILENAME);
}

function loadStorageMirror(userDataDir) {
  const raw = safeReadJson(getMirrorPath(userDataDir));
  if (!raw || typeof raw !== 'object' || !raw.items || typeof raw.items !== 'object') {
    return null;
  }
  const filtered = {};
  for (const [k, v] of Object.entries(raw.items)) {
    if (k.startsWith(STORAGE_PREFIX) && typeof v === 'string') {
      filtered[k] = v;
    }
  }
  return Object.keys(filtered).length ? filtered : null;
}

function saveStorageMirror(userDataDir, items) {
  if (!items || typeof items !== 'object') return false;
  const filtered = {};
  for (const [k, v] of Object.entries(items)) {
    if (k.startsWith(STORAGE_PREFIX) && typeof v === 'string') {
      filtered[k] = v;
    }
  }
  if (!Object.prototype.hasOwnProperty.call(filtered, STORAGE_PREFIX)) {
    return false;
  }
  try {
    atomicWriteJson(getMirrorPath(userDataDir), {
      version: 1,
      savedAt: new Date().toISOString(),
      items: filtered,
    });
    return true;
  } catch {
    return false;
  }
}

function loadWindowState(userDataDir, displays) {
  const defaults = { width: 1280, height: 820, isMaximized: false };
  const saved = safeReadJson(path.join(userDataDir, WINDOW_STATE_FILENAME));
  if (!saved || typeof saved !== 'object') return defaults;

  const width = Number.isFinite(saved.width) && saved.width >= 640 ? Math.round(saved.width) : defaults.width;
  const height = Number.isFinite(saved.height) && saved.height >= 480 ? Math.round(saved.height) : defaults.height;
  const state = { width, height, isMaximized: Boolean(saved.isMaximized) };

  if (Number.isFinite(saved.x) && Number.isFinite(saved.y) && Array.isArray(displays) && displays.length) {
    const visible = displays.some((d) => {
      const b = d.workArea;
      return (
        saved.x + 80 > b.x &&
        saved.x < b.x + b.width - 80 &&
        saved.y + 80 > b.y &&
        saved.y < b.y + b.height - 80
      );
    });
    if (visible) {
      state.x = Math.round(saved.x);
      state.y = Math.round(saved.y);
    }
  }
  return state;
}

function saveWindowState(userDataDir, win) {
  if (!win || win.isDestroyed()) return;
  try {
    const isMaximized = win.isMaximized();
    const bounds = isMaximized ? win.getNormalBounds() : win.getBounds();
    atomicWriteJson(path.join(userDataDir, WINDOW_STATE_FILENAME), {
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      isMaximized,
    });
  } catch {
    // Ignore transient errors during app shutdown
  }
}

module.exports = {
  STORAGE_PREFIX,
  getMirrorPath,
  loadStorageMirror,
  saveStorageMirror,
  loadWindowState,
  saveWindowState,
};
