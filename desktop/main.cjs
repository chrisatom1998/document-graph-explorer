const { app, BrowserWindow, dialog, ipcMain, session, shell } = require('electron');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const staticServer = require('../scripts/staticServer.cjs');
const { createRequestHandler, hasIndexHtml } = staticServer;

// Fixed port: the renderer's origin (http://127.0.0.1:<port>) is what
// Chromium partitions IndexedDB/localStorage by. A random port per launch
// would put every session's saved graph/settings behind a brand-new origin,
// making them invisible next time the app opens even though the data is
// still on disk. Keeping this port stable is what makes data persist across
// closing and reopening the app.
const LOCAL_SERVER_PORT = 47182;

const DESKTOP_SECURITY_HEADERS = {
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy':
    'camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=()',
};

let server;
let appOrigin = null;

function isTrustedOrigin(urlOrOrigin) {
  if (!appOrigin || typeof urlOrOrigin !== 'string' || !urlOrOrigin) return false;
  try {
    return new URL(urlOrOrigin).origin === appOrigin;
  } catch {
    return false;
  }
}

function isAllowedDesktopPermission(permission, origin, details) {
  if (!isTrustedOrigin(origin)) return false;
  if (permission === 'clipboard-sanitized-write') return true;
  // Read-only File System Access API is required for watched-folder scans/reconnects.
  // Do not gate on details.isMainFrame (Chromium sets it to false for 'fileSystem' checks).
  if (permission === 'fileSystem') return details?.fileAccessType !== 'writable';
  return false;
}

// Deny all Chromium permission requests/checks by default (camera, microphone,
// geolocation, notifications, USB, HID, serial, clipboard-read, etc.) while
// allowing trusted same-origin clipboard writes and read-only folder access.
function configureSessionPermissions(targetSession = session.defaultSession) {
  targetSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const origin = details?.requestingUrl || webContents?.getURL?.();
    callback(isAllowedDesktopPermission(permission, origin, details));
  });
  targetSession.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => {
    const origin = requestingOrigin || webContents?.getURL?.();
    return isAllowedDesktopPermission(permission, origin, details);
  });
}

// ---------------------------------------------------------------------------
// Native folder watching. One watch at a time (the renderer watches at most
// one folder per active corpus). Events are debounced and collapsed into a
// bare "something changed" ping — the renderer re-runs its normal
// File System Access scan to find out what, so the two code paths can never
// disagree about the folder's contents.
// ---------------------------------------------------------------------------
const FOLDER_CHANGE_DEBOUNCE_MS = 500;
let folderWatcher = null;
let folderChangeTimer = null;

const BLOCKED_POSIX_TREES = [
  '/bin',
  '/boot',
  '/dev',
  '/etc',
  '/lib',
  '/lib64',
  '/library',
  '/private/etc',
  '/private/var/db',
  '/private/var/root',
  '/proc',
  '/root',
  '/run',
  '/sbin',
  '/sys',
  '/system',
  '/usr',
  '/var/db',
  '/var/log',
  '/var/root',
  '/var/run',
];

const BLOCKED_POSIX_EXACT = new Set([
  '/',
  '/applications',
  '/home',
  '/media',
  '/mnt',
  '/opt',
  '/private',
  '/private/tmp',
  '/private/var',
  '/srv',
  '/tmp',
  '/users',
  '/var',
  '/volumes',
]);

const BLOCKED_WIN_TREES = [
  '/windows',
  '/program files',
  '/program files (x86)',
  '/programdata',
  '/system volume information',
  '/$recycle.bin',
];

const BLOCKED_WIN_EXACT = new Set(['/', '/users']);

function isTrustedIpcSender(event) {
  if (!appOrigin) return false;
  const frameUrl = event?.senderFrame?.url;
  if (typeof frameUrl !== 'string' || !frameUrl) return false;
  try {
    return new URL(frameUrl).origin === appOrigin;
  } catch {
    return false;
  }
}

