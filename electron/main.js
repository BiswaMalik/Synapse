const fs = require('fs');
const path = require('path');
const {
  app,
  BrowserWindow,
  Menu,
  Notification,
  Tray,
  dialog,
  ipcMain,
  nativeImage,
  screen,
  session,
  shell,
} = require('electron');
const { startLocalServer } = require('./server');
const {
  STORAGE_PREFIX,
  formatLocalDate,
  getSnapshotsDir,
  loadDesktopSettings,
  saveDesktopSettings,
  loadStorageMirror,
  saveStorageMirror,
  countDueFromMirror,
  loadWindowState,
  saveWindowState,
} = require('./storage');

const APP_ID = 'com.synapsemind.app';
const APP_NAME = 'SynapseMind';

app.setName(APP_NAME);
if (process.platform === 'win32') {
  app.setAppUserModelId(APP_ID);
}

// Keep a single desktop instance; clicking the shortcut focuses the open window.
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

const startedHidden = process.argv.includes('--hidden');

let mainWindow = null;
let tray = null;
let localServer = null;
let appOrigin = '';
let mirrorTimer = null;
let reminderTimer = null;
let isQuitting = false;
let desktopSettings = null;
let liveStatus = { dueCount: 0, readDueCount: 0, totalNodes: 0, streak: 0 };

function getAppIconPath() {
  const iconFile = process.platform === 'win32' ? 'icon.ico' : 'icon.png';
  return path.join(__dirname, '..', 'assets', iconFile);
}

function getPngIconPath() {
  return path.join(__dirname, '..', 'assets', 'icon.png');
}

function getChromeLikeUserAgent(defaultUa) {
  return defaultUa
    .replace(/\sElectron\/[^\s]+/g, '')
    .replace(/\sSynapseMind\/[^\s]+/g, '');
}

function applyStartupSetting(enabled) {
  if (process.platform !== 'win32' && process.platform !== 'darwin') return;
  try {
    app.setLoginItemSettings({
      openAtLogin: Boolean(enabled),
      args: ['--hidden'],
    });
  } catch {
    // Ignore when running unpacked in development without OS registration
  }
}

function showMainWindow(action) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  if (action) {
    mainWindow.webContents.send('synapse:action', action);
  }
}

async function syncMirrorFromRenderer(win) {
  if (!win || win.isDestroyed()) return;
  try {
    const items = await win.webContents.executeJavaScript(
      `(() => {
        const out = {};
        const prefix = ${JSON.stringify(STORAGE_PREFIX)};
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k && k.startsWith(prefix)) {
            out[k] = localStorage.getItem(k);
          }
        }
        return out;
      })()`,
      true
    );
    saveStorageMirror(app.getPath('userData'), items);
  } catch {
    // Renderer may already be unloading
  }
}

function openSnapshotsFolder() {
  const dir = getSnapshotsDir(app.getPath('userData'));
  fs.mkdirSync(dir, { recursive: true });
  shell.openPath(dir);
}

function updateDesktopSetting(patch) {
  const userDataDir = app.getPath('userData');
  desktopSettings = { ...desktopSettings, ...patch };
  saveDesktopSettings(userDataDir, desktopSettings);
  if (Object.prototype.hasOwnProperty.call(patch, 'launchAtStartup')) {
    applyStartupSetting(desktopSettings.launchAtStartup);
  }
  updateTrayMenu();
  buildAppMenu();
}

function formatDueSummary(status) {
  const parts = [];
  if (status.dueCount > 0) {
    parts.push(`${status.dueCount} review${status.dueCount === 1 ? '' : 's'} due`);
  }
  if (status.readDueCount > 0) {
    parts.push(`${status.readDueCount} to read`);
  }
  return parts.length ? parts.join(' · ') : 'All caught up';
}

function checkBackgroundReminder() {
  if (!desktopSettings || !desktopSettings.backgroundReminders) return;
  if (!Notification.isSupported()) return;

  const userDataDir = app.getPath('userData');
  const today = formatLocalDate();
  if (desktopSettings.lastNotifiedDate === today) return;

  const stats = liveStatus.totalNodes > 0 ? liveStatus : countDueFromMirror(userDataDir);
  if (stats.dueCount <= 0 && stats.readDueCount <= 0) return;

  const lines = [];
  if (stats.dueCount > 0) {
    lines.push(`${stats.dueCount} topic${stats.dueCount === 1 ? '' : 's'} due for review today.`);
  }
  if (stats.readDueCount > 0) {
    lines.push(`${stats.readDueCount} unread topic${stats.readDueCount === 1 ? '' : 's'} planned for today.`);
  }

  const notif = new Notification({
    title: `${APP_NAME} — Daily Review Reminder`,
    body: lines.join(' '),
    icon: getPngIconPath(),
  });
  notif.on('click', () => {
    showMainWindow('open-review');
  });
  notif.show();

  desktopSettings.lastNotifiedDate = today;
  saveDesktopSettings(userDataDir, desktopSettings);
}

