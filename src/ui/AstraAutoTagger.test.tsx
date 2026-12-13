// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import type { DocNode } from '../model/types';
import { MAX_ASTRA_RESULTS, astraResultFor, loadAstraState, useAstraTags } from '../store/astraTags';
import { useGraphStore } from '../store/graphStore';
import { useSettingsStore } from '../store/settingsStore';
import AstraAutoTagger from './AstraAutoTagger';

const run = vi.hoisted(() => vi.fn());
vi.mock('../ai/astraTagRun', () => ({ runAstraForNode: run }));
const file = (id: string, fingerprint = id) => ({
  id, title: id, fileType: 'audio', audio: { recognition: { audioFingerprint: fingerprint } },
} as DocNode);
const answer = (fingerprint: string, at = 1) => ({
  at, model: 'test', checked: {}, extras: {}, audioFingerprint: fingerprint,
});
beforeEach(() => {
  run.mockRejectedValue(new Error('Network error: unexpected extra request'));
  useGraphStore.getState().setPhase('ready');
  useSettingsStore.setState({ openRouterKey: 'test-key', offlineMode: false });
  useAstraTags.setState({ consent: 'on', results: {} });
});
afterEach(() => {
  cleanup();
  run.mockReset();
  useGraphStore.getState().reset();
  useSettingsStore.setState({ openRouterKey: '', offlineMode: true });
  useAstraTags.setState({ consent: 'unset', results: {} });
  localStorage.removeItem('dge:astra-tags:v1');
});

it('evicts inactive results first and stops when the active library exceeds capacity', async () => {
  const active = Array.from({ length: MAX_ASTRA_RESULTS - 1 }, (_, i) => file('active-' + i));
  useGraphStore.getState().addNodes([...active, file('new'), file('over-limit')]);
  const previous = Object.fromEntries(active.map(n => [n.id, answer(n.id)]));
  previous.inactive = answer('inactive', 100);
  useAstraTags.setState({ results: previous });
  run.mockResolvedValueOnce(answer('new', 101));
  const { unmount } = render(<AstraAutoTagger/>);
  await screen.findByText(/file limit/);
  const results = useAstraTags.getState().results;
  expect(Object.keys(results)).toHaveLength(MAX_ASTRA_RESULTS);
  expect(results.inactive).toBeUndefined();
  expect(results.new).toEqual(answer('new', 101));
  expect(results['active-0']).toBeDefined();
  expect(results['over-limit']).toBeUndefined();
  unmount();
  render(<AstraAutoTagger/>);
  expect(run).toHaveBeenCalledTimes(1);
});

it('rechecks changed audio with the same node id and cancels a stale in-flight check', async () => {
  const first = file('clip', 'first');
  useGraphStore.getState().addNodes([first]);
  const cached = loadAstraState(JSON.stringify({ results: { clip: answer('old') } })).results;
  expect(astraResultFor(cached, first.id, first.audio)).toBeUndefined();
  useAstraTags.setState({ results: cached });
  let finish!: (value: ReturnType<typeof answer>) => void;
  run.mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce(answer('second'));
  render(<AstraAutoTagger/>);
  expect(run).toHaveBeenCalledTimes(1);
  act(() => useGraphStore.getState().patchNodes(new Map([['clip', file('clip', 'second')]])));
  expect(run.mock.calls[0][2].aborted).toBe(true);
  await waitFor(() => expect(useAstraTags.getState().results.clip).toEqual(answer('second')));
  await act(async () => finish(answer('first')));
  expect(useAstraTags.getState().results.clip).toEqual(answer('second'));
  expect(run).toHaveBeenCalledTimes(2);
});

it('does not queue checks without consent, online access and a key', () => {
  useGraphStore.getState().addNodes([file('clip')]);
  useAstraTags.setState({ consent: 'unset' });
  render(<AstraAutoTagger/>);
  act(() => {
    useSettingsStore.setState({ offlineMode: true });
    useAstraTags.setState({ consent: 'on' });
  });
  act(() => useSettingsStore.setState({ offlineMode: false, openRouterKey: ' ' }));
  expect(run).not.toHaveBeenCalled();
});
