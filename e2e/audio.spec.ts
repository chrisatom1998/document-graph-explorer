import { test, expect } from '@playwright/test';
import { details, waitForGraphReady } from './resonance';
import { correctDjTags } from './sampleAssistant';
import { importSyntheticTone } from './syntheticTone';

const workerScript = /\/assets\/musicAnalysis\.worker-[^/]+\.js$/;

test('a phone-sized library can play an unsaved sound and stop tagging before the first estimate', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    localStorage.setItem('knowledge-nebula-settings', JSON.stringify({ musicAnalysisMode: 'fast' }));
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'originals') {
        window.sessionStorage.setItem('out-of-space', '1');
        throw new DOMException('Quota exceeded', 'QuotaExceededError');
      }
      return put.apply(this, args);
    };
  });
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route(workerScript, async route => { await held; await route.abort(); });
  try {
    await page.goto('/');
    await page.getByRole('button', { name: /^Add your sounds\b/ }).click();
    await importSyntheticTone(page);
    const row = page.locator('.st-row').first();
    await expect(row.getByText('Tagging…')).toBeVisible();
    await expect.poll(() => page.evaluate(() => sessionStorage.getItem('out-of-space'))).toBe('1');
    await row.getByRole('button', { name: /Play Synthetic tone/i }).click();
    await expect.poll(() => page.evaluate(() => Array.from(document.querySelectorAll('audio')).some(a => a.currentTime > 0))).toBe(true);
    await page.getByRole('button', { name: 'Stop analysis', exact: true }).click();
    await waitForGraphReady(page);
    await expect(row).toContainText(/Synthetic tone/i);
    await expect(row.getByText('Tagging…')).toHaveCount(0);
    await expect(page.getByText(/Synthetic tone\.wav: .*abort/i)).toHaveCount(0);
  } finally {
    release();
  }
});

test('a build without the audio model pack can play the demo without trying to fetch weights', async ({ page }) => {
  const weights: string[] = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname.endsWith('.onnx')) weights.push(request.url());
  });
  await page.route('**/audio-model-pack.json', route => route.fulfill({ status: 404, body: '' }));
  await page.goto('/');
  await page.getByRole('button', { name: /Play the sample pack/ }).click();
  await waitForGraphReady(page, 30_000);
  await expect(page.locator('.st-row')).toHaveCount(8);
  await expect(page.locator('.st-tagging')).toHaveCount(0);
  await page.locator('.st-row').first().getByRole('button', { name: /^Play / }).click();
  await expect.poll(() => page.evaluate(() => Array.from(document.querySelectorAll('audio')).some(a => a.currentTime > 0))).toBe(true);
  expect(weights).toEqual([]);
});

