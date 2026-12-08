import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildCsp } from '../security/csp';

const require = createRequire(import.meta.url);
const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function loadDesktop(previousVersion?: string, opts?: { realFs?: boolean; listenError?: Error }) {
  const clearCache = vi.fn().mockResolvedValue(undefined);
  const quit = vi.fn();
  const showErrorBox = vi.fn();
  const listen = vi.fn();
  const windows: { loadURL: ReturnType<typeof vi.fn> }[] = [];
  class BrowserWindow {
    webContents = { setWindowOpenHandler: vi.fn(), on: vi.fn() };
    loadURL = vi.fn().mockResolvedValue(undefined);
    constructor() { windows.push(this); }
    static getAllWindows() { return windows; }
  }
  const setPermissionRequestHandler = vi.fn();
  const setPermissionCheckHandler = vi.fn();
  const writeFileSyncMock = vi.fn();
  const watchMock = vi.fn(() => ({ on: vi.fn(), close: vi.fn() }));
  const ipcHandlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  let responseHeaders: (target: string) => Record<string, string>;
  let staticHandlerOptions: { headers?: Record<string, string>; getResponseHeaders: typeof responseHeaders };
  const realStaticServer = require('../../scripts/staticServer.cjs') as {
    buildCspHeader: (o?: { airgap?: boolean }) => string;
  };
  const exported = { exports: {} as {
    refreshCacheForVersion: () => Promise<void>;
    startStaticServer: () => Promise<string>;
    configureSessionPermissions: () => void;
    registerFolderWatchIpc: () => void;
    isForbiddenWatchPath: (p: string) => boolean;
    stopFolderWatch: () => void;
    openWindow: () => Promise<void>;
  } };
  runInNewContext(readFileSync('desktop/main.cjs', 'utf8') +
    '\nmodule.exports = { refreshCacheForVersion, startStaticServer, configureSessionPermissions, registerFolderWatchIpc, isForbiddenWatchPath, stopFolderWatch, openWindow };', {
    module: exported,
    __dirname: path.resolve('desktop'),
    console,
    URL,
    setTimeout,
    clearTimeout,
    require: (id: string) => {
      if (id === 'electron') return {
        app: {
          requestSingleInstanceLock: () => false, quit, on() {},
          getVersion: () => '2.0.0', getPath: () => '/test-user-data',
        },
        BrowserWindow,
        dialog: { showErrorBox },
        shell: { openExternal: vi.fn() },
        ipcMain: {
          handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => {
            ipcHandlers.set(channel, handler);
          },
        },
        session: {
          defaultSession: {
            clearCache,
            setPermissionRequestHandler,
            setPermissionCheckHandler,
          },
        },
      };
      if (id === 'node:fs') {
        if (opts?.realFs) {
          const nodeFs = require('node:fs');
          return { ...nodeFs, watch: watchMock };
        }
        return {
          readFileSync: () => {
            if (previousVersion === undefined) throw new Error('Missing marker');
            return previousVersion;
          },
          writeFileSync: writeFileSyncMock,
          watch: watchMock,
        };
      }
      if (id === '../scripts/staticServer.cjs') return {
        hasIndexHtml: () => true,
        buildCspHeader: realStaticServer.buildCspHeader,
        createRequestHandler: (_root: string, options: typeof staticHandlerOptions) => {
          staticHandlerOptions = options;
          responseHeaders = options.getResponseHeaders;
          return () => {};
        },
      };
      if (id === 'node:http') return {
        createServer: () => {
          let onError: (error: Error) => void = () => {};
          return {
            once(event: string, handler: (error: Error) => void) { if (event === 'error') onError = handler; },
            listen(port: number, host: string, callback: () => void) {
              listen(port, host);
              // Like Node: a failed bind is reported later through 'error', and the callback never runs.
              if (opts?.listenError) queueMicrotask(() => onError(opts.listenError!));
              else callback();
            },
            address: () => ({ port: 47182 }),
            close() {},
          };
        },
      };
      return require(id);
    },
  });
  // Loading the file without the single-instance lock quits once; count only what a test triggers.
  quit.mockClear();
  return {
    ...exported.exports,
    quit,
    showErrorBox,
    listen,
    windows,
    clearCache,
    setPermissionRequestHandler,
    setPermissionCheckHandler,
    writeFileSync: writeFileSyncMock,
    watchMock,
    ipcHandlers,
    getStaticHeaders: () => staticHandlerOptions?.headers ?? {},
    headers: (file: string) => responseHeaders(path.resolve('dist', file)),
  };
}

