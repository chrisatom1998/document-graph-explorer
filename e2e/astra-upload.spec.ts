import { expect, test } from '@playwright/test';
import { waitForGraphReady } from './resonance';

// Real browser upload, decoder, local classifiers, storage, consent and UI.
// The only substitute is the remote provider. Never send a clip or use a real key.
test('Astra uses anonymous audio after consent and reuses a checked upload', async ({ page, context }) => {
  const errors: string[] = [];
  const requests: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await context.route('https://openrouter.ai/**', async route => {
    const request = route.request();
    if (request.method() !== 'POST' || new URL(request.url()).pathname !== '/api/v1/responses') {
      await route.abort();
      return;
    }
    requests.push(request.postData() ?? '');
    await route.fulfill({ json: {
      status: 'completed', model: 'openai/gpt-6.3-astra',
      output: [{ type: 'message', content: [{ type: 'output_text', text: requests.length === 1
        ? '{"A0001":["siren","whisper"]}' : '{"A0001":["supersaw","whisper","reverse effect","warm"]}' }] }],
    } });
  });
  await page.addInitScript(() => localStorage.setItem('knowledge-nebula-settings', JSON.stringify({
    musicAnalysisMode: 'fast', rememberOpenRouterKey: true, openRouterKey: 'browser-test-only',
  })));
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await page.getByRole('button', { name: /^Add your sounds\b/ }).click();
  await page.locator('input[type="file"]').first().setInputFiles('src/audio/sourceMatching/testfixtures/iowa-flute-first8s.wav');
  const sounds = page.getByRole('region', { name: 'Sound identification' });
  const settings = page.getByRole('group', { name: 'Astra tagging', exact: true });
  const openTrack = async () => {
    await waitForGraphReady(page, 240_000);
    await page.getByRole('button', { name: 'Search documents' }).click();
    await page.getByRole('dialog', { name: 'Search documents' })
      .getByRole('option', { name: /iowa.*flute/i }).first().click();
    await expect(settings).toBeVisible({ timeout: 120_000 });
  };
  await openTrack();
  await expect(settings.getByRole('combobox')).toHaveValue('primary');
  await settings.getByLabel('Keep clips under 10 seconds local').uncheck();
  await expect(settings).toContainText('44 benchmark labels');
  const all = settings.getByLabel('Use Astra for the 44 benchmark labels');
  await expect(all).not.toBeChecked();
  expect(requests).toEqual([]);
  await settings.getByRole('button', { name: 'Use Astra for tags' }).click();
  const chip = sounds.locator('.sound-tag').filter({ hasText: 'whisper' }).filter({ hasText: 'Astra' });
  const siren = sounds.locator('.sound-tag').filter({ hasText: 'siren' }).filter({ hasText: 'Astra' });
  await expect(siren).toHaveCount(1, { timeout: 120_000 });
  await expect(chip).toHaveCount(0);
  await all.check();
  await expect(chip).toHaveCount(1, { timeout: 120_000 });
  await expect(chip).toContainText('possible');
  expect(requests).toHaveLength(1);
  const body = JSON.parse(requests[0]);
  expect(body.model).toBe('openai/gpt-6.3-astra');
  expect(body.input[0].content).toEqual([
    { type: 'input_text', text: expect.stringContaining('Identify clearly audible sounds') },
    { type: 'input_text', text: 'A0001' },
    { type: 'input_audio', input_audio: { format: 'wav', data: expect.stringMatching(/^UklGR/) } },
  ]);
  expect(body.input[0].content[0].text).not.toContain('iowa-flute');
  await page.reload();
  await openTrack();
  await expect(all).toBeChecked();
  await expect(siren).toHaveCount(1);
  await expect(chip).toHaveCount(1);
  await settings.getByRole('button', { name: 'Turn Astra off' }).click();
  await expect(chip).toHaveCount(0);
  await settings.getByRole('button', { name: 'Turn Astra on' }).click();
  await expect(chip).toHaveCount(1);
  await chip.getByRole('button', { name: 'Not sure? Fix whisper' }).click();
  await page.getByRole('group', { name: 'Fix whisper' }).getByRole('button', { name: 'Remove' }).click();
  await expect(chip).toHaveCount(0);
  await page.reload();
  await openTrack();
  await expect(page.getByRole('button', { name: /Ask Astra again/ })).toBeVisible();
  await expect(chip).toHaveCount(0);
  expect(requests).toHaveLength(1);

  // The 172-label prompt is a different, explicitly authorized request.
  // Switching and granting consent cannot silently rebill an existing clip.
  await settings.getByRole('combobox').selectOption('catalog');
  await expect(all).toHaveCount(0);
  await expect(settings).toContainText('172 sound tags');
  await settings.getByRole('button', { name: 'Turn Astra on' }).click();
  await expect(siren).toHaveCount(0);
  await expect(page.getByText(/saved answer uses different audio or settings/)).toBeVisible();
  expect(requests).toHaveLength(1);
  await page.getByRole('button', { name: /Ask Astra again/ }).click();
  await sounds.getByText('Astra suggestions (1)').click();
  expect(requests).toHaveLength(2);
  const catalog = JSON.parse(requests[1]);
  expect(catalog.text.format.schema.properties.A0001.items.enum).toHaveLength(172);
  expect(catalog.input[0].content[0].text).not.toContain('iowa-flute');
  await sounds.getByRole('button', { name: 'Review supersaw' }).click();
  await sounds.getByRole('group', { name: 'Fix supersaw' }).getByRole('button', { name: 'Keep' }).click();
  const kept = sounds.locator('.sound-tag--confirmed').filter({ hasText: 'supersaw' });
  await expect(kept).toHaveCount(1);
  await page.reload();
  await openTrack();
  await expect(settings.getByRole('combobox')).toHaveValue('catalog');
  await expect(kept).toHaveCount(1);
  await expect(sounds.getByText('Astra has no additional suggestions to review.')).toBeVisible();
  expect(requests).toHaveLength(2);
  expect(errors).toEqual([]);
});
