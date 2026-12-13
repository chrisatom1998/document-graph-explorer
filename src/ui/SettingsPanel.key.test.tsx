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
const signedIn = { available: true, signedIn: true, limit: 200, remaining: 200 };

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('No network in settings tests')));
  run.mockImplementation(() => new Promise(() => {}));
  useGraphStore.getState().setPhase('ready');
  useUiStore.getState().setSettingsOpen(true);
  useSettingsStore.setState({ chatProvider: 'local', enrichProvider: 'openrouter',
    openRouterKey: '', rememberOpenRouterKey: true, offlineMode: false });
  useAstraTags.setState({ ...loadAstraState(null), session: signedIn, storageIssue: false });
});

afterEach(() => {
  cleanup();
  run.mockReset();
  useGraphStore.getState().reset();
  useUiStore.getState().setSettingsOpen(false);
  useSettingsStore.setState({ chatProvider: 'local', enrichProvider: 'openrouter', openRouterKey: '', rememberOpenRouterKey: false });
  useAstraTags.setState({ ...loadAstraState(null), session: null, storageIssue: false });
  localStorage.clear();
  vi.unstubAllGlobals();
});

async function openConnections(controls: 'group' | 'form' = 'group') {
  render(<><SettingsPanel /><AstraAutoTagger /></>);
  await screen.findByRole(controls, { name: 'Astra tagging' });
  fireEvent.click(screen.getByText('AI connections (optional)'));
}

it.each(['blur', 'Enter', 'close'])('commits the OpenRouter key on %s without granting Astra permission', async commit => {
  useGraphStore.getState().addNodes(clips);
  await openConnections();
  const input = screen.getByLabelText('OpenRouter API key');
  expect(input).toHaveAccessibleDescription(/OpenRouter chat and document AI/);
  expect(screen.getByRole('button', { name: 'Use Astra for tags' })).toHaveAccessibleDescription(/OpenAI bills your account/);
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
  expect(run).not.toHaveBeenCalled();
  expect(useAstraTags.getState()).toMatchObject({ session: signedIn, consent: 'unset' });
  expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!).openRouterKey).toBe('sk-test-complete');
});

it('does not sign into Astra with an OpenRouter key even if an older consent is still on', async () => {
  const session = { available: true, signedIn: false };
  useAstraTags.setState({ session, consent: 'on' });
  useGraphStore.getState().addNodes(clips);
  await openConnections('form');
  const input = screen.getByLabelText('OpenRouter API key');
  fireEvent.change(input, { target: { value: 'text-only-key' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(useSettingsStore.getState().openRouterKey).toBe('text-only-key');
  expect(screen.getByLabelText('OpenAI API key for Astra')).toHaveValue('');
  expect(useAstraTags.getState().session).toEqual(session);
  expect(fetch).not.toHaveBeenCalledWith('/api/astra', expect.anything());
  expect(run).not.toHaveBeenCalled();
});

it('keeps OpenRouter keys private to the tab and leaves an active Astra request alone', async () => {
  useSettingsStore.setState({ openRouterKey: 'old-key', rememberOpenRouterKey: false });
  useAstraTags.setState({ consent: 'on' });
  useGraphStore.getState().addNodes(clips);
  await openConnections();
  const input = screen.getByLabelText('OpenRouter API key');
  expect(run).toHaveBeenCalledOnce();
  expect(run).toHaveBeenCalledWith(clips[0], expect.any(AbortSignal), 'automatic');
  expect(input).toHaveValue('old-key');
  fireEvent.change(input, { target: { value: 'new-' } });
  expect(input).toHaveValue('new-');
  expect(useSettingsStore.getState().openRouterKey).toBe('');
  fireEvent.change(input, { target: { value: 'new-key' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  fireEvent.blur(input);
  expect(useSettingsStore.getState().openRouterKey).toBe('new-key');
  expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!).openRouterKey).toBe('');
  fireEvent.change(input, { target: { value: '' } });
  fireEvent.click(screen.getByRole('button', { name: 'Close settings' }));
  expect(useSettingsStore.getState().openRouterKey).toBe('');
  expect(run).toHaveBeenCalledOnce();
  expect(run.mock.calls[0][1].aborted).toBe(false);
  expect(useAstraTags.getState()).toMatchObject({ session: signedIn, consent: 'on' });
});

it('offers the OpenRouter key only when a document provider uses it', async () => {
  useSettingsStore.setState({ chatProvider: 'local', enrichProvider: 'ollama' });
  await openConnections();
  expect(screen.queryByLabelText('OpenRouter API key')).toBeNull();
  fireEvent.change(screen.getByLabelText('Chat provider'), { target: { value: 'openrouter' } });
  expect(screen.getByLabelText('OpenRouter API key')).toBeVisible();
  expect(useAstraTags.getState().consent).toBe('unset');
  expect(run).not.toHaveBeenCalled();
});
