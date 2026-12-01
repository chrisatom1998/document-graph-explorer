// Post-build gate for `npm run build:airgap`: fails the build if the shipped
// CSP allows any external host — both in index.html's <meta> tag AND on HTTP
// responses from the local static server (including Web Worker scripts, which
// do not inherit document <meta> CSP under CSP3). The airgap guarantee is
// enforced here, not trusted. No dependencies — plain Node ESM.
import { once } from 'node:events';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { Writable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildCspHeader, createRequestHandler } from './staticServer.cjs';

const distAirgapDir = fileURLToPath(new URL('../dist-airgap', import.meta.url));
const htmlUrl = new URL('../dist-airgap/index.html', import.meta.url);

// Validate every directive, including default-src fallbacks. A URL regex alone
// misses bare hostnames, wildcards and network schemes such as https:.
const LOCAL_SOURCES = ["'self'", "'none'", 'blob:', 'data:'];
const SAFE_SOURCES = new Map([
  ...['default-src', 'connect-src', 'img-src', 'font-src', 'media-src', 'worker-src',
    'child-src', 'frame-src', 'object-src', 'manifest-src', 'prefetch-src']
    .map((directive) => [directive, new Set(LOCAL_SOURCES)]),
  ...['script-src', 'script-src-elem', 'script-src-attr']
    .map((directive) => [directive, new Set([...LOCAL_SOURCES, "'wasm-unsafe-eval'"])]),
  ...['style-src', 'style-src-elem', 'style-src-attr']
    .map((directive) => [directive, new Set([...LOCAL_SOURCES, "'unsafe-inline'"])]),
  ...['base-uri', 'form-action', 'frame-ancestors']
    .map((directive) => [directive, new Set(["'self'", "'none'"])]),
]);

export function decodeHtmlAttribute(value) {
  return value.replace(/&(#\d+|#x[\da-f]+|amp|apos|gt|lt|quot);/gi, (_match, entity) => {
    const normalized = entity.toLowerCase();
    if (normalized.startsWith('#x')) return String.fromCodePoint(Number.parseInt(normalized.slice(2), 16));
    if (normalized.startsWith('#')) return String.fromCodePoint(Number.parseInt(normalized.slice(1), 10));
    return { amp: '&', apos: "'", gt: '>', lt: '<', quot: '"' }[normalized];
  });
}

export function extractCspFromHtml(html) {
  const match = html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]*)"/i);
  return match ? decodeHtmlAttribute(match[1]) : null;
}

export function getAirgapCspFailure(csp) {
  const seen = new Set();
  for (const entry of csp.split(';')) {
    const tokens = entry.trim().split(/\s+/);
    if (!tokens[0]) continue;
    const directive = tokens.shift().toLowerCase();
    if (seen.has(directive)) return `duplicate airgap CSP directive: ${directive}`;
    seen.add(directive);
    const allowed = SAFE_SOURCES.get(directive);
    if (!allowed) return `unsupported airgap CSP directive: ${directive}`;
    if (tokens.length === 0) return `empty airgap CSP directive: ${directive}`;
    const unsafe = tokens.filter((token) => !allowed.has(token));
    if (unsafe.length > 0) {
      return `non-local or unsupported ${directive} source(s): ${unsafe.join(' ')}\n  ${csp}`;
    }
  }
  for (const required of ['default-src', 'connect-src']) {
    if (!seen.has(required)) return `missing required airgap CSP directive: ${required}`;
  }
  return null;
}

function collectWorkerUrls(rootDir) {
  const urls = [];
  const stack = [rootDir];
  while (stack.length > 0) {
    const dir = stack.pop();
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
        continue;
      }
      if (!entry.isFile()) continue;
      if (/worker.*\.(?:m?js)$/i.test(entry.name)) {
        const rel = relative(rootDir, fullPath).replaceAll('\\', '/');
        urls.push(`/${rel}`);
      }
    }
  }
  return urls.sort();
}

async function captureStaticResponse(handler, url) {
  const headers = {};
  let status = 0;
  const res = new Writable({
    write(_chunk, _encoding, callback) {
      callback();
    },
  });
  res.headersSent = false;
  res.setHeader = (name, value) => {
    headers[name.toLowerCase()] = String(value);
  };
  res.writeHead = (code, extra = {}) => {
    status = code;
    res.headersSent = true;
    for (const [name, value] of Object.entries(extra)) {
      headers[name.toLowerCase()] = String(value);
    }
  };
  const finished = once(res, 'finish');
  handler({ method: 'GET', url }, res);
  await finished;
  return { status, headers };
}

export function getAirgapHttpHeaderFailure(headers, url) {
  const csp = headers['content-security-policy'];
  if (!csp) return `missing Content-Security-Policy HTTP header on ${url}`;
  const cspFailure = getAirgapCspFailure(csp);
  if (cspFailure) return `unsafe Content-Security-Policy HTTP header on ${url}: ${cspFailure}`;
  if (headers['cross-origin-opener-policy'] !== 'same-origin') {
    return `missing or unexpected Cross-Origin-Opener-Policy on ${url}`;
  }
  if (headers['cross-origin-embedder-policy'] !== 'require-corp') {
    return `missing or unexpected Cross-Origin-Embedder-Policy on ${url}`;
  }
  return null;
}

export async function verifyAirgapStaticHeaders(rootDir = distAirgapDir) {
  const headerCspFailure = getAirgapCspFailure(buildCspHeader({ airgap: true }));
  if (headerCspFailure) {
    return { checkedUrls: [], failure: `staticServer airgap CSP header failed: ${headerCspFailure}` };
  }

  const workerUrls = collectWorkerUrls(rootDir);
  const urlsToCheck = ['/', ...workerUrls];
  const handler = createRequestHandler(rootDir, { airgap: true });

  for (const url of urlsToCheck) {
    const { status, headers } = await captureStaticResponse(handler, url);
    if (status !== 200) {
      return { checkedUrls: urlsToCheck, failure: `expected HTTP 200 for ${url}, got ${status}` };
    }
    const failure = getAirgapHttpHeaderFailure(headers, url);
    if (failure) {
      return { checkedUrls: urlsToCheck, failure };
    }
  }
  return { checkedUrls: urlsToCheck, failure: null };
}

async function run() {
  let html;
  try {
    html = readFileSync(htmlUrl, 'utf8');
  } catch {
    console.error('verify-airgap: dist-airgap/index.html not found — run the airgap build first.');
    process.exit(1);
  }

  const csp = extractCspFromHtml(html);
  if (!csp) {
    console.error('verify-airgap: FAIL — no CSP <meta> found in dist-airgap/index.html.');
    process.exit(1);
  }

  const failure = getAirgapCspFailure(csp);
  if (failure) {
    console.error('verify-airgap: FAIL — ' + failure);
    process.exit(1);
  }

  const staticCheck = await verifyAirgapStaticHeaders(distAirgapDir);
  if (staticCheck.failure) {
    console.error('verify-airgap: FAIL — ' + staticCheck.failure);
    process.exit(1);
  }

  console.log(
    `verify-airgap: OK — airgap CSP has no external host (verified index.html + ${staticCheck.checkedUrls.length} static/worker HTTP response(s)).\n  ${csp}`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await run();
}
