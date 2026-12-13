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
const file = (id: string, fingerprint = id, durationSeconds = 12) => ({
  id, title: id, fileType: 'audio', audio: { durationSeconds, recognition: { audioFingerprint: fingerprint } },
} as DocNode);
const answer = (fingerprint: string, at = 1) => ({
  at, model: 'test', checked: {}, extras: {}, audioFingerprint: fingerprint,
});
beforeEach(() => {
  run.mockRejectedValue(new Error('Network error: unexpected extra request'));
  useGraphStore.getState().setPhase('ready');
  useSettingsStore.setState({ openRouterKey: 'test-key', offlineMode: false });
  useAstraTags.setState({ consent: 'on', mode: 'primary', localShort: false, results: {} });
});
afterEach(() => {
  cleanup();
  run.mockReset();
  useGraphStore.getState().reset();
  useSettingsStore.setState({ openRouterKey: '', offlineMode: true });
  useAstraTags.setState(loadAstraState(null));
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

it('reserves stale and other-mode answers until explicit recheck', () => {
  const first = file('clip', 'first');
  useGraphStore.getState().addNodes([first, file('review'), file('direct'), file('invalid')]);
  const cached = loadAstraState(JSON.stringify({ results: {
    clip: answer('old'), review: answer('review'), direct: { ...answer('direct'), primary: [] },
    invalid: { ...answer('invalid'), primary: null },
  } })).results;
  expect(astraResultFor(cached, first.id, first.audio)).toBeUndefined();
  useAstraTags.setState({ results: cached });
  render(<AstraAutoTagger/>);
  act(() => useAstraTags.getState().setMode('review'));
  act(() => useAstraTags.getState().setConsent('on'));
  expect(run).not.toHaveBeenCalled();
});

it('cancels an in-flight check when the recording changes before there is a saved answer', async () => {
  useGraphStore.getState().addNodes([file('clip', 'first')]);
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

it('applies the primary limits before queueing, with long excerpts only for explicit review', async () => {
  const nodes = [file('zero', '0', 0), file('bad', 'n', NaN), file('short', 's', 9.99),
    file('ten', '10', 10), file('thirty', '30', 30), file('long', '31', 30.001), file('preview')];
  nodes[6].audio!.stage = 'preview';
  useGraphStore.getState().addNodes(nodes);
  useAstraTags.setState({ localShort: true });
  run.mockImplementation(async (node: DocNode) => ({ ...answer(node.audio!.recognition!.audioFingerprint!),
    ...(useAstraTags.getState().mode === 'primary' ? { primary: [] } : {}) }));
  render(<AstraAutoTagger/>);
  await waitFor(() => expect(useAstraTags.getState().results.thirty).toBeDefined());
  expect(run.mock.calls.map(([n]) => n.id)).toEqual(['ten', 'thirty']);
  act(() => useAstraTags.getState().setMode('review'));
  expect(useAstraTags.getState().consent).toBe('off');
  act(() => useAstraTags.getState().setConsent('on'));
  await waitFor(() => expect(useAstraTags.getState().results.long).toBeDefined());
  expect(run.mock.calls.map(([n]) => n.id)).toEqual(['ten', 'thirty', 'short', 'long']);
});

it('stops sending short clips as soon as the user chooses to keep them local', () => {
  useGraphStore.getState().addNodes([file('clip', 'first', 2)]);
  run.mockReturnValueOnce(new Promise(() => {}));
  render(<AstraAutoTagger/>);
  expect(run).toHaveBeenCalledOnce();
  act(() => useAstraTags.getState().setLocalShort(true));
  expect(run.mock.calls[0][2].aborted).toBe(true);
  expect(screen.queryByText(/Astra is tagging/)).toBeNull();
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

it.each(['OpenRouter HTTP 400', 'Astra returned an invalid tag list.', 'Astra took too long'])(
  'stops paid processing after a service-wide error (%s)', async message => {
    useGraphStore.getState().addNodes([file('one'), file('two')]);
    run.mockRejectedValueOnce(new Error(message));
    render(<AstraAutoTagger/>);
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(run).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Turn Astra off' })).toBeVisible();
  },
);
