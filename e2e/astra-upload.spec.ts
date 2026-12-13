import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { wavSeconds } from '../api/astra';
import { waitForGraphReady } from './resonance';

test.use({ serviceWorkers: 'block' });

const FLUTE = 'src/audio/sourceMatching/testfixtures/iowa-flute-first8s.wav';
const MOCK_KEY = 'sk-e2e-only-never-a-real-key';
const MODEL = 'gpt-6.3-astra';
const PROMPTS = {
  primary: '2c3a7014f79988294ae6a961afc98e8c32c10daae06cef4441238f51424ccbc8',
  catalog: 'd73243e1fd4a11daf4eed93edb1bdc45831ab2f2914bc5479f5b032c0f5155fe',
};
type Action = 'signin' | 'signout' | 'primary' | 'catalog' | 'review';

// Real browser decoder, local models and consent UI. Only the signed server
// is simulated. No outside request can leave the browser, even on a regression.
async function mockAstra(page: Page, baseURL: string | undefined, signedIn = false) {
  const origin = new URL(baseURL!).origin;
  const errors: string[] = [];
  const requests: Action[] = [];
  let next: Action | undefined;
  let invalid = false;
  let remaining = 10;
  let checks = 0;
  const usage = () => ({ model: MODEL, remaining, limit: 10 });
  const session = () => ({ available: true, signedIn, ...usage() });
  page.on('pageerror', error => errors.push(error.message));
  await page.context().route(url => url.protocol.startsWith('http') &&
    (url.origin !== origin || url.pathname.startsWith('/api/')), async route => {
    const request = route.request();
    const reject = async (reason: string) => { errors.push(reason); await route.abort(); };
    if (request.url() !== origin + '/api/astra' || request.headers().authorization) return reject('Unexpected network request');
    if (request.method() === 'GET' && !request.postData()) {
      checks++;
      return route.fulfill({ json: session() });
    }
    const raw = request.postData();
    if (request.method() !== 'POST' || !raw || request.headers()['content-type'] !== 'application/json' || !next) {
      return reject('Unexpected Astra request');
    }
    const body = JSON.parse(raw) as Record<string, unknown>;
    const keys = Object.keys(body).sort().join(',');
    const action = next;
    next = undefined;
    if (action === 'signin' || action === 'signout') {
      if (body.action !== action || (action === 'signin' ? keys !== 'action,key' || body.key !== MOCK_KEY : keys !== 'action')) {
        return reject('Unexpected session request');
      }
      signedIn = action === 'signin';
      return route.fulfill({ json: session() });
    }
    if (!signedIn || !remaining || raw.includes(MOCK_KEY) || /iowa-flute|renamed-flute|\.wav/i.test(raw)) {
      return reject('Missing session or unexpected file metadata');
    }
    const rate = action === 'review' ? 16000 : 44100;
    if (Math.abs(wavSeconds(body.audio, rate) - 8) > .001) return reject('Expected the intact eight-second mono recording');
    requests.push(action);
    remaining--;
    if (action === 'review') {
      const { tags, candidates } = body;
      if (keys !== 'action,audio,candidates,tags' || body.action !== 'tag' || !Array.isArray(tags) || !Array.isArray(candidates) ||
          !tags.includes('supersaw') || !candidates.includes('siren') || candidates.includes('whisper') ||
          [...tags, ...candidates].some(label => typeof label !== 'string') || new Set([...tags, ...candidates]).size !== tags.length + candidates.length) {
        return reject('Unexpected assisted tag list');
      }
      return route.fulfill({ json: { ...usage(), checked: { supersaw: .01 }, extras: { siren: .99 } } });
    }
    // Pin both public prompts and vocabularies, including whitespace and order.
    const digest = createHash('sha256').update(JSON.stringify([body.prompt, body.vocabulary])).digest('hex');
    if (keys !== 'action,audio,mode,prompt,vocabulary' || body.action !== 'listen' || body.mode !== action ||
        !Array.isArray(body.vocabulary) || body.vocabulary.length !== (action === 'catalog' ? 172 : 44) || digest !== PROMPTS[action]) {
      return reject('Unexpected direct prompt or vocabulary');
    }
    const labels = invalid ? ['siren', 'invented-tag'] : action === 'primary' ? ['siren', 'whisper']
      : ['supersaw', 'whisper', 'reverse effect', 'warm'];
    return route.fulfill({ json: { ...usage(), labels } });
  });
  await page.addInitScript(() => {
    if (localStorage.getItem('knowledge-nebula-settings') === null) {
      localStorage.setItem('knowledge-nebula-settings', JSON.stringify({ musicAnalysisMode: 'fast' }));
    }
  });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await page.getByRole('button', { name: /^Add your sounds\b/ }).click();
  return {
    requests, errors, get checks() { return checks; },
    allow(action: Action, corrupt = false) {
      expect(next).toBeUndefined();
      next = action;
      invalid = corrupt;
    },
  };
}

async function openTrack(page: Page, name = /iowa.*flute/i) {
  await waitForGraphReady(page, 240_000);
  await page.getByRole('button', { name: 'Search documents' }).click();
  await page.getByRole('dialog', { name: 'Search documents' }).getByRole('option', { name }).first().click();
  await expect(page.getByRole('region', { name: 'Sound identification' })).toBeVisible({ timeout: 120_000 });
}

