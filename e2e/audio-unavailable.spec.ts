import { test, expect } from '@playwright/test';
import { details as detailsPanel, waitForGraphReady } from './resonance';
import { correctDjTags } from './sampleAssistant';

test('unavailable models stay explicit through correction, cancellation and restart', async ({ page }) => {
  const errors: string[] = [];
  const remote: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.protocol.startsWith('http') && !['127.0.0.1', 'localhost'].includes(url.hostname)) remote.push(request.url());
  });
  const workerUrl = /\/assets\/musicAnalysis\.worker-[^/]+\.js$/;
  const workerResponse = page.waitForResponse(response => workerUrl.test(response.url()));
  await page.addInitScript(() => localStorage.setItem('knowledge-nebula-settings', JSON.stringify({ musicAnalysisMode: 'fast' })));
  await page.route(/\/(music-model|sound-model|jamendo-model)\/.*\.onnx/, route => route.abort('failed'));
  await page.goto('/');
  await page.getByRole('button', { name: /^Add your sounds\b/ }).click();
  // Generate our own 3-second 440 Hz PCM WAV: no private or licensed samples.
  await page.locator('input[type="file"]').first().evaluate(element => {
    const count = 16000 * 3;
    const buffer = new ArrayBuffer(44 + count * 2);
    const view = new DataView(buffer);
    const text = (offset: number, value: string) => [...value].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)));
    text(0, 'RIFF'); view.setUint32(4, buffer.byteLength - 8, true); text(8, 'WAVE'); text(12, 'fmt ');
    view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
    view.setUint32(24, 16000, true); view.setUint32(28, 32000, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
    text(36, 'data'); view.setUint32(40, count * 2, true);
    for (let i = 0; i < count; i++) view.setInt16(44 + i * 2, Math.round(Math.sin(i * 2 * Math.PI * 440 / 16000) * 8000), true);
    const transfer = new DataTransfer();
    transfer.items.add(new File([buffer], 'Synthetic tone.wav', { type: 'audio/wav' }));
    Object.defineProperty(element, 'files', { configurable: true, value: transfer.files });
    element.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await waitForGraphReady(page, 240_000);
  const openTrack = async () => {
    await page.getByRole('button', { name: 'Search documents' }).click();
    await page.getByRole('dialog', { name: 'Search documents' }).getByRole('option', { name: /Synthetic tone/i }).first().click();
    await expect(page.locator('.audio-preview')).toBeVisible();
  };
  await openTrack();
  // The background pass finishes after the quick estimate; on slow runners that takes over 30 s.
  await expect(page.getByRole('region', { name: 'Musical features' })).toContainText('Analysis: partial', { timeout: 120_000 });
  const details = page.getByText('Technical details', { exact: true });
  if (await details.locator('..').getAttribute('open') === null) await details.click();
  await expect(page.getByRole('region', { name: 'Musical features' })).toContainText('AST: failed');
  await expect(page.getByRole('region', { name: 'Musical features' })).toContainText('Jamendo: failed');
  await expect(page.getByRole('region', { name: 'Musical features' })).toContainText('CLAP: failed');
  // A meta CSP does not cover the worker. Require the production header so
  // runtime code generation in audio dependencies cannot pass locally.
  const workerCsp = (await workerResponse).headers()['content-security-policy'];
  expect(workerCsp).toContain("'wasm-unsafe-eval'");
  expect(workerCsp).not.toContain("'unsafe-eval'");
  await expect(page.getByRole('region', { name: 'Musical features' })).toBeVisible();
  await page.getByText('Track actions', { exact: true }).click();
  await expect(page.getByRole('button', { name: 'Reanalyze musical features' })).toBeEnabled();
  await expect(detailsPanel(page).locator('audio')).toHaveAttribute('src', /^blob:/);
  await correctDjTags(page, /Synthetic tone/i, card => card.getByRole('checkbox', { name: 'synthesizer', exact: true }).check(), 'Your DJ tags are saved.');
  await page.reload();
  await waitForGraphReady(page, 120_000);
  await openTrack();
  await expect(page.locator('.music-features')).toContainText('synthesizer');
  await page.getByText('Track actions', { exact: true }).click();
  await page.getByRole('button', { name: 'Reanalyze musical features' }).click();
  const cancel = page.getByRole('button', { name: 'Cancel analysis', exact: true });
  // A normal click can retry at another scroll position and mask an overlay blocking the button.
  const notice = page.getByRole('complementary', { name: 'Background audio analysis' });
  await expect(notice).toBeVisible();
  await cancel.scrollIntoViewIfNeeded();
  await expect.poll(() => cancel.evaluate(button => {
    const { left, top, width, height } = button.getBoundingClientRect();
    return button.contains(document.elementFromPoint(left + width / 2, top + height / 2));
  }), { message: 'Cancel analysis should receive clicks while the background notice is open', timeout: 5_000 }).toBe(true);
  await cancel.click();
  await expect(page.getByRole('button', { name: 'Reanalyze musical features' })).toBeEnabled();
  await expect(page.getByRole('region', { name: 'Musical features' })).toContainText('Analysis cancelled.');
  await expect(page.locator('.music-features')).toContainText('synthesizer');
  await page.getByRole('button', { name: 'Reanalyze musical features' }).click();
  // Completion feedback persists even if unavailable models finish before the first check.
  // The previous run's cancellation feedback cannot satisfy this assertion.
  await expect(page.getByRole('region', { name: 'Musical features' })).toContainText(/Analysis finished\.|Initial analysis ready\./, { timeout: 120_000 });
  await expect(page.getByRole('button', { name: 'Reanalyze musical features' })).toBeEnabled({ timeout: 120_000 });
  await page.getByText('Technical details', { exact: true }).click();
  await expect(page.getByRole('region', { name: 'Musical features' })).toContainText('AST: failed');
  await expect(page.locator('.music-features')).toContainText('synthesizer');
  await page.screenshot({ path: '/tmp/dge-models-unavailable.png', fullPage: true });
  await test.step('analysis controls stay reachable on short screens and beside open drawers', async () => {
    // Delay only this extra run's worker load so a fast analysis cannot finish between resizes.
    let releaseWorker!: () => void;
    const paused = new Promise<void>(resolve => { releaseWorker = resolve; });
    await page.route(workerUrl, async route => { await paused; await route.continue(); });
    try {
      await page.setViewportSize({ width: 1024, height: 440 });
      await page.reload();
      await waitForGraphReady(page, 120_000);
      await openTrack();
      await page.getByText('Track actions', { exact: true }).click();
      const reanalyze = page.getByRole('button', { name: 'Reanalyze musical features' });
      await reanalyze.click();
      await expect(notice.getByText(/Keep this app open until analysis finishes\./)).toBeVisible();
      await cancel.click();
      await expect(page.getByRole('region', { name: 'Musical features' })).toContainText('Analysis cancelled.');

      await reanalyze.click();
      await expect(notice).toBeVisible();
      await notice.getByRole('button', { name: 'Minimize audio analysis' }).click();
      await page.getByRole('button', { name: 'Show audio analysis details' }).click();
      await expect(notice).toBeVisible();
      const player = page.locator('.ob-player').getByRole('button', { name: 'Play', exact: true });
      const trial = { trial: true, timeout: 10_000 };
      await player.click(trial);
      const sizes = [{ width: 800, height: 500 }, { width: 1280, height: 720 }];
      await page.getByRole('button', { name: 'Filters', exact: true }).click();
      for (const size of [{ width: 390, height: 844 }, ...sizes]) {
        await page.setViewportSize(size);
        await page.getByRole('button', { name: 'Done', exact: true }).click(trial);
        await page.getByRole('button', { name: 'Import a folder' }).click(trial);
      }
      await page.getByRole('button', { name: 'Done', exact: true }).click();
      await page.getByRole('button', { name: 'Export', exact: true }).click();
      for (const size of sizes) {
        await page.setViewportSize(size);
        await page.getByRole('button', { name: 'Export image PNG' }).click(trial);
        await player.click(trial);
      }
      await notice.getByRole('button', { name: 'Stop analysis' }).click();
      await expect(notice).toBeHidden();
    } finally {
      releaseWorker();
    }
  });
  expect(errors).toEqual([]);
  expect(remote).toEqual([]);
});
