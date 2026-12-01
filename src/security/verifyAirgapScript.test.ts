import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildCsp } from './csp';

type VerifyAirgapModule = {
  extractCspFromHtml: (html: string) => string | null;
  getAirgapCspFailure: (csp: string) => string | null;
  getAirgapHttpHeaderFailure: (headers: Record<string, string>, url: string) => string | null;
  verifyAirgapStaticHeaders: (rootDir: string) => Promise<{ checkedUrls: string[]; failure: string | null }>;
};

type SanitizeAirgapModule = {
  HOSTS: string[];
  PLACEHOLDER: string;
  sanitizeDirectory: (rootDir: string) => {
    filesCount: number;
    total: number;
    modified: { file: string; replaced: number }[];
    remaining: number;
  };
};

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function loadVerifier(): Promise<VerifyAirgapModule> {
  return import(new URL('../../scripts/verify-airgap.mjs', import.meta.url).href);
}

async function loadSanitizer(): Promise<SanitizeAirgapModule> {
  return import(new URL('../../scripts/sanitize-airgap.mjs', import.meta.url).href);
}

describe('verify-airgap script', () => {
  it('accepts the production airgap policy', async () => {
    const { getAirgapCspFailure } = await loadVerifier();
    expect(getAirgapCspFailure(buildCsp({ airgap: true }))).toBeNull();
  });

  it.each([
    'default-src *',
    "default-src 'self'",
    "connect-src 'self'",
    "default-src https:; connect-src 'self'",
    "default-src 'self'; connect-src 'self'; img-src *",
    "default-src 'self'; connect-src 'self'; img-src telemetry.example.com",
    "default-src 'self'; connect-src 'self'; font-src https:",
    "default-src 'self'; connect-src 'self'; frame-src //example.com",
    "default-src 'self'; connect-src 'self'; form-action https://example.com",
    "default-src 'self'; connect-src 'self'; report-uri /csp-reports",
    "default-src 'self'; connect-src 'self'; connect-src *",
    "default-src 'self'; connect-src",
  ])('rejects an unsafe or incomplete policy: %s', async (policy) => {
    const { getAirgapCspFailure } = await loadVerifier();
    expect(getAirgapCspFailure(policy)).not.toBeNull();
  });

  it('recognizes mixed case directives and arbitrary whitespace', async () => {
    const { getAirgapCspFailure } = await loadVerifier();
    expect(getAirgapCspFailure("DEFAULT-SRC\t'self'; CONNECT-SRC\n'self' blob:")).toBeNull();
  });

  it('checks the browser-decoded CSP meta content', async () => {
    const { extractCspFromHtml, getAirgapCspFailure } = await loadVerifier();
    const html =
      '<meta http-equiv="Content-Security-Policy" content="default-src &#39;self&#39;; connect-src &#39;self&#39; blob:;">';

    const csp = extractCspFromHtml(html);

    expect(csp).toBe("default-src 'self'; connect-src 'self' blob:;");
    expect(getAirgapCspFailure(csp!)).toBeNull();
  });

  it('still rejects external connect-src hosts after decoding', async () => {
    const { extractCspFromHtml, getAirgapCspFailure } = await loadVerifier();
    const html =
      '<meta http-equiv="Content-Security-Policy" content="default-src &#39;self&#39;; connect-src &#39;self&#39; blob: https://example.invalid;">';

    const csp = extractCspFromHtml(html);

    expect(getAirgapCspFailure(csp!)).toContain('https://example.invalid');
  });

  it('verifies HTTP CSP and isolation headers on index.html and nested worker scripts', async () => {
    const { verifyAirgapStaticHeaders, getAirgapHttpHeaderFailure } = await loadVerifier();
    const dir = mkdtempSync(join(tmpdir(), 'dge-verify-airgap-'));
    tempDirs.push(dir);
    mkdirSync(join(dir, 'assets'), { recursive: true });
    mkdirSync(join(dir, 'ocr'), { recursive: true });
    writeFileSync(join(dir, 'index.html'), '<html></html>');
    writeFileSync(join(dir, 'assets', 'pipeline.worker-abc.js'), 'self.onmessage = () => {};');
    writeFileSync(join(dir, 'ocr', 'worker.min.js'), 'self.onmessage = () => {};');

    const result = await verifyAirgapStaticHeaders(dir);
    expect(result.failure).toBeNull();
    expect(result.checkedUrls).toEqual(['/', '/assets/pipeline.worker-abc.js', '/ocr/worker.min.js']);

    expect(getAirgapHttpHeaderFailure({}, '/assets/pipeline.worker-abc.js')).toMatch(/missing Content-Security-Policy/i);
    expect(
      getAirgapHttpHeaderFailure(
        {
          'content-security-policy': buildCsp({ airgap: false }),
          'cross-origin-opener-policy': 'same-origin',
          'cross-origin-embedder-policy': 'require-corp',
        },
        '/assets/pipeline.worker-abc.js',
      ),
    ).toMatch(/unsafe Content-Security-Policy/i);
  });
});

describe('sanitize-airgap script', () => {
  it('recursively sanitizes .js, .mjs, .html, and .json files including loopback AI and OpenAI hosts', async () => {
    const { HOSTS, PLACEHOLDER, sanitizeDirectory } = await loadSanitizer();
    expect(HOSTS).toEqual(
      expect.arrayContaining(['127.0.0.1:11434', 'localhost:11434', 'api.openai.com']),
    );

    const dir = mkdtempSync(join(tmpdir(), 'dge-sanitize-airgap-'));
    tempDirs.push(dir);
    mkdirSync(join(dir, 'assets', 'nested'), { recursive: true });
    mkdirSync(join(dir, 'ocr'), { recursive: true });
    mkdirSync(join(dir, 'tagger-model'), { recursive: true });

    writeFileSync(join(dir, 'index.html'), '<script>const u = "https://api.openai.com/v1";</script>');
    writeFileSync(join(dir, 'assets', 'app.js'), 'const a = "http://127.0.0.1:11434"; const b = "http://localhost:11434";');
    writeFileSync(join(dir, 'assets', 'nested', 'worker.mjs'), 'const c = "wss://signaling.yjs.dev";');
    writeFileSync(join(dir, 'ocr', 'worker.min.js'), 'const d = "https://cdn.jsdelivr.net/npm/tesseract";');
    writeFileSync(join(dir, 'tagger-model', 'manifest.json'), JSON.stringify({ src: 'https://huggingface.co/model' }));

    const result = sanitizeDirectory(dir);
    expect(result.filesCount).toBe(5);
    expect(result.remaining).toBe(0);
    expect(result.total).toBe(6);

    for (const rel of ['index.html', 'assets/app.js', 'assets/nested/worker.mjs', 'ocr/worker.min.js', 'tagger-model/manifest.json']) {
      const content = readFileSync(join(dir, rel), 'utf8');
      expect(content).toContain(PLACEHOLDER);
      for (const host of HOSTS) {
        expect(content).not.toContain(host);
      }
    }
  });
});