test('local synthetic audio is analyzed, playable, and corrections survive reload', async ({ page }) => {
  const errors: string[] = [];
  const remote: string[] = [];
  const taggerResponses: Record<string, string>[] = [];
  page.on('response', response => {
    if (new URL(response.url()).pathname.endsWith('/tagger-model/model.onnx')) taggerResponses.push(response.headers());
  });
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.protocol.startsWith('http') && !['127.0.0.1', 'localhost'].includes(url.hostname)) remote.push(request.url());
  });
  // Hold the real model workers at the network boundary. The library must be
  // usable before a model can reply, even on a machine with warm caches.
  let releaseWorkers!: () => void;
  const held = new Promise<void>(resolve => { releaseWorkers = resolve; });
  let requestedWorker = false;
  await page.route(workerScript, async route => {
    requestedWorker = true;
    await held;
    await route.continue();
  });
  const workerResponse = page.waitForResponse(workerScript, { timeout: 120_000 });
  await page.addInitScript(() => {
    localStorage.setItem('knowledge-nebula-settings', JSON.stringify({ musicAnalysisMode: 'full' }));
    // Observe real worker progress without substituting analysis or model data.
    const observed = window as typeof window & { featureCacheHits: string[] };
    observed.featureCacheHits = [];
    const NativeWorker = window.Worker;
    window.Worker = class extends NativeWorker {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        this.addEventListener('message', event => {
          const progress = event.data?.progress;
          if (typeof progress === 'string' && /saved (instrument|sound) features/.test(progress)) observed.featureCacheHits.push(progress);
        });
      }
    };
  });
  await page.goto('/');
  const addSounds = page.getByRole('button', { name: /^Add your sounds\b/ });
  await addSounds.focus();
  const retainsWorkers = await page.evaluate(() => {
    const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
    return navigator.hardwareConcurrency > 2 && (memory !== undefined ? memory >= 8 : navigator.hardwareConcurrency >= 8);
  });
  if (retainsWorkers) await expect.poll(() => requestedWorker, { timeout: 15_000 }).toBe(true);
  const firstStarted = Date.now();
  await addSounds.click();
  await importSyntheticTone(page);
  const library = page.getByRole('listbox', { name: 'Graph nodes' });
  const favorite = library.getByRole('button', { name: /Favorite Synthetic tone/i });
  try {
    await expect(library.getByText(/Tagging…/)).toBeVisible({ timeout: 15_000 });
    console.log(JSON.stringify({ playableLibraryMs: Date.now() - firstStarted }));
    await library.getByRole('button', { name: /Play Synthetic tone/i }).click();
    await expect.poll(() => page.evaluate(() => Array.from(document.querySelectorAll('audio')).some(a => !a.paused && a.currentTime > 0))).toBe(true);
    await library.getByRole('button', { name: /Pause Synthetic tone/i }).click();
    await favorite.click();
    await expect(favorite).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: 'Add to crate', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Remove from crate', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(library.getByText(/Tagging…/)).toBeVisible();
  } finally { releaseWorkers(); }
  await waitForGraphReady(page, 240_000);
  await expect(library.getByText(/Tagging…/)).toHaveCount(0);
  await expect(favorite).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: 'Remove from crate', exact: true })).toHaveAttribute('aria-pressed', 'true');
  const firstAnalysisMs = Date.now() - firstStarted;
  const openTrack = async () => {
    await page.getByRole('button', { name: 'Search documents' }).click();
    await page.getByRole('dialog', { name: 'Search documents' }).getByRole('option', { name: /Synthetic tone/i }).first().click();
    await expect(page.locator('.audio-preview')).toBeVisible();
  };
  await openTrack();
  // Preview must stream these weights directly. Per-request gzip can add
  // tens of seconds to the first clip even on localhost.
  expect(taggerResponses).toHaveLength(1);
  expect(taggerResponses[0]['content-type']).toBe('application/octet-stream');
  expect(taggerResponses[0]['content-encoding']).toBeUndefined();
  expect(Number(taggerResponses[0]['content-length'])).toBeGreaterThan(0);
  // A meta CSP does not cover the worker. Require the production header so
  // runtime code generation in audio dependencies cannot pass locally.
  const workerCsp = (await workerResponse).headers()['content-security-policy'];
  expect(workerCsp).toContain("'wasm-unsafe-eval'");
  expect(workerCsp).not.toContain("'unsafe-eval'");
  await expect(page.getByRole('region', { name: 'Musical features' })).toBeVisible();
  await page.getByText('Track actions', { exact: true }).click();
  await expect(page.getByRole('button', { name: 'Reanalyze musical features' })).toBeEnabled();
  await expect(details(page).locator('audio')).toHaveAttribute('src', /^blob:/);
  await page.locator('.audio-controls--preview').getByRole('button', { name: 'Play sample' }).click();
  await expect.poll(() => details(page).locator('audio').evaluate(audio => (audio as HTMLAudioElement).currentTime)).toBeGreaterThan(0);
  await page.locator('.audio-controls--preview').getByRole('button', { name: 'Pause sample' }).click();
  await expect.poll(() => details(page).locator('audio').evaluate(audio => (audio as HTMLAudioElement).paused)).toBe(true);
  await expect(page.locator('.audio-controls--preview').getByRole('button', { name: 'Play sample' })).toBeEnabled();
  await expect(page.locator('.audio-controls--preview .audio-waveform line')).toHaveCount(101);
  await correctDjTags(page, /Synthetic tone/i, card => card.getByRole('checkbox', { name: 'synthesizer', exact: true }).check(), 'Your DJ tags are saved.');
  await page.reload();
  await waitForGraphReady(page, 120_000);
  await openTrack();
  await expect(page.locator('.music-features')).toContainText('synthesizer');
  await page.getByText('Track actions', { exact: true }).click();
  const repeatedStarted = Date.now();
  await page.getByRole('button', { name: 'Reanalyze musical features', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as typeof window & { featureCacheHits: string[] }).featureCacheHits.length), { timeout: 120_000 }).toBeGreaterThanOrEqual(3);
  await waitForGraphReady(page, 120_000);
  await expect(page.locator('.music-features')).toContainText('synthesizer');
  console.log(JSON.stringify({ firstAnalysisMs, repeatedAnalysisMs: Date.now() - repeatedStarted, cacheHits: await page.evaluate(() => (window as typeof window & { featureCacheHits: string[] }).featureCacheHits) }));
  expect(errors).toEqual([]);
  expect(remote).toEqual([]);
});