function updateTrayMenu() {
  if (!tray || tray.isDestroyed()) return;
  const dueLabel =
    liveStatus.dueCount > 0
      ? `Start Review (${liveStatus.dueCount} due)`
      : 'Open Review Session';

  tray.setToolTip(`${APP_NAME} — ${formatDueSummary(liveStatus)}`);

  const menu = Menu.buildFromTemplate([
    {
      label: `Open ${APP_NAME}`,
      click: () => showMainWindow(),
    },
    {
      label: dueLabel,
      click: () => showMainWindow('open-review'),
    },
    {
      label: 'Add New Topic',
      click: () => showMainWindow('new-topic'),
    },
    { type: 'separator' },
    {
      label: 'Launch at Windows Startup',
      type: 'checkbox',
      checked: Boolean(desktopSettings && desktopSettings.launchAtStartup),
      click: (item) => updateDesktopSetting({ launchAtStartup: item.checked }),
    },
    {
      label: 'Minimize to Tray on Close',
      type: 'checkbox',
      checked: Boolean(desktopSettings && desktopSettings.minimizeToTray),
      click: (item) => updateDesktopSetting({ minimizeToTray: item.checked }),
    },
    {
      label: 'Background Daily Reminders',
      type: 'checkbox',
      checked: Boolean(desktopSettings && desktopSettings.backgroundReminders),
      click: (item) => updateDesktopSetting({ backgroundReminders: item.checked }),
    },
    { type: 'separator' },
    {
      label: 'Open Daily Snapshots Folder',
      click: openSnapshotsFolder,
    },
    {
      label: 'Open Data Folder',
      click: () => shell.openPath(app.getPath('userData')),
    },
    { type: 'separator' },
    {
      label: `Quit ${APP_NAME}`,
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(menu);
}

function createTray() {
  if (tray) return;
  try {
    const iconImg = nativeImage.createFromPath(getAppIconPath());
    tray = new Tray(process.platform === 'win32' ? iconImg : iconImg.resize({ width: 16, height: 16 }));
    tray.on('click', () => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      if (mainWindow.isVisible() && mainWindow.isFocused()) {
        mainWindow.hide();
      } else {
        showMainWindow();
      }
    });
    tray.on('double-click', () => showMainWindow());
    updateTrayMenu();
  } catch {
    tray = null;
  }
}

function buildAppMenu() {
  const template = [
    {
      label: 'File',
      submenu: [
        {
          label: 'New Topic',
          click: () => showMainWindow('new-topic'),
        },
        {
          label: 'Start Review',
          click: () => showMainWindow('open-review'),
        },
        { type: 'separator' },
        {
          label: 'Save Local Backup Now',
          click: async () => {
            await syncMirrorFromRenderer(mainWindow);
            if (mainWindow && !mainWindow.isDestroyed()) {
              dialog.showMessageBox(mainWindow, {
                type: 'info',
                title: APP_NAME,
                message: 'Local backup & daily snapshot saved',
                detail: `Saved to:\n${app.getPath('userData')}`,
              });
            }
          },
        },
        {
          label: 'Open Daily Snapshots Folder',
          click: openSnapshotsFolder,
        },
        {
          label: 'Open Data Folder',
          click: () => shell.openPath(app.getPath('userData')),
        },
        { type: 'separator' },
        {
          label: 'Launch at Windows Startup',
          type: 'checkbox',
          checked: Boolean(desktopSettings && desktopSettings.launchAtStartup),
          click: (item) => updateDesktopSetting({ launchAtStartup: item.checked }),
        },
        {
          label: 'Minimize to Tray on Close',
          type: 'checkbox',
          checked: Boolean(desktopSettings && desktopSettings.minimizeToTray),
          click: (item) => updateDesktopSetting({ minimizeToTray: item.checked }),
        },
        {
          label: 'Background Daily Reminders',
          type: 'checkbox',
          checked: Boolean(desktopSettings && desktopSettings.backgroundReminders),
          click: (item) => updateDesktopSetting({ backgroundReminders: item.checked }),
        },
        { type: 'separator' },
        {
          label: `Quit ${APP_NAME}`,
          accelerator: 'Alt+F4',
          click: () => {
            isQuitting = true;
            app.quit();
          },
        },
      ],
    },
    {
      // Keep Cut/Copy/Paste/Select All; omit Undo/Redo accelerators here so Ctrl+Z/Ctrl+Y
      // work natively in inputs AND trigger SynapseMind's graph undo/redo outside inputs.
      label: 'Edit',
      submenu: [
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        {
          label: 'Fit All Neurons',
          click: () => showMainWindow('fit-view'),
        },
        { type: 'separator' },
        {
          label: 'Reload',
          accelerator: 'F5',
          click: () => mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents.reload(),
        },
        {
          label: 'Force Reload',
          accelerator: 'CmdOrCtrl+Shift+R',
          click: () => mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents.reloadIgnoringCache(),
        },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        { type: 'separator' },
        { role: 'toggleDevTools' },
      ],
    },
    {
      label: 'Help',
      submenu: [
        {
          label: `About ${APP_NAME}`,
          click: () => {
            dialog.showMessageBox(mainWindow, {
              type: 'info',
              title: `About ${APP_NAME}`,
              message: `${APP_NAME} v${app.getVersion()}`,
              detail: [
                'Neural knowledge map & spaced-repetition desktop app.',
                '',
                `Local origin: ${appOrigin}`,
                `Data folder: ${app.getPath('userData')}`,
                `Daily snapshots: ${getSnapshotsDir(app.getPath('userData'))}`,
              ].join('\n'),
            });
          },
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function configureSession(origin) {
  const ses = session.defaultSession;

  const allowedPermissions = new Set([
    'notifications',
    'clipboard-read',
    'clipboard-sanitized-write',
  ]);

  ses.setPermissionRequestHandler((webContents, permission, callback) => {
    try {
      const reqOrigin = new URL(webContents.getURL()).origin;
      callback(reqOrigin === origin && allowedPermissions.has(permission));
    } catch {
      callback(false);
    }
  });

  ses.setPermissionCheckHandler((_webContents, permission, requestingOrigin) => {
    try {
      const reqOrigin = new URL(requestingOrigin).origin;
      return reqOrigin === origin && allowedPermissions.has(permission);
    } catch {
      return false;
    }
  });

  ses.on('will-download', (_event, item) => {
    const filename = item.getFilename() || 'SynapseMind-export';
    const ext = path.extname(filename).toLowerCase();
    const filters =
      ext === '.json'
        ? [{ name: 'JSON Backup', extensions: ['json'] }]
        : ext === '.ics'
          ? [{ name: 'Calendar File (.ics)', extensions: ['ics'] }]
          : [{ name: 'All Files', extensions: ['*'] }];

    item.setSaveDialogOptions({
      title: 'Save SynapseMind File',
      defaultPath: path.join(app.getPath('downloads'), filename),
      filters,
    });
  });
}

function isGoogleAuthUrl(urlStr) {
  try {
    const u = new URL(urlStr);
    return (
      u.protocol === 'https:' &&
      (u.hostname === 'accounts.google.com' || u.hostname.endsWith('.google.com'))
    );
  } catch {
    return false;
  }
}

async function createWindow() {
  const rootDir = path.join(__dirname, '..');
  const started = await startLocalServer(rootDir);
  localServer = started.server;
  appOrigin = `http://localhost:${started.port}`;

  const userDataDir = app.getPath('userData');
  desktopSettings = loadDesktopSettings(userDataDir);
  liveStatus = { ...liveStatus, ...countDueFromMirror(userDataDir) };

  configureSession(appOrigin);
  buildAppMenu();
  createTray();

  const winState = loadWindowState(userDataDir, screen.getAllDisplays());

  mainWindow = new BrowserWindow({
    width: winState.width,
    height: winState.height,
    x: winState.x,
    y: winState.y,
    minWidth: 760,
    minHeight: 540,
    title: APP_NAME,
    icon: getAppIconPath(),
    backgroundColor: '#080c14',
    show: false,
    autoHideMenuBar: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
    },
  });

  if (winState.isMaximized && !startedHidden) {
    mainWindow.maximize();
  }

  mainWindow.once('ready-to-show', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (!startedHidden) {
      mainWindow.show();
    }
  });

  // Enable native right-click copy/paste in text fields and notes
  mainWindow.webContents.on('context-menu', (_event, params) => {
    const items = [];
    if (params.isEditable) {
      items.push(
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { type: 'separator' },
        { role: 'selectAll' }
      );
    } else if (params.selectionText && params.selectionText.trim()) {
      items.push({ role: 'copy' });
    }
    if (items.length) {
      Menu.buildFromTemplate(items).popup({ window: mainWindow });
    }
  });

  // Handle popups: permit Google OAuth popups; open Markdown/external links in default browser
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isGoogleAuthUrl(url)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 520,
          height: 680,
          parent: mainWindow,
          icon: getAppIconPath(),
          autoHideMenuBar: true,
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        },
      };
    }
    if (url.startsWith('http://') || url.startsWith('https://')) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on('did-create-window', (childWin) => {
    const ua = getChromeLikeUserAgent(childWin.webContents.getUserAgent());
    childWin.webContents.setUserAgent(ua);
  });

  // Keep top-level navigation confined to our local app origin
  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    try {
      if (new URL(targetUrl).origin === appOrigin) return;
    } catch {
      // Fall through to prevent navigation
    }
    event.preventDefault();
    if (targetUrl.startsWith('http://') || targetUrl.startsWith('https://')) {
      shell.openExternal(targetUrl);
    }
  });

  // Persist window geometry (debounced) and mirror localStorage + snapshots safely to disk
  let boundsTimer = null;
  const scheduleSaveBounds = () => {
    clearTimeout(boundsTimer);
    boundsTimer = setTimeout(() => saveWindowState(userDataDir, mainWindow), 250);
  };
  mainWindow.on('resize', scheduleSaveBounds);
  mainWindow.on('move', scheduleSaveBounds);
  mainWindow.on('blur', () => {
    syncMirrorFromRenderer(mainWindow);
  });

  let closingWithSync = false;
  mainWindow.on('close', (event) => {
    clearTimeout(boundsTimer);
    saveWindowState(userDataDir, mainWindow);

    // Minimize to System Tray on X click unless quitting or disabled in File/Tray menu
    if (!isQuitting && tray && desktopSettings && desktopSettings.minimizeToTray) {
      event.preventDefault();
      syncMirrorFromRenderer(mainWindow);
      mainWindow.hide();
      if (!desktopSettings.trayNoticeShown) {
        desktopSettings.trayNoticeShown = true;
        saveDesktopSettings(userDataDir, desktopSettings);
        if (Notification.isSupported()) {
          new Notification({
            title: `${APP_NAME} is still running`,
            body: 'Minimized to the System Tray so daily review reminders keep working. Right-click the tray icon to quit.',
            icon: getPngIconPath(),
          }).show();
        }
      }
      return;
    }

    if (!closingWithSync) {
      event.preventDefault();
      closingWithSync = true;
      const timeout = new Promise((resolve) => setTimeout(resolve, 1500));
      Promise.race([syncMirrorFromRenderer(mainWindow), timeout]).finally(() => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.destroy();
        }
      });
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mirrorTimer = setInterval(() => {
    syncMirrorFromRenderer(mainWindow);
  }, 30000);

  // Check for daily background reminders 15s after launch and every 15 minutes thereafter
  setTimeout(checkBackgroundReminder, 15000);
  reminderTimer = setInterval(checkBackgroundReminder, 15 * 60 * 1000);

  await mainWindow.loadURL(started.url);
}

ipcMain.on('synapse:get-mirror', (event) => {
  event.returnValue = loadStorageMirror(app.getPath('userData'));
});

ipcMain.on('synapse:status', (_event, stats) => {
  if (!stats || typeof stats !== 'object') return;
  liveStatus = {
    dueCount: Number(stats.dueCount) || 0,
    readDueCount: Number(stats.readDueCount) || 0,
    totalNodes: Number(stats.totalNodes) || 0,
    streak: Number(stats.streak) || 0,
  };
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setTitle(
      liveStatus.dueCount > 0 ? `${APP_NAME} (${liveStatus.dueCount} due)` : APP_NAME
    );
  }
  updateTrayMenu();
});

app.on('before-quit', () => {
  isQuitting = true;
});

app.on('second-instance', () => {
  showMainWindow();
});

app.whenReady().then(() => {
  if (!gotLock) return;
  createWindow().catch((err) => {
    dialog.showErrorBox(`${APP_NAME} failed to start`, String(err && err.stack ? err.stack : err));
    app.quit();
  });
});

app.on('window-all-closed', () => {
  if (mirrorTimer) {
    clearInterval(mirrorTimer);
    mirrorTimer = null;
  }
  if (reminderTimer) {
    clearInterval(reminderTimer);
    reminderTimer = null;
  }
  if (tray && !tray.isDestroyed()) {
    tray.destroy();
    tray = null;
  }
  if (localServer) {
    localServer.close();
    localServer = null;
  }
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
