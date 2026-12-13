// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { DocNode } from '../model/types';
import { loadAstraState, useAstraTags } from '../store/astraTags';
import { useGraphStore } from '../store/graphStore';
import { STORAGE_KEY } from '../store/settingsMigration';
import { useSettingsStore } from '../store/settingsStore';
import { useUiStore } from '../store/uiStore';
import AstraAutoTagger from './AstraAutoTagger';
import SettingsPanel from './SettingsPanel';

const run = vi.hoisted(() => vi.fn());
vi.mock('../ai/astraTagRun', () => ({ runAstraForNode: run }));
vi.mock('../pipeline/coordinator', () => ({ resetCorpus: vi.fn() }));
vi.mock('./LibrarySettings', () => ({ default: () => null }));

const clips = ['one', 'two'].map(id => ({
  id, title: id, kind: 'document', fileType: 'audio', audio: { durationSeconds: 12 },
} as DocNode));

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('No network in settings tests')));
  run.mockImplementation(() => new Promise(() => {}));
  useGraphStore.getState().setPhase('ready');
  useUiStore.getState().setSettingsOpen(true);
  useSettingsStore.setState({ openRouterKey: '', rememberOpenRouterKey: true, offlineMode: false });
  useAstraTags.setState({ ...loadAstraState(null), consent: 'on' });
});

afterEach(() => {
  cleanup();
  run.mockReset();
  useGraphStore.getState().reset();
  useUiStore.getState().setSettingsOpen(false);
  useSettingsStore.setState({ openRouterKey: '', rememberOpenRouterKey: false });
  useAstraTags.setState(loadAstraState(null));
  localStorage.clear();
  vi.unstubAllGlobals();
});

async function openKeyField() {
  render(<><SettingsPanel /><AstraAutoTagger /></>);
  await screen.findByRole('group', { name: 'Astra tagging' });
  fireEvent.click(screen.getByText('AI connections (optional)'));
  return screen.getByLabelText('OpenRouter API key');
}

it.each(['blur', 'Enter', 'close'])('only starts automatic checks with the key committed on %s', async commit => {
  useGraphStore.getState().addNodes(clips);
  const input = await openKeyField();
  expect(input).toHaveAccessibleDescription(/Astra is on.*automatic audio uploads billed to that key/);
  expect(screen.getByRole('button', { name: 'Turn Astra off' })).toHaveAccessibleDescription(/OpenRouter bills your key/);
  input.focus();
  for (const value of ['s', 'sk-', 'sk-test', 'sk-test-complete']) {
    fireEvent.change(input, { target: { value } });
    expect(input).toHaveValue(value);
    expect(useSettingsStore.getState().openRouterKey).toBe('');
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!).openRouterKey).toBe('');
    expect(run).not.toHaveBeenCalled();
  }
  if (commit === 'blur') fireEvent.blur(input);
  else if (commit === 'Enter') fireEvent.keyDown(input, { key: 'Enter' });
  else act(() => useUiStore.getState().setSettingsOpen(false));
  expect(run).toHaveBeenCalledOnce();
  expect(run.mock.calls[0][1]).toBe('sk-test-complete');
  expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!).openRouterKey).toBe('sk-test-complete');
});

it('pauses the old key during replacement, supports session-only keys and commits deletion', async () => {
  useSettingsStore.setState({ openRouterKey: 'old-key', rememberOpenRouterKey: false });
  const input = await openKeyField();
  expect(input).toHaveValue('old-key');
  fireEvent.change(input, { target: { value: 'new-' } });
  act(() => useGraphStore.getState().addNodes(clips));
  expect(input).toHaveValue('new-');
  expect(run).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: 'new-key' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  fireEvent.blur(input);
  expect(run).toHaveBeenCalledOnce();
  expect(run.mock.calls[0][1]).toBe('new-key');
  expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!).openRouterKey).toBe('');
  fireEvent.change(input, { target: { value: '' } });
  expect(run.mock.calls[0][2].aborted).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Close settings' }));
  expect(useSettingsStore.getState().openRouterKey).toBe('');
  expect(run).toHaveBeenCalledOnce();
});