describe('desktop HTTP cache', () => {
  it('revalidates public resources while preserving immutable hashed bundles', async () => {
    const desktop = loadDesktop();
    await desktop.startStaticServer();
    for (const file of ['index.html', 'ocr/worker.min.js', 'ocr/core/tesseract-core-lstm.wasm.js',
      'models/Xenova/bge-small-en-v1.5/config.json', 'demo/manifest.json', 'demo/example.pdf']) {
      expect(desktop.headers(file)['Cache-Control']).toBe('no-cache');
    }
    expect(desktop.headers('assets/app-AbCd1234.js')['Cache-Control']).toContain('immutable');
    expect(desktop.headers('assets-other/script.js')['Cache-Control']).toBe('no-cache');
  });

  it.each([undefined, '1.0.0'])('invalidates existing HTTP resources for version %s', async (version) => {
    const desktop = loadDesktop(version);
    await desktop.refreshCacheForVersion();
    expect(desktop.clearCache).toHaveBeenCalledOnce();
    expect(desktop.writeFileSync).toHaveBeenCalledWith(
      path.join('/test-user-data', 'http-cache-version'), '2.0.0',
    );
  });

  it('preserves the HTTP cache when restarting the same release', async () => {
    const desktop = loadDesktop('2.0.0');
    await desktop.refreshCacheForVersion();
    expect(desktop.clearCache).not.toHaveBeenCalled();
    expect(desktop.writeFileSync).not.toHaveBeenCalled();
  });

  it('does not mark an unsuccessful invalidation as migrated', async () => {
    const desktop = loadDesktop('1.0.0');
    desktop.clearCache.mockRejectedValue(new Error('Cache busy'));
    await expect(desktop.refreshCacheForVersion()).rejects.toThrow('Cache busy');
    expect(desktop.writeFileSync).not.toHaveBeenCalled();
  });
});

describe('desktop window startup', () => {
  it('shows an error and quits instead of running windowless when the local server cannot listen', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const error = Object.assign(new Error('listen EADDRINUSE: address already in use 127.0.0.1:47182'), { code: 'EADDRINUSE' });
    const desktop = loadDesktop('2.0.0', { listenError: error });
    await expect(desktop.openWindow()).resolves.toBeUndefined();
    expect(desktop.showErrorBox).toHaveBeenCalledOnce();
    expect(desktop.showErrorBox.mock.calls[0][0]).toBe('Document Graph Explorer could not start');
    expect(desktop.showErrorBox.mock.calls[0][1]).toContain('Port 47182');
    expect(desktop.quit).toHaveBeenCalledOnce();
    expect(desktop.windows).toHaveLength(0);
    expect(consoleError).toHaveBeenCalledWith('Desktop startup failed:', error);
    consoleError.mockRestore();
  });

  it('reports any other startup failure with its own message', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const desktop = loadDesktop('1.0.0');
    desktop.clearCache.mockRejectedValue(new Error('Cache busy'));
    await desktop.openWindow();
    expect(desktop.showErrorBox).toHaveBeenCalledWith('Document Graph Explorer could not start', 'Cache busy');
    expect(desktop.quit).toHaveBeenCalledOnce();
    expect(desktop.listen).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it('creates one server and one window when activate fires while startup is still in flight', async () => {
    const desktop = loadDesktop('2.0.0');
    const first = desktop.openWindow();
    const second = desktop.openWindow();
    expect(second).toBe(first);
    await first;
    expect(desktop.listen).toHaveBeenCalledOnce();
    expect(desktop.listen).toHaveBeenCalledWith(47182, '127.0.0.1');
    expect(desktop.windows).toHaveLength(1);
    expect(desktop.windows[0].loadURL).toHaveBeenCalledWith('http://127.0.0.1:47182');
    expect(desktop.showErrorBox).not.toHaveBeenCalled();
    expect(desktop.quit).not.toHaveBeenCalled();
  });
});

