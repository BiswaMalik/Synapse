const fs = require('fs');
const path = require('path');

const STORAGE_PREFIX = 'SYNAPSEMIND_GRAPH_DATA_V2';
const MIRROR_FILENAME = 'synapsemind-storage-mirror.json';
const WINDOW_STATE_FILENAME = 'window-state.json';
const DESKTOP_SETTINGS_FILENAME = 'desktop-settings.json';
const SNAPSHOTS_DIRNAME = 'snapshots';
const HOUR_MS = 36e5;
const DEFAULT_SNAPSHOT_KEEP = 30;

const DEFAULT_DESKTOP_SETTINGS = {
  minimizeToTray: true,
  launchAtStartup: false,
  backgroundReminders: true,
  trayNoticeShown: false,
  lastNotifiedDate: '',
};

function formatLocalDate(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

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

function getSnapshotsDir(userDataDir) {
  return path.join(userDataDir, SNAPSHOTS_DIRNAME);
}

function loadDesktopSettings(userDataDir) {
  const saved = safeReadJson(path.join(userDataDir, DESKTOP_SETTINGS_FILENAME));
  if (!saved || typeof saved !== 'object') {
    return { ...DEFAULT_DESKTOP_SETTINGS };
  }
  return {
    minimizeToTray: typeof saved.minimizeToTray === 'boolean' ? saved.minimizeToTray : DEFAULT_DESKTOP_SETTINGS.minimizeToTray,
    launchAtStartup: typeof saved.launchAtStartup === 'boolean' ? saved.launchAtStartup : DEFAULT_DESKTOP_SETTINGS.launchAtStartup,
    backgroundReminders: typeof saved.backgroundReminders === 'boolean' ? saved.backgroundReminders : DEFAULT_DESKTOP_SETTINGS.backgroundReminders,
    trayNoticeShown: typeof saved.trayNoticeShown === 'boolean' ? saved.trayNoticeShown : DEFAULT_DESKTOP_SETTINGS.trayNoticeShown,
    lastNotifiedDate: typeof saved.lastNotifiedDate === 'string' ? saved.lastNotifiedDate : '',
  };
}

function saveDesktopSettings(userDataDir, settings) {
  try {
    atomicWriteJson(path.join(userDataDir, DESKTOP_SETTINGS_FILENAME), {
      ...DEFAULT_DESKTOP_SETTINGS,
      ...settings,
    });
    return true;
  } catch {
    return false;
  }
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

/**
 * Saves one restore-compatible daily JSON snapshot (array of neurons) into
 * %APPDATA%\SynapseMind\snapshots\synapsemind-YYYY-MM-DD.json and keeps the most recent maxKeep days.
 */
function saveDailySnapshot(userDataDir, items, nowDate = new Date(), maxKeep = DEFAULT_SNAPSHOT_KEEP) {
  if (!items || typeof items[STORAGE_PREFIX] !== 'string') return false;
  let nodes;
  try {
    nodes = JSON.parse(items[STORAGE_PREFIX]);
  } catch {
    return false;
  }
  if (!Array.isArray(nodes) || nodes.length === 0) return false;

  const snapDir = getSnapshotsDir(userDataDir);
  const dateStr = formatLocalDate(nowDate);
  const snapPath = path.join(snapDir, `synapsemind-${dateStr}.json`);
  try {
    atomicWriteJson(snapPath, nodes);
    const files = fs
      .readdirSync(snapDir)
      .filter((f) => /^synapsemind-\d{4}-\d{2}-\d{2}\.json$/.test(f))
      .sort();
    while (files.length > maxKeep) {
      const oldest = files.shift();
      try {
        fs.unlinkSync(path.join(snapDir, oldest));
      } catch {
        // Ignore cleanup failures
      }
    }
    return true;
  } catch {
    return false;
  }
}

function saveStorageMirror(userDataDir, items, nowDate = new Date()) {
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
      savedAt: nowDate.toISOString(),
      items: filtered,
    });
    saveDailySnapshot(userDataDir, filtered, nowDate);
    return true;
  } catch {
    return false;
  }
}

/**
 * Computes today's due review & planned-reading counts directly from the mirrored graph
 * so background notifications remain accurate even when the window is hidden in the tray.
 */
function countDueFromMirror(userDataDir, nowMs = Date.now()) {
  const mirror = loadStorageMirror(userDataDir);
  if (!mirror || typeof mirror[STORAGE_PREFIX] !== 'string') {
    return { dueCount: 0, readDueCount: 0, totalNodes: 0 };
  }
  let nodes;
  try {
    nodes = JSON.parse(mirror[STORAGE_PREFIX]);
  } catch {
    return { dueCount: 0, readDueCount: 0, totalNodes: 0 };
  }
  if (!Array.isArray(nodes)) {
    return { dueCount: 0, readDueCount: 0, totalNodes: 0 };
  }
  const endOfDay = new Date(nowMs);
  endOfDay.setHours(23, 59, 59, 999);
  const eod = endOfDay.getTime();

  let dueCount = 0;
  let readDueCount = 0;
  for (const n of nodes) {
    if (!n || typeof n !== 'object' || n.main) continue;
    if (n.unread) {
      if (+n.readOn > 0 && +n.readOn <= eod) readDueCount++;
    } else {
      const last = +n.last || 0;
      const ivl = +n.ivl || 24;
      if (last + ivl * HOUR_MS <= eod) dueCount++;
    }
  }
  return { dueCount, readDueCount, totalNodes: nodes.length };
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
  formatLocalDate,
  getMirrorPath,
  getSnapshotsDir,
  loadDesktopSettings,
  saveDesktopSettings,
  loadStorageMirror,
  saveStorageMirror,
  saveDailySnapshot,
  countDueFromMirror,
  loadWindowState,
  saveWindowState,
};