/** Reject filesystem roots and OS/system trees that should never be watched. */
function isForbiddenWatchPath(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath || rawPath.includes('\0')) return true;

  // Strip Windows extended-length / device prefixes (\\?\, \\.\, \\?\UNC\ and slash variants)
  let candidate = rawPath;
  if (/^[\\/]{2}[?.][\\/]unc[\\/]/i.test(candidate)) {
    candidate = `//${candidate.replace(/^[\\/]{2}[?.][\\/]unc[\\/]/i, '')}`;
  } else if (/^[\\/]{2}[?.][\\/]/.test(candidate)) {
    candidate = candidate.replace(/^[\\/]{2}[?.][\\/]/, '');
  }

  // Windows drive-letter path (e.g. C:\, C:\Windows\System32, \\?\C:\Windows\System32)
  if (/^[a-zA-Z]:(?:[\\/]|$)/.test(candidate)) {
    const rest = candidate.slice(2).replace(/\\/g, '/');
    const normalized = path.posix.normalize(rest.startsWith('/') ? rest : `/${rest}`);
    const trimmed = normalized.length > 1 ? normalized.replace(/\/+$/, '') : normalized;
    const lower = trimmed.toLowerCase();
    if (BLOCKED_WIN_EXACT.has(lower)) return true;
    return BLOCKED_WIN_TREES.some((tree) => lower === tree || lower.startsWith(`${tree}/`));
  }

  // Windows UNC root (e.g. \\server\share, //server/share, \\?\UNC\server\share)
  if (/^[\\/]{2}[^\\/]+[\\/][^\\/]+[\\/]?$/.test(candidate)) return true;

  // POSIX path
  const normalized = path.posix.normalize(candidate.replace(/\\/g, '/'));
  const trimmed = normalized.length > 1 ? normalized.replace(/\/+$/, '') : normalized;
  const lower = trimmed.toLowerCase();
  if (BLOCKED_POSIX_EXACT.has(lower)) return true;
  return BLOCKED_POSIX_TREES.some((tree) => lower === tree || lower.startsWith(`${tree}/`));
}

function resolveWatchableFolder(absolutePath) {
  if (typeof absolutePath !== 'string' || !absolutePath || absolutePath.includes('\0')) return null;
  if (!path.isAbsolute(absolutePath)) return null;
  if (isForbiddenWatchPath(absolutePath)) return null;

  let realPath;
  let stat;
  try {
    realPath = fs.realpathSync(absolutePath);
    if (isForbiddenWatchPath(realPath)) return null;
    stat = fs.statSync(realPath);
  } catch {
    return null;
  }
  if (!stat.isDirectory()) return null;
  return realPath;
}

function stopFolderWatch() {
  if (folderChangeTimer) clearTimeout(folderChangeTimer);
  folderChangeTimer = null;
  if (folderWatcher) folderWatcher.close();
  folderWatcher = null;
}

function registerFolderWatchIpc() {
  ipcMain.handle('folder-watch:start', (event, absolutePath) => {
    if (!isTrustedIpcSender(event)) return false;
    stopFolderWatch();
    const watchPath = resolveWatchableFolder(absolutePath);
    if (!watchPath) return false;
    try {
      // recursive: supported natively on macOS and Windows. If the platform
      // refuses, the renderer's polling loop still covers the folder.
      folderWatcher = fs.watch(watchPath, { recursive: true }, () => {
        if (folderChangeTimer) clearTimeout(folderChangeTimer);
        folderChangeTimer = setTimeout(() => {
          folderChangeTimer = null;
          if (!event.sender.isDestroyed()) event.sender.send('folder-watch:changed');
        }, FOLDER_CHANGE_DEBOUNCE_MS);
      });
      // A deleted/unmounted watch root errors rather than crashing the app;
      // the renderer's next poll reports the folder state as usual.
      folderWatcher.on('error', () => stopFolderWatch());
    } catch {
      folderWatcher = null;
      return false;
    }
    return true;
  });

  ipcMain.handle('folder-watch:stop', (event) => {
    if (!isTrustedIpcSender(event)) return false;
    stopFolderWatch();
    return true;
  });
}

function resolveDistPath() {
  return path.join(__dirname, '..', 'dist');
}

async function refreshCacheForVersion() {
  const version = app.getVersion();
  const marker = path.join(app.getPath('userData'), 'http-cache-version');
  let previousVersion;
  try {
    previousVersion = fs.readFileSync(marker, 'utf8');
  } catch {
    // An absent/unreadable marker also migrates caches from older releases.
  }
  if (previousVersion === version) return;
  // Old immutable responses never reach the server to see corrected headers.
  // Clear only HTTP resources; IndexedDB and saved settings remain intact.
  await session.defaultSession.clearCache();
  try {
    fs.writeFileSync(marker, version);
  } catch (error) {
    console.warn(`Unable to record HTTP cache version; next launch will retry: ${error.message}`);
  }
}

