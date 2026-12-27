const path = require('path');
const {
  app,
  BrowserWindow,
  Menu,
  dialog,
  ipcMain,
  screen,
  session,
  shell,
} = require('electron');
const { startLocalServer } = require('./server');
const {
  STORAGE_PREFIX,
  loadStorageMirror,
  saveStorageMirror,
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

let mainWindow = null;
let localServer = null;
let appOrigin = '';
let mirrorTimer = null;

function getAppIconPath() {
  const iconFile = process.platform === 'win32' ? 'icon.ico' : 'icon.png';
  return path.join(__dirname, '..', 'assets', iconFile);
}

function getChromeLikeUserAgent(defaultUa) {
  return defaultUa
    .replace(/\sElectron\/[^\s]+/g, '')
    .replace(/\sSynapseMind\/[^\s]+/g, '');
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

function buildAppMenu() {
  const template = [
    {
      label: 'File',
      submenu: [
        {
          label: 'Open Data Folder',
          click: () => {
            shell.openPath(app.getPath('userData'));
          },
        },
        {
          label: 'Save Local Backup Now',
          click: async () => {
            await syncMirrorFromRenderer(mainWindow);
            if (mainWindow && !mainWindow.isDestroyed()) {
              dialog.showMessageBox(mainWindow, {
                type: 'info',
                title: APP_NAME,
                message: 'Local backup saved',
                detail: `Saved to:\n${app.getPath('userData')}`,
              });
            }
          },
        },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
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

  // Allow notifications and clipboard access for SynapseMind's local origin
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

  // Native Save As dialog for JSON backups and .ics calendar exports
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

  configureSession(appOrigin);
  buildAppMenu();

  const userDataDir = app.getPath('userData');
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

  if (winState.isMaximized) {
    mainWindow.maximize();
  }

  mainWindow.once('ready-to-show', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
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

  // Handle popups: permit Google OAuth popups; open other external links in default browser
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

  // Persist window geometry (debounced) and mirror localStorage safely to disk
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

  await mainWindow.loadURL(started.url);
}

ipcMain.on('synapse:get-mirror', (event) => {
  event.returnValue = loadStorageMirror(app.getPath('userData'));
});

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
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
  if (localServer) {
    localServer.close();
    localServer = null;
  }
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
