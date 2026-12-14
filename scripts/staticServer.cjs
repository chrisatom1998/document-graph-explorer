// Shared static-file-serving core, consumed by scripts/serve.mjs (dev/local
// launcher), scripts/serve-exe.cjs (packaged Windows .exe, Node SEA), and
// desktop/main.cjs (Electron's local server for the built app). CommonJS so
// all three can require() it without a build step (the SEA build bundles it
// with esbuild because a SEA main script can only require() builtins).
//
// Binds/serves are the caller's job; this module only resolves request paths
// safely and answers them. Node builtins ONLY — no npm packages.
'use strict';

const path = require('node:path');
const { existsSync, statSync, createReadStream } = require('node:fs');

const MIME_TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.gif': 'image/gif',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.onnx': 'application/octet-stream',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm', // required for WASM streaming instantiation
  '.webmanifest': 'application/manifest+json',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.xml': 'application/xml; charset=utf-8',
  '.zip': 'application/zip',
};

/** Content-Type for a request path, keyed off its extension. Unknown -> octet-stream. */
function contentTypeFor(pathname) {
  const ext = path.extname(pathname).toLowerCase();
  return MIME_TYPES[ext] || 'application/octet-stream';
}

/**
 * Resolve a request path to an absolute file path INSIDE `root`, or `null` if
 * the request tries to escape it (`..` traversal, an encoded traversal like
 * `..%2f`, an absolute-path injection, or malformed percent-encoding). Fails
 * closed: anything not provably inside `root` after normalization is
 * rejected, and a decode failure is caught rather than left to throw.
 */
function resolveSafe(root, urlPath) {
  const rootAbs = path.resolve(root);

  let decoded;
  try {
    decoded = decodeURIComponent((urlPath || '').split('?')[0].split('#')[0]);
  } catch {
    return null; // malformed percent-encoding
  }

  const rel = decoded === '/' || decoded === '' ? 'index.html' : decoded.replace(/^[/\\]+/, '');
  if (path.isAbsolute(rel)) return null; // e.g. decoded to a drive-absolute path

  const target = path.normalize(path.join(rootAbs, rel));
  const prefix = rootAbs.endsWith(path.sep) ? rootAbs : rootAbs + path.sep;
  if (target !== rootAbs && !target.startsWith(prefix)) return null;

  return target;
}

const DEFAULT_SECURITY_HEADERS = {
  // Apply to pages and nested workers: ONNX shares WASM memory only on
  // isolated hosts. Explicit host overrides can retain one-thread operation.
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy':
    'camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=()',
};

/**
 * Full HTTP Content-Security-Policy header matching `src/security/csp.ts`'s
 * `buildCsp({ airgap })` plus `frame-ancestors 'none'`. Emitted on EVERY HTTP
 * response (not just index.html's <meta> tag) because HTTP-loaded Web Workers
 * do not inherit document <meta> CSP under CSP3 and only enforce the CSP
 * response header on the worker script itself.
 */
function buildCspHeader({ airgap = false } = {}) {
  const connectSrc = airgap
    ? "connect-src 'self' blob:"
    : "connect-src 'self' blob: https://openrouter.ai http://127.0.0.1:11434 http://localhost:11434 wss://signaling.yjs.dev";
  return [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval' blob:",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "media-src 'self' blob:",
    connectSrc,
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}

function defaultLog() {
  // No-op by default (e.g. a desktop app has no console to log request lines to).
}

/**
 * Build a request handler `(req, res) => void` that serves static files from
 * `root`, safely.
 *
 * Options:
 * - airgap: when true, emit the air-gapped CSP header (`connect-src 'self' blob:`,
 *   no external hosts). Defaults to false.
 * - headers: static response headers set on every response (e.g. security headers),
 *   merged over DEFAULT_SECURITY_HEADERS and the computed Content-Security-Policy.
 * - spaFallback: when the resolved path is missing/a directory, serve
 *   `index.html` instead of 404ing (single-page-app rewrite). Off by default.
 * - getResponseHeaders(target, ext): per-response extra headers (e.g. Cache-Control),
 *   computed from the file that actually ends up being served.
 * - log(req, status): called once per handled request.
 */
function createRequestHandler(root, options = {}) {
  const { airgap = false, spaFallback = false, getResponseHeaders, log = defaultLog } = options;
  const headers = {
    ...DEFAULT_SECURITY_HEADERS,
    'Content-Security-Policy': buildCspHeader({ airgap }),
    ...options.headers,
  };
  const rootAbs = path.resolve(root);

  return function handleRequest(req, res) {
    for (const [name, value] of Object.entries(headers)) {
      res.setHeader(name, value);
    }

    let target = resolveSafe(rootAbs, req.url || '/');
    if (target === null) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('403 Forbidden');
      log(req, 403);
      return;
    }

    let stats;
    try {
      stats = statSync(target);
    } catch {
      stats = null;
    }

    if ((!stats || stats.isDirectory()) && spaFallback) {
      const fallback = path.join(rootAbs, 'index.html');
      try {
        stats = statSync(fallback);
        target = fallback;
      } catch {
        stats = null;
      }
    }

    if (!stats || stats.isDirectory()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 Not Found');
      log(req, 404);
      return;
    }

    const ext = path.extname(target).toLowerCase();
    const extraHeaders = getResponseHeaders ? getResponseHeaders(target, ext) : {};
    // Large, local ONNX weights otherwise take thousands of 64 KiB reads and
    // chunked writes. Let the browser size its buffer before the transfer.
    const model = ext === '.onnx' && stats.isFile();

    // The 'error' handler is load-bearing: an unhandled 'error' event on the
    // read stream (file deleted between statSync and here, transient I/O
    // fault) is an uncaught exception that would kill the whole server.
    // writeHead is deferred to 'open' so an open-time failure can still
    // answer 500.
    const stream = createReadStream(target, model ? { highWaterMark: 1024 * 1024 } : undefined);
    stream.once('open', () => {
      res.writeHead(200, { 'Content-Type': contentTypeFor(target), ...(model ? { 'Content-Length': stats.size } : {}), ...extraHeaders });
      log(req, 200);
    });
    stream.on('error', (err) => {
      console.error(`serve: read error for ${req.url}: ${err.message}`);
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('500 Internal Server Error');
        log(req, 500);
      } else {
        res.destroy(); // mid-stream failure: truncate the response, keep serving
      }
    });
    stream.pipe(res);
  };
}

/** Whether `root/index.html` exists — the standard "is there a build here?" check. */
function hasIndexHtml(root) {
  return existsSync(path.join(root, 'index.html'));
}

module.exports = {
  MIME_TYPES,
  DEFAULT_SECURITY_HEADERS,
  buildCspHeader,
  contentTypeFor,
  resolveSafe,
  createRequestHandler,
  hasIndexHtml,
};