/** Only http(s) links may be handed off to the OS's default browser. */
function isAllowedExternalUrl(url) {
  try {
    const protocol = new URL(url).protocol;
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

function startStaticServer() {
  return new Promise((resolve, reject) => {
    const distPath = resolveDistPath();

    if (!hasIndexHtml(distPath)) {
      reject(new Error(`Missing built app at ${distPath}. Run "npm run build" first.`));
      return;
    }

    const securityHeaders = {
      ...DESKTOP_SECURITY_HEADERS,
      ...(typeof staticServer.buildCspHeader === 'function'
        ? { 'Content-Security-Policy': staticServer.buildCspHeader({ airgap: false }) }
        : {}),
    };

    const handleRequest = createRequestHandler(distPath, {
      airgap: false,
      spaFallback: true,
      headers: securityHeaders,
      getResponseHeaders: (target) => ({
        // Only Vite's content-addressed assets remain valid across upgrades.
        'Cache-Control': target.startsWith(path.join(distPath, 'assets') + path.sep)
          ? 'public, max-age=31536000, immutable'
          : 'no-cache',
      }),
    });

    server = http.createServer(handleRequest);

    server.once('error', (error) => {
      // Never keep a server that failed to listen (port taken, no permission).
      server = undefined;
      reject(error);
    });
    server.listen(LOCAL_SERVER_PORT, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        reject(new Error('Unable to determine local desktop server port.'));
        return;
      }
      const url = `http://127.0.0.1:${address.port}`;
      appOrigin = new URL(url).origin;
      resolve(url);
    });
  });
}

async function createWindow() {
  await refreshCacheForVersion();
  const startUrl = await startStaticServer();
  const windowOrigin = new URL(startUrl).origin;
  appOrigin = windowOrigin;
  const mainWindow = new BrowserWindow({
    width: 1440,
    height: 960,
    minWidth: 1100,
    minHeight: 700,
    backgroundColor: '#07131f',
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, 'preload.cjs'),
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternalUrl(url)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  // The app never legitimately navigates away from its own local origin —
  // clicking/following a link should open externally (handled above), not
  // navigate the app window itself. Block anything else outright.
  mainWindow.webContents.on('will-navigate', (event, url) => {
    let navOrigin;
    try {
      navOrigin = new URL(url).origin;
    } catch {
      event.preventDefault();
      return;
    }
    if (navOrigin !== windowOrigin) {
      event.preventDefault();
    }
  });

  await mainWindow.loadURL(startUrl);
}

// Without this the app kept running with no window and no message when the
// local server could not start (most often: LOCAL_SERVER_PORT already taken).
function reportStartupFailure(error) {
  const reason = error && error.code === 'EADDRINUSE'
    ? `Port ${LOCAL_SERVER_PORT} on this computer is already in use by another program. Close that program and open the app again.`
    : (error && error.message) || String(error);
  console.error('Desktop startup failed:', error);
  dialog.showErrorBox('Document Graph Explorer could not start', reason);
  app.quit();
}

// One window/server creation at a time. 'activate' can fire while the first
// createWindow() is still waiting for the server to listen; a second call
// would listen on the same port again, fail, and overwrite `server`.
let windowCreation = null;
function openWindow() {
  if (!windowCreation) {
    windowCreation = createWindow()
      .catch(reportStartupFailure)
      .finally(() => {
        windowCreation = null;
      });
  }
  return windowCreation;
}

// Only one instance should ever bind LOCAL_SERVER_PORT. A second launch
// (e.g. double-clicking the app again) focuses the existing window instead
// of racing for the port or spawning a second server.
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const [existing] = BrowserWindow.getAllWindows();
    if (existing) {
      if (existing.isMinimized()) existing.restore();
      existing.focus();
    }
  });

  app.whenReady().then(() => {
    configureSessionPermissions();
    registerFolderWatchIpc();
    void openWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        void openWindow();
      }
    });
  });
}

// Quit fully when the window closes, even on macOS — the app shouldn't
// linger in the Dock/menu bar after the user closes its only window.
app.on('window-all-closed', () => {
  app.quit();
});

app.on('before-quit', () => {
  stopFolderWatch();
  if (server) {
    server.close();
  }
});
