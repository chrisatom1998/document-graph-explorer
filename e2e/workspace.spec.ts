import { test, expect } from '@playwright/test';
import { closeDetails, details, fitAll, openChat, openFiles, openTab, similarityFilter, showFilters, startIn3D, toolMenu } from './resonance';

// Small explicit fixture: visual checks need no external models or private samples.
const fixture = JSON.stringify({
  version: 1, generator: 'knowledge-nebula', createdAt: '2026-10-02T00:00:00.000Z', includeEmbeddings: false,
  clusterNames: { 0: 'Synths', 1: 'Bass', 2: 'Percussion' },
  nodes: Array.from({ length: 12 }, (_, i) => ({
    id: `studio-${i}`, title: `${i % 3 === 0 ? 'Melodic' : i % 3 === 1 ? 'Bass' : 'Rhythm'} ${String(i + 1).padStart(2, '0')}`,
    kind: 'document', fileType: 'audio', topics: [], entities: [], keywords: [], wordCount: 0, cluster: i % 3, degree: 2, status: 'ok',
    audio: { version: 2, analyzedSeconds: 12, durationSeconds: 12, tempo: { bpm: i < 8 ? 140 : 92, confidence: .8 }, key: { tonic: 3, mode: 'minor', strength: .8 }, instruments: [], confirmedInstruments: [i % 3 === 0 ? 'synthesizer' : i % 3 === 1 ? 'bass guitar' : 'drum kit'], notes: [] },
  })),
  edges: Array.from({ length: 12 }, (_, i) => ({ id: `edge-${i}`, source: `studio-${i}`, target: `studio-${(i + 1) % 12}`, kind: 'key', weight: .8, evidence: ['Same test key'] })),
});

test('classic graph controls and music copilot work on desktop and mobile', async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 900 });
  await startIn3D(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Import a graph', exact: true }).click();
  await page.locator('input[type="file"][accept*=".json"]').evaluate((element, contents) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([contents], 'Design test library.json', { type: 'application/json' }));
    Object.defineProperty(element, 'files', { configurable: true, value: transfer.files });
    element.dispatchEvent(new Event('change', { bubbles: true }));
  }, fixture);
  await expect(page.getByRole('button', { name: 'Search documents' })).toBeEnabled();
  await expect(page.locator('.rs-top').getByRole('button', { name: /^Current corpus:/ })).toHaveCount(1);
  await showFilters(page);
  await expect(page.getByRole('heading', { name: 'Filters', exact: true })).toBeVisible();
  // The sidebar lists only the link kinds that exist: the fixture's key edges plus
  // the instrument and tempo links the import derives from the clips' analysis.
  // No link-kind filter means every present kind shows, so each box starts ticked
  // and ticking "Key" is a no-op; unticking it is what activates a filter, and
  // Clear all brings the kind back.
  await similarityFilter(page, 'Key');
  await expect(page.getByRole('button', { name: 'Clear all', exact: true })).toBeDisabled();
  await similarityFilter(page, 'Key', false);
  await expect(page.getByRole('button', { name: 'Clear all', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Clear all', exact: true }).click();
  await expect(page.getByRole('checkbox', { name: 'Key', exact: true })).toBeChecked();
  await expect(page.getByRole('button', { name: 'Clear all', exact: true })).toBeDisabled();
  await toolMenu(page, 'Insights');
  await expect(page.getByRole('dialog', { name: 'Corpus insights', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Close insights', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Corpus insights', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'More tools' }).click();
  await expect(page.getByRole('button', { name: 'Save current view', exact: true })).toBeVisible();
  // Close through the trigger, which sits above the menu's click-away scrim.
  await page.getByRole('button', { name: 'More tools' }).click();
  await expect(page.getByRole('button', { name: 'Save current view', exact: true })).toHaveCount(0);
  await toolMenu(page, 'Settings');
  await expect(page.getByLabel('Graph clarity', { exact: true })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Chat provider', exact: true })).toBeHidden();
  await page.getByText('AI connections (optional)', { exact: true }).click();
  await expect(page.getByRole('combobox', { name: 'Chat provider', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Close settings', exact: true }).click();
  await openFiles(page);
  await page.getByRole('option', { name: /Melodic 01/ }).click();
  await page.getByRole('button', { name: 'Full details', exact: true }).click();
  await expect(details(page)).toContainText('Melodic 01');
  await expect(details(page).getByText('Tempo', { exact: true })).toBeVisible();
  await expect(page.locator('.audio-controls--preview')).toBeVisible();
  await expect(page.locator('.audio-controls--preview').getByRole('button', { name: 'Play sample' })).toBeDisabled();
  await expect(page.getByText('Audio is not saved here. Add the original file again to play it.')).toBeVisible();
  await expect(page.locator('.rs-top').getByRole('button', { name: 'Search documents' })).toBeVisible();
  await closeDetails(page);
  await fitAll(page);
  await page.screenshot({ path: testInfo.outputPath('workspace-desktop.png') });

  // Back to graph cleared selection; a contextual match request needs the
  // sample selected again in the classic workspace.
  await openFiles(page);
  await page.getByRole('option', { name: /Melodic 01/ }).click();
  await page.getByRole('button', { name: 'Full details', exact: true }).click();
  await expect(details(page)).toContainText('Melodic 01');
  await openChat(page);
  await expect(page.getByRole('dialog', { name: 'Music copilot', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Search, review & build crates ↗' })).toBeHidden();
  await page.screenshot({ path: testInfo.outputPath('workspace-copilot-start.png') });
  await page.getByRole('button', { name: 'Find matching samples', exact: true }).click();
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect(page.locator('.chat-bubble--assistant')).toContainText('Matches for');
  await expect(page.locator('.chat-bubble--assistant')).toContainText('confirmed by you');
  await page.getByRole('button', { name: 'Show samples in graph', exact: true }).click();
  await expect(page.locator('.side-panel')).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('workspace-copilot.png') });
  await page.getByRole('button', { name: 'Close chat', exact: true }).click();

  // "Show samples in graph" leaves the Library tab up; look at the graph before
  // switching views so the checks run against the visible canvas, not one under
  // the Library overlay.
  await openTab(page, 'Graph');
  await expect(page.getByRole('button', { name: 'Sound Map', exact: true })).toHaveAttribute('aria-current', 'page');
  await page.getByRole('button', { name: 'Switch to 2D view', exact: true }).click();
  await expect(page.getByRole('application', { name: /Interactive 2D/ })).toBeVisible();
  await page.getByRole('button', { name: 'Switch to 3D view', exact: true }).click();
  await expect(page.getByRole('application', { name: /Interactive 3D/ })).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await openFiles(page);
  await expect(page.getByRole('listbox', { name: 'Graph nodes' })).toBeVisible();
  await openTab(page, 'Graph');
  await openChat(page);
  await expect(page.getByRole('dialog', { name: 'Music copilot', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Close chat', exact: true }).click();
  await fitAll(page);
  await page.screenshot({ path: testInfo.outputPath('workspace-mobile.png') });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(errors).toEqual([]);
});
