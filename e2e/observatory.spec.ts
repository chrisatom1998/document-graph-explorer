import { expect, test } from '@playwright/test';
import { closeDetails, details, fitAll, openFiles, startIn3D, toolMenu, waitForGraphReady } from './resonance';

test('observatory sound player and crate', async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  // Exercise the actual demo clips and player without requiring the optional model pack.
  await page.addInitScript(() => localStorage.setItem('knowledge-nebula-settings', JSON.stringify({ musicAnalysisMode: 'fast' })));
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await page.getByRole('button', { name: /Play the sample pack/ }).click();
  await waitForGraphReady(page, 240_000);
  await expect(page.locator('.rs-count')).toContainText('8 clips');
  const minimize = page.getByRole('button', { name: 'Minimize audio analysis' });
  if (await minimize.isVisible()) await minimize.click({ timeout: 5000 }).catch(() => expect(minimize).toBeHidden());
  const files = await openFiles(page);
  await files.getByRole('option', { name: /bass.*120/i }).first().click();
  const player = page.locator('.ob-player');
  await player.getByRole('button', { name: 'Loop', exact: true }).click();
  await player.getByRole('button', { name: 'Play', exact: true }).click();
  const pause = player.getByRole('button', { name: 'Pause', exact: true });
  await expect(pause).toBeVisible();
  await expect(player.locator('.ob-wave > span').last()).toHaveText('2.0 s');
  await page.locator('.st-row[data-active=true] .st-heart').click();
  for (const tab of ['Library', 'Graph', 'Discover']) {
    await page.getByRole('button', { name: tab === 'Graph' ? 'Sound Map' : tab, exact: true }).click();
    await expect(pause).toBeVisible();
    await page.screenshot({ path: info.outputPath(tab + '.png') });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByRole('button', { name: 'More tools' })).toBeInViewport();
    await expect(pause).toBeInViewport();
    await page.screenshot({ path: info.outputPath(tab + '-mobile.png') });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.setViewportSize({ width: 1280, height: 800 });
  }
  await page.getByRole('textbox', { name: 'Find a sound' }).fill('bass');
  await page.getByRole('button', { name: 'Search sounds', exact: true }).click();
  await expect(page.locator('.st-picks')).toContainText(/bass/i);
  await page.getByRole('button', { name: 'Sound Map', exact: true }).click();
  await test.step('Move and preview a related sound, then explore it by name', async () => {
    const map = page.locator('.st-map');
    const center = map.locator('.st-center button[title]').first();
    const neighbor = map.locator('.st-branch .st-node').first();
    const name = neighbor.locator('button[title]').first();
    const track = player.locator('.ob-track strong');
    const original = await track.innerText();
    const related = await name.innerText();
    const audio = page.locator('audio[loop]');
    const source = await audio.evaluate((el: HTMLAudioElement) => el.src);
    await expect(center).toHaveText(original);

    // A line and its label both explain a connection without opening another map.
    // A horizontal SVG path has a zero-height layout box. Click on its stroke.
    const point = await map.locator('.st-link-hit').first().evaluate((path: SVGPathElement) => {
      const { x, y } = path.getPointAtLength(path.getTotalLength() / 2).matrixTransform(path.getScreenCTM()!);
      return { x, y };
    });
    await page.mouse.click(point.x, point.y);
    const why = page.getByRole('dialog', { name: 'Why these sounds connect' });
    await expect(why).toContainText(related);
    await page.keyboard.press('Escape');
    await expect(why).toHaveCount(0);
    await expect(center).toHaveText(original);

    // Drag the artwork on the desktop map without panning or switching playback.
    const art = neighbor.locator('.st-art');
    await art.hover();
    const { x, y, width, height } = (await art.boundingBox())!;
    const neighborX = (await neighbor.boundingBox())!.x;
    const centerX = (await center.boundingBox())!.x;
    await page.mouse.down();
    await page.mouse.move(x + width / 2 + 70, y + height / 2 + 20, { steps: 8 });
    await page.mouse.up();
    await expect.poll(async () => (await neighbor.boundingBox())!.x).toBeGreaterThan(neighborX + 30);
    const movedX = (await neighbor.boundingBox())!.x;
    expect((await center.boundingBox())!.x).toBeCloseTo(centerX, 0);
    await expect(center).toHaveText(original);
    await expect(track).toHaveText(original);
    await expect(audio).toHaveJSProperty('src', source);
    await expect(audio).toHaveJSProperty('paused', false);

    const play = neighbor.locator('.mx-play');
    await play.click();
    await expect(track).toHaveText(related);
    await expect(pause).toBeVisible();
    await expect(audio).not.toHaveJSProperty('src', source);
    await expect.poll(() => audio.evaluate((el: HTMLAudioElement) => !el.paused && el.currentTime > 0)).toBe(true);
    const duration = await audio.evaluate((el: HTMLAudioElement) => el.duration);
    expect(duration).toBeGreaterThan(0);
    await expect(player.locator('.ob-wave > span').last()).toHaveText(`${duration.toFixed(1)} s`);
    await expect(center).toHaveText(original);
    await play.click();
    await expect(audio).toHaveJSProperty('paused', true);
    await expect(center).toHaveText(original);
    await neighbor.getByRole('button', { name: /^Seek in / }).click();
    await expect.poll(() => audio.evaluate((el: HTMLAudioElement) => el.currentTime / el.duration)).toBeCloseTo(0.5, 1);
    await expect(audio).toHaveJSProperty('paused', true);
    await expect(center).toHaveText(original);

    await player.getByRole('button', { name: 'Next sample' }).click();
    await expect(track).not.toHaveText(related);
    await expect(pause).toBeVisible();
    await expect(center).toHaveText(original);
    await player.getByRole('button', { name: 'Previous sample' }).click();
    await expect(track).toHaveText(related);
    await expect(pause).toBeVisible();
    await expect(center).toHaveText(original);

    await name.click();
    await expect(center).toHaveText(related);
    await center.click();
    await expect(details(page)).toBeVisible();
    await player.getByRole('button', { name: 'Next sample' }).click();
    await expect(track).not.toHaveText(related);
    await expect(details(page)).toBeVisible();
    await player.getByRole('button', { name: 'Previous sample' }).click();
    await expect(track).toHaveText(related);
    await expect(details(page)).toBeVisible();
    await closeDetails(page);
    await expect(center).toHaveText(related);
    await map.getByRole('button', { name: `Back to ${original}`, exact: true }).click();
    await expect(center).toHaveText(original);
    await expect.poll(async () => (await neighbor.boundingBox())!.x).toBeCloseTo(movedX, 0);
    await map.getByRole('button', { name: 'Reset layout' }).click();
    await expect.poll(async () => (await neighbor.boundingBox())!.x).toBeCloseTo(neighborX, 0);
    await map.locator('.st-center .mx-play').click();
    await expect(track).toHaveText(original);
    await expect(pause).toBeVisible();
  });
  await page.getByRole('button', { name: 'Switch to 3D view' }).click();
  const preview = page.locator('.ob-preview');
  await expect(page.locator('.ob-cover')).toContainText('2.0 s');
  await preview.getByRole('button', { name: /^Pause / }).click();
  await expect(player.getByRole('button', { name: 'Play', exact: true })).toBeVisible();
  await preview.getByRole('button', { name: /^Play / }).click();
  await expect(pause).toBeVisible();
  await page.screenshot({ path: info.outputPath('Graph-3D.png') });
  await page.getByRole('button', { name: 'Switch to 2D view' }).click();
  await page.locator('.st-center button[title]').first().click();
  await expect(details(page)).toBeVisible();
  await closeDetails(page);
  await openFiles(page);
  await expect(page.locator('.st-row[data-active=true] .st-heart')).toHaveAttribute('aria-pressed', 'true');
  await page.locator('.st-shelves').getByRole('button', { name: 'Add to crate', exact: true }).click();
  await page.getByRole('button', { name: 'Sample assistant' }).click();
  await page.getByRole('button', { name: 'View crate' }).click();
  await expect(page.locator('.dj-dialog')).toContainText(/bass.*120/i);
  await page.getByRole('button', { name: 'Close sample assistant' }).click();
  await toolMenu(page, 'Use classic layout');
  await expect(page.locator('.ns-player__main')).toHaveAccessibleName('Pause');
  await toolMenu(page, 'Use new layout');
  await pause.click();
  expect(errors).toEqual([]);
});

test('observatory reader and documents', async ({ page }, info) => {
  await startIn3D(page);
  await page.setViewportSize({ width: 1487, height: 1058 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Load demo corpus' }).click();
  await waitForGraphReady(page, 240_000);
  await expect(page.locator('.rs-count')).toContainText('100 files');
  const files = await openFiles(page);
  await files.getByRole('option', { name: /Cloud Cost Analysis/i }).first().click();
  await expect(details(page)).toBeVisible({ timeout: 75_000 });
  await closeDetails(page);
  await fitAll(page);
  const panel = page.locator('.ob-inspector');
  await expect(panel.getByRole('button', { name: 'Open document' })).toBeVisible();
  await expect(page.locator('.ob-player')).toHaveCount(0);
  // Let the frame loop consume Home and render the overview before capturing it.
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())))));
  await page.screenshot({ path: info.outputPath('desktop.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(panel).toBeInViewport();
  await expect(page.getByRole('button', { name: 'More tools' })).toBeInViewport();
  await page.screenshot({ path: info.outputPath('mobile.png') });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await panel.getByRole('button', { name: 'Open document' }).click();
  await expect(details(page)).toBeVisible();
});
