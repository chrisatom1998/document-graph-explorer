// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { DocNode } from '../model/types';
import { loadAstraState, useAstraTags } from '../store/astraTags';
import { useGraphStore } from '../store/graphStore';
import { useSettingsStore } from '../store/settingsStore';
import AstraTagCheck, { AstraSettings } from './AstraTagCheck';

const run = vi.hoisted(() => vi.fn());
vi.mock('../ai/astraTagRun', () => ({ runAstraForNode: run }));
const file = (durationSeconds: number, id = 'test') => ({
  id, title: id, fileType: 'audio', audio: { durationSeconds, recognition: { audioFingerprint: id } },
} as DocNode);
const method = () => screen.getByRole('combobox', { name: 'Astra tagging method' });
const short = () => screen.getByRole('checkbox', { name: 'Keep clips under 10 seconds local' });
const enable = () => screen.getByRole('button', { name: /Use Astra for tags|Turn Astra on/ });
const saved = { at: 1, model: 'astra', checked: {}, extras: {} };

beforeEach(() => {
  useGraphStore.getState().setPhase('ready');
  useSettingsStore.setState({ openRouterKey: 'test-key', offlineMode: false });
  useAstraTags.setState(loadAstraState(null));
});
afterEach(() => {
  cleanup();
  run.mockReset();
  useGraphStore.getState().reset();
  useSettingsStore.setState({ openRouterKey: '', offlineMode: true });
  useAstraTags.setState(loadAstraState(null));
  localStorage.removeItem('dge:astra-tags:v1');
});

it('requires separate consent and discloses the catalog cost without expanding the eligible clips', () => {
  useGraphStore.getState().addNodes([file(3), file(10, 'ten'), file(31, 'long')]);
  render(<AstraSettings />);
  fireEvent.click(enable());
  fireEvent.change(method(), { target: { value: 'catalog' } });
  expect(useAstraTags.getState().consent).toBe('off');
  expect(enable()).toHaveAccessibleDescription(/audio for clips up to 30 seconds.*21¢ per file.*172 sound tags.*2 files are ready now/);
  expect(screen.queryByRole('checkbox', { name: /44 benchmark/ })).toBeNull();
  fireEvent.click(short());
  expect(enable()).toHaveAccessibleDescription(/1 file is ready now/);
  fireEvent.click(enable());
  fireEvent.click(short());
  expect(useAstraTags.getState().consent).toBe('off');
});

it.each(['settings', 'clip'])('discloses scope and cost before opt-in in %s and keeps each method opt-in', surface => {
  const clip = file(3);
  useGraphStore.getState().addNodes([clip, file(10, 'ten'), file(31, 'long')]);
  render(surface === 'settings' ? <AstraSettings /> : <AstraTagCheck node={clip}/>);
  expect(method()).toHaveValue('primary');
  expect(short()).not.toBeChecked();
  const full = screen.getByRole('checkbox', { name: 'Use Astra for the 44 benchmark labels' });
  expect(full).not.toBeChecked();
  expect(enable()).toHaveAccessibleDescription(/drums and siren only/);
  expect(enable()).toHaveAccessibleDescription(/OpenRouter sends OpenAI only the audio.*10¢ per file.*Local tagging is free.*future uploads.*5,000.*2 files are ready now/);
  fireEvent.click(short());
  expect(enable()).toHaveAccessibleDescription(/1 file is ready now/);
  fireEvent.click(enable());
  fireEvent.click(full);
  expect(useAstraTags.getState().allLabels).toBe(true);
  expect(loadAstraState(localStorage.getItem('dge:astra-tags:v1')).allLabels).toBe(true);
  expect(useAstraTags.getState()).toMatchObject({ consent: 'on', mode: 'primary', localShort: true });
  expect(screen.queryByRole('button', { name: /Ask Astra now/ })).toBeNull();
  fireEvent.change(method(), { target: { value: 'review' } });
  expect(useAstraTags.getState().consent).toBe('off');
  expect(enable()).toHaveAccessibleDescription(/first 30 seconds.*local tag names.*file and folder names.*2¢ per file.*3 files are ready now/);
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(run).not.toHaveBeenCalled();
});

it('keeps long files local until explicit review and allows opting out while offline', () => {
  useAstraTags.setState({ consent: 'on' });
  render(<AstraTagCheck node={file(300)} />);
  expect(screen.queryByRole('button', { name: /Ask Astra now/ })).toBeNull();
  fireEvent.change(method(), { target: { value: 'review' } });
  fireEvent.click(enable());
  expect(screen.getByRole('button', { name: /Ask Astra now/ })).toBeEnabled();
  act(() => useSettingsStore.setState({ offlineMode: true }));
  expect(screen.queryByRole('button', { name: /Ask Astra now/ })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Turn Astra off' }));
  expect(enable()).toBeDisabled();
  expect(run).not.toHaveBeenCalled();
});

it('requires a deliberate paid recheck to replace an answer for different audio or mode', async () => {
  const old = { ...saved, checked: { voice: 1 }, audioFingerprint: 'previous' };
  useAstraTags.setState({ consent: 'on', mode: 'primary', results: { test: old } });
  run.mockResolvedValueOnce({ ...saved, primary: [], audioFingerprint: 'test' });
  render(<AstraTagCheck node={file(12)} />);
  expect(screen.getByText(/saved answer uses different audio/)).toBeVisible();
  expect(run).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: /Ask Astra again \(about .*¢\)/ }));
  await waitFor(() => expect(useAstraTags.getState().results.test.primary).toEqual([]));
  expect(run).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(/saved answer uses different audio/)).toBeNull();
});

it('explains that retrying an interrupted request may incur a second charge', () => {
  const attempted = { ...saved, attempted: true as const, invalid: true as const };
  useAstraTags.setState({ consent: 'on', results: { test: attempted } });
  render(<AstraTagCheck node={file(12)} />);
  expect(screen.getByText(/asking again may cost extra/)).toBeVisible();
  expect(screen.getByRole('button', { name: /Ask Astra again/ })).toBeEnabled();
  expect(run).not.toHaveBeenCalled();
});

it('aborts a manual check when the mode changes and ignores late replies', async () => {
  useAstraTags.setState({ consent: 'on' });
  let respond!: (result: typeof saved) => void;
  run.mockReturnValueOnce(new Promise(resolve => { respond = resolve; }));
  render(<AstraTagCheck node={file(12)} />);
  fireEvent.click(screen.getByRole('button', { name: /Ask Astra now/ }));
  fireEvent.change(method(), { target: { value: 'review' } });
  expect(run.mock.calls[0][2].aborted).toBe(true);
  await act(async () => respond(saved));
  expect(useAstraTags.getState().results.test).toBeUndefined();
});

it('disables sending without a key and never starts before analysis is ready', () => {
  useAstraTags.setState({ consent: 'on' });
  useSettingsStore.setState({ openRouterKey: '' });
  const clip = file(12);
  const view = render(<AstraTagCheck node={clip} />);
  expect(screen.queryByRole('button', { name: /Ask Astra now/ })).toBeNull();
  act(() => {
    useSettingsStore.setState({ openRouterKey: 'key' });
    useGraphStore.getState().setPhase('idle');
  });
  expect(screen.queryByRole('button', { name: /Ask Astra now/ })).toBeNull();
  view.rerender(<AstraTagCheck node={{ ...clip, audio: { ...clip.audio!, stage: 'preview' } }} />);
  act(() => useGraphStore.getState().setPhase('ready'));
  expect(screen.queryByRole('button', { name: /Ask Astra now/ })).toBeNull();
  expect(run).not.toHaveBeenCalled();
});