describe('desktop security hardening', () => {
  it('emits full CSP and security headers from the local Electron server', async () => {
    const desktop = loadDesktop();
    await desktop.startStaticServer();
    expect(desktop.getStaticHeaders()).toMatchObject({
      'Content-Security-Policy': `${buildCsp({ airgap: false })}; frame-ancestors 'none'`,
      'X-Frame-Options': 'DENY',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=()',
    });
  });

  it('denies dangerous Electron permissions by default while allowing trusted clipboard write and read-only fileSystem', async () => {
    const desktop = loadDesktop();
    await desktop.startStaticServer();
    desktop.configureSessionPermissions();

    expect(desktop.setPermissionRequestHandler).toHaveBeenCalledOnce();
    const requestHandler = desktop.setPermissionRequestHandler.mock.calls[0][0] as (
      wc: { getURL?: () => string },
      perm: string,
      cb: (allowed: boolean) => void,
      details?: { requestingUrl?: string; fileAccessType?: string },
    ) => void;
    const trustedWc = { getURL: () => 'http://127.0.0.1:47182/' };
    const evilWc = { getURL: () => 'https://evil.example/' };

    const ask = (wc: { getURL?: () => string }, perm: string, details?: { requestingUrl?: string; fileAccessType?: string }) => {
      const cb = vi.fn();
      requestHandler(wc, perm, cb, details);
      return cb.mock.calls[0]?.[0];
    };

    expect(ask(trustedWc, 'media')).toBe(false);
    expect(ask(trustedWc, 'clipboard-read')).toBe(false);
    expect(ask(trustedWc, 'fileSystem', { fileAccessType: 'writable' })).toBe(false);
    expect(ask(evilWc, 'clipboard-sanitized-write')).toBe(false);
    expect(ask(evilWc, 'fileSystem', { fileAccessType: 'readable' })).toBe(false);
    expect(ask(trustedWc, 'clipboard-sanitized-write')).toBe(true);
    expect(ask(trustedWc, 'fileSystem', { fileAccessType: 'readable' })).toBe(true);

    expect(desktop.setPermissionCheckHandler).toHaveBeenCalledOnce();
    const checkHandler = desktop.setPermissionCheckHandler.mock.calls[0][0] as (
      wc: unknown,
      perm: string,
      origin: string,
      details?: { fileAccessType?: string },
    ) => boolean;
    expect(checkHandler(trustedWc, 'media', 'http://127.0.0.1:47182')).toBe(false);
    expect(checkHandler(trustedWc, 'fileSystem', 'http://127.0.0.1:47182', { fileAccessType: 'writable' })).toBe(false);
    expect(checkHandler(trustedWc, 'fileSystem', 'https://evil.example', { fileAccessType: 'readable' })).toBe(false);
    expect(checkHandler(trustedWc, 'fileSystem', 'http://127.0.0.1:47182', { fileAccessType: 'readable' })).toBe(true);
    expect(checkHandler(trustedWc, 'clipboard-sanitized-write', 'http://127.0.0.1:47182')).toBe(true);
  });

  it('rejects untrusted IPC origins and root/system/non-directory paths in folder-watch handlers', async () => {
    const desktop = loadDesktop(undefined, { realFs: true });
    await desktop.startStaticServer();
    desktop.registerFolderWatchIpc();

    const startHandler = desktop.ipcHandlers.get('folder-watch:start')!;
    const stopHandler = desktop.ipcHandlers.get('folder-watch:stop')!;

    const dir = mkdtempSync(path.join(tmpdir(), 'dge-watch-ok-'));
    tempDirs.push(dir);
    const filePath = path.join(dir, 'doc.txt');
    writeFileSync(filePath, 'hello');
    const badSymlink = path.join(dir, 'etc-link');
    symlinkSync('/etc', badSymlink);

    const trustedEvent = { senderFrame: { url: 'http://127.0.0.1:47182/' }, sender: { isDestroyed: () => false, send: vi.fn() } };
    const evilEvent = { senderFrame: { url: 'https://evil.example/' }, sender: { isDestroyed: () => false, send: vi.fn() } };
    const missingFrameEvent = { sender: { isDestroyed: () => false, send: vi.fn() } };

    // Untrusted origins are rejected for both start and stop
    expect(startHandler(evilEvent, dir)).toBe(false);
    expect(startHandler(missingFrameEvent, dir)).toBe(false);
    expect(stopHandler(evilEvent)).toBe(false);
    expect(desktop.watchMock).not.toHaveBeenCalled();

    // Root, system, relative, regular file, and symlink-to-system paths are rejected
    for (const badPath of ['/', '/etc', '/usr', '/Users', '/System', './relative', filePath, badSymlink, `${dir}\0evil`]) {
      expect(startHandler(trustedEvent, badPath)).toBe(false);
    }
    expect(desktop.isForbiddenWatchPath('C:\\')).toBe(true);
    expect(desktop.isForbiddenWatchPath('C:\\Windows\\System32')).toBe(true);
    expect(desktop.isForbiddenWatchPath('\\\\?\\C:\\Windows\\System32')).toBe(true);
    expect(desktop.isForbiddenWatchPath('\\\\.\\C:\\Windows')).toBe(true);
    expect(desktop.isForbiddenWatchPath('\\\\server\\share')).toBe(true);
    expect(desktop.isForbiddenWatchPath('//server/share')).toBe(true);
    expect(desktop.isForbiddenWatchPath('\\\\?\\UNC\\server\\share')).toBe(true);
    expect(desktop.watchMock).not.toHaveBeenCalled();

    // Legitimate user directory from trusted origin succeeds
    expect(startHandler(trustedEvent, dir)).toBe(true);
    expect(desktop.watchMock).toHaveBeenCalledOnce();
    expect(stopHandler(trustedEvent)).toBe(true);
    desktop.stopFolderWatch();
  });
});
