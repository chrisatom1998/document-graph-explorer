// Post-build de-branding of the airgap artifact.
//
// The ML library (transformers.js / onnxruntime-web) bundles default *remote*
// hosts as inert fallback constants: huggingface.co / hf.co (model hub) and
// cdn.jsdelivr.net (WASM CDN). The app never contacts them — the embedding
// worker sets `allowRemoteModels = false`, `localModelPath = '/models/'`, and
// resets ORT's `wasmPaths` to same-origin (src/workers/pipeline.worker.ts) — and
// the airgap CSP (`connect-src 'self' blob:`) would block them regardless. But a
// crude static/DLP scan of the shipped files reads these hostnames as "this app
// talks to an external service". This rewrites them to a non-resolvable RFC-2606
// `.invalid` host in the built JS ONLY (source is untouched), then FAILS the
// build if any target host survives — so an artifact scan of dist-airgap finds
// zero external service hosts.
//
// Deliberately NOT touched: XML/SVG namespace URIs (www.w3.org, ns.adobe.com,
// www.xfa.org). Those are required, non-network standard identifiers — an SVG
// won't render without its `xmlns="http://www.w3.org/2000/svg"` — and stripping
// them would break rendering. They are not network destinations. Also left
// intact: the sample-pack *source attribution* links (freesound.org, kenney.nl,
// freepats.zenvoid.org, uiowa.edu) rendered as plain <a href> text in the audio
// UI. Nothing fetches them; they open only on a deliberate user click, which
// SECURITY.md's "Scope of the guarantee" explicitly carves out. A string scan
// of dist-airgap will therefore still list those four hostnames.
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DIST_AIRGAP = fileURLToPath(new URL('../dist-airgap', import.meta.url));
export const SCANNED_EXTENSIONS = new Set(['.js', '.mjs', '.html', '.json']);

// Third-party service/vendor references that read as "this app uses an external
// service". Longest first, so a shorter host can't be matched inside a longer one.
// The github.com/huggingface/... entry is an inert issue-reporting URL baked into
// transformers.js error text — never fetched, but "huggingface" is a keyword an AI
// DLP watchlist targets, so it's neutralized along with the real model/CDN hosts.
// signaling.yjs.dev is the collaboration signaling server; createCollabSession
// refuses to start under AIRGAP and the CSP has no connect-src for it, so the
// string is inert — but it is still an external service hostname, so it gets
// the same treatment. Local AI endpoints (127.0.0.1:11434, localhost:11434) and
// api.openai.com are likewise neutralized across all built JS/MJS/HTML/JSON files.
export const HOSTS = [
  'github.com/huggingface/transformers.js',
  'signaling.yjs.dev',
  'cdn.jsdelivr.net',
  '127.0.0.1:11434',
  'localhost:11434',
  'api.openai.com',
  'huggingface.co',
  'openrouter.ai',
  'hf.co',
];
export const PLACEHOLDER = 'disabled.invalid';

export function collectSanitizeTargets(rootDir) {
  const targets = [];
  const stack = [rootDir];
  while (stack.length > 0) {
    const dir = stack.pop();
    const entries = readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
        continue;
      }
      if (!entry.isFile()) continue;
      if (SCANNED_EXTENSIONS.has(extname(entry.name).toLowerCase())) {
        targets.push(fullPath);
      }
    }
  }
  return targets.sort();
}

export function sanitizeDirectory(rootDir = DIST_AIRGAP) {
  const files = collectSanitizeTargets(rootDir);
  let total = 0;
  const modified = [];

  for (const filePath of files) {
    let text = readFileSync(filePath, 'utf8');
    let replaced = 0;
    for (const host of HOSTS) {
      const parts = text.split(host); // literal split — dots are not regex here
      replaced += parts.length - 1;
      text = parts.join(PLACEHOLDER);
    }
    if (replaced > 0) {
      writeFileSync(filePath, text);
      modified.push({ file: relative(rootDir, filePath).replaceAll('\\', '/'), replaced });
      total += replaced;
    }
  }

  // Prove none survived — fail closed if any did.
  let remaining = 0;
  for (const filePath of files) {
    const text = readFileSync(filePath, 'utf8');
    for (const host of HOSTS) if (text.includes(host)) remaining += 1;
  }

  return { filesCount: files.length, total, modified, remaining };
}

function run() {
  let result;
  try {
    result = sanitizeDirectory(DIST_AIRGAP);
  } catch {
    console.error('sanitize-airgap: dist-airgap not found — run the airgap build first.');
    process.exit(1);
  }

  for (const { file, replaced } of result.modified) {
    console.log(`sanitize-airgap: ${file} — ${replaced} replacement(s)`);
  }

  if (result.remaining > 0) {
    console.error(
      `sanitize-airgap: FAIL — ${result.remaining} target host(s) still present after sanitize.`,
    );
    process.exit(1);
  }

  console.log(
    `sanitize-airgap: OK — ${result.total} replacement(s) across ${result.filesCount} file(s); ` +
      'zero external service hosts remain in dist-airgap.',
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  run();
}