test('Astra uses anonymous audio after sign-in and consent and reuses a checked upload', async ({ page, baseURL }) => {
  const server = await mockAstra(page, baseURL);
  const { requests, errors } = server;
  await page.locator('input[type="file"]').first().setInputFiles(FLUTE);
  const sounds = page.getByRole('region', { name: 'Sound identification' });
  const settings = page.getByRole('group', { name: 'Astra tagging', exact: true });
  const login = page.getByRole('form', { name: 'Astra tagging' });
  await openTrack(page);
  await expect(login).toBeVisible();
  expect(requests).toEqual([]);
  await login.getByLabel('OpenAI API key for Astra').fill(MOCK_KEY);
  server.allow('signin');
  await login.getByRole('button', { name: 'Sign in' }).click();
  await expect(settings).toContainText('10 left today');
  expect(await page.evaluate(key => [localStorage, sessionStorage].some(storage =>
    Object.values(storage).some(value => String(value).includes(key))), MOCK_KEY)).toBe(false);
  await expect(settings.getByRole('combobox')).toHaveValue('primary');
  await settings.getByLabel('Keep clips under 10 seconds local').uncheck();
  await expect(settings).toContainText('44 benchmark labels');
  const all = settings.getByLabel('Use Astra for the 44 benchmark labels');
  await expect(all).not.toBeChecked();
  expect(requests).toEqual([]);
  server.allow('primary');
  await settings.getByRole('button', { name: 'Use Astra for tags' }).click();
  const chip = sounds.locator('.sound-tag').filter({ hasText: 'whisper' }).filter({ hasText: 'Astra' });
  const siren = sounds.locator('.sound-tag').filter({ hasText: 'siren' }).filter({ hasText: 'Astra' });
  await expect(siren).toHaveCount(1, { timeout: 120_000 });
  await expect(chip).toHaveCount(0);
  await all.check();
  await expect(chip).toHaveCount(1, { timeout: 120_000 });
  await expect(chip).toContainText('possible');
  expect(requests).toHaveLength(1);
  await expect(settings).toContainText('9 left today');
  await page.reload();
  await openTrack(page);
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
  await openTrack(page);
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
  server.allow('catalog');
  await page.getByRole('button', { name: /Ask Astra again/ }).click();
  await sounds.getByText('Astra suggestions (1)').click();
  expect(requests).toHaveLength(2);
  await expect(settings).toContainText('8 left today');
  await sounds.getByRole('button', { name: 'Review supersaw' }).click();
  await sounds.getByRole('group', { name: 'Fix supersaw' }).getByRole('button', { name: 'Keep' }).click();
  const kept = sounds.locator('.sound-tag--confirmed').filter({ hasText: 'supersaw' });
  await expect(kept).toHaveCount(1);
  await page.reload();
  await openTrack(page);
  await expect(settings.getByRole('combobox')).toHaveValue('catalog');
  await expect(kept).toHaveCount(1);
  await expect(sounds.getByText('Astra has no additional suggestions to review.')).toBeVisible();
  expect(requests).toHaveLength(2);

  // Review is the sole method allowed to send local tag names. It cannot
  // undo either listener decision, even if the model rates a kept tag low.
  await settings.getByRole('combobox').selectOption('review');
  await settings.getByRole('button', { name: 'Turn Astra on' }).click();
  await expect(page.getByText(/saved answer uses different audio or settings/)).toBeVisible();
  server.allow('review');
  await page.getByRole('button', { name: /Ask Astra again/ }).click();
  await expect(siren).toHaveCount(1);
  await expect(settings).toContainText('7 left today');
  await expect(kept).toHaveCount(1);
  await expect(chip).toHaveCount(0);
  expect(requests).toEqual(['primary', 'catalog', 'review']);
  server.allow('signout');
  await settings.getByRole('button', { name: 'Sign out' }).click();
  await expect(login).toBeVisible();
  await expect(siren).toHaveCount(0);
  await expect(kept).toHaveCount(1);
  expect(errors).toEqual([]);
});

test('a malformed answer leaves both copies local and a reload never rebills the attempt', async ({ page, baseURL }) => {
  const server = await mockAstra(page, baseURL, true);
  const buffer = await readFile(FLUTE);
  const copies = ['iowa-flute.wav', 'renamed-flute.wav'].map(name => ({ name, buffer, mimeType: 'audio/wav' }));
  await page.locator('input[type="file"]').first().setInputFiles(copies);
  await openTrack(page);
  const sounds = page.getByRole('region', { name: 'Sound identification' });
  const settings = page.getByRole('group', { name: 'Astra tagging', exact: true });
  await expect(page.locator('.music-status')).toHaveCount(0, { timeout: 180_000 });
  await expect(settings).toContainText('1 file is ready now');
  const tags = sounds.locator('.sound-tag');
  await expect(tags.first()).toBeVisible();
  const local = await tags.allTextContents();
  server.allow('primary', true);
  await settings.getByRole('button', { name: 'Use Astra for tags' }).click();
  await expect(page.getByRole('alert').filter({ hasText: /invalid tag list/ })).toBeVisible();
  expect(await tags.allTextContents()).toEqual(local);
  expect(server.requests).toEqual(['primary']);

  await page.reload();
  await openTrack(page, /renamed.*flute/i);
  await expect(page.getByRole('button', { name: /Ask Astra again/ })).toBeVisible();
  await expect(sounds.locator('.sound-tag').filter({ hasText: 'Astra' })).toHaveCount(0);
  expect(server.requests).toEqual(['primary']);

  // With persisted consent but offline mode enabled, even the session GET
  // must stay suppressed. The inspector still shows the local analysis.
  const previous = server.checks;
  await page.evaluate(() => {
    const key = 'knowledge-nebula-settings';
    localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key)!), offlineMode: true }));
  });
  await page.reload();
  await openTrack(page);
  await expect(tags.first()).toBeVisible();
  await expect(settings).toHaveCount(0);
  expect(server.checks).toBe(previous);
  expect(server.requests).toEqual(['primary']);
  expect(server.errors).toEqual([]);
});
