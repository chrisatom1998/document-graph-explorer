// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import type { DocNode } from '../model/types';
import { MAX_ASTRA_RESULTS, activeAstraResult, astraPending, astraResultFor, loadAstraState, refreshAstraStorage, useAstraTags } from '../store/astraTags';
import { useGraphStore } from '../store/graphStore';
import { useSettingsStore } from '../store/settingsStore';
import AstraAutoTagger from './AstraAutoTagger';
import { AstraValidationError } from '../ai/astraTagCheck';

const run = vi.hoisted(() => vi.fn());
vi.mock('../ai/astraTagRun', () => ({ runAstraForNode: run }));
const file = (id: string, fingerprint = id, durationSeconds = 12) => ({
  id, title: id, fileType: 'audio', audio: { durationSeconds, recognition: { audioFingerprint: fingerprint } },
} as DocNode);
const answer = (fingerprint: string, at = 1) => ({
  at, model: 'test', checked: {}, extras: {}, audioFingerprint: fingerprint,
});
const signedIn = { available: true, signedIn: true, limit: 200, remaining: 200 };
beforeEach(() => {
  run.mockRejectedValue(new Error('Network error: unexpected extra request'));
  useGraphStore.getState().setPhase('ready');
  useSettingsStore.setState({ offlineMode: false });
  useAstraTags.setState({ consent: 'on', mode: 'primary', localShort: false, results: {}, storageIssue: false, session: signedIn });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  run.mockReset();
  useGraphStore.getState().reset();
  useSettingsStore.setState({ offlineMode: true });
  localStorage.removeItem('dge:astra-tags:v1');
  refreshAstraStorage();
  useAstraTags.setState({ ...loadAstraState(null), session: null, storageIssue: false });
});

it('charges once for equal audio with different names and reuses an empty answer after a rename', async () => {
  const digest = 'a'.repeat(64);
  const first = file('Piano.wav', digest), copy = file('Mallet.wav', digest);
  const nodes = [first, copy];
  useGraphStore.getState().addNodes(nodes);
  expect(astraPending(nodes, useAstraTags.getState()).queue).toEqual([first]);
  expect(astraPending(nodes, { ...useAstraTags.getState(), mode: 'review' }).queue).toEqual(nodes);
  run.mockResolvedValueOnce({ ...answer(digest), primary: [] });
  render(<AstraAutoTagger/>);
  await waitFor(() => expect(useAstraTags.getState().results[first.id]?.primary).toEqual([]));
  const state = loadAstraState(localStorage.getItem('dge:astra-tags:v1'));
  expect(activeAstraResult({ ...state, consent: 'on', mode: 'primary' }, copy.id, copy.audio!)?.primary).toEqual([]);
  expect(astraPending([copy], { ...state, mode: 'primary' }).queue).toEqual([]);
  expect(astraPending([copy], { ...state, mode: 'review' }).queue).toEqual([copy]);
  expect(run).toHaveBeenCalledOnce();
});

it('preserves pending charges across copies without sharing name-dependent reviews', () => {
  const digest = 'b'.repeat(64), copy = file('second', digest);
  const state = useAstraTags.getState();
  const attempted = { ...answer(digest), invalid: true as const, attempted: true as const };
  expect(astraPending([copy], { ...state, results: { first: attempted } }).queue).toEqual([]);
  const reviewed = { first: { ...answer(digest), checked: { piano: .95 } } };
  expect(astraPending([copy], { ...state, results: reviewed }).queue).toEqual([copy]);
  expect(activeAstraResult({ ...state, mode: 'review', results: reviewed }, copy.id, copy.audio!)).toBeUndefined();
  const different = { first: { ...answer('c'.repeat(64)), primary: ['piano'] } };
  expect(astraPending([copy], { ...state, results: different }).queue).toEqual([copy]);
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
  expect(run.mock.calls[0][1].aborted).toBe(true);
  await waitFor(() => expect(useAstraTags.getState().results.clip).toEqual(answer('second')));
  await act(async () => finish(answer('first')));
  expect(useAstraTags.getState().results.clip).toEqual(answer('second'));
  expect(run).toHaveBeenCalledTimes(2);
});

it('lets a dispatched request finish when another import starts, without starting another POST', async () => {
  useGraphStore.getState().addNodes([file('clip'), file('next')]);
  let finish!: (value: ReturnType<typeof answer>) => void;
  run.mockImplementationOnce(() => {
    useAstraTags.getState().saveResult('clip', { ...answer('clip'), invalid: true, attempted: true });
    return new Promise(resolve => { finish = resolve; });
  }).mockResolvedValueOnce(answer('next'));
  render(<AstraAutoTagger/>);
  expect(run).toHaveBeenCalledOnce();
  act(() => useGraphStore.getState().setPhase('parsing'));
  expect(run.mock.calls[0][1].aborted).toBe(false);
  expect(run).toHaveBeenCalledOnce();
  await act(async () => finish(answer('clip', 2)));
  expect(useAstraTags.getState().results.clip).toEqual(answer('clip', 2));
  act(() => useGraphStore.getState().setPhase('ready'));
  await waitFor(() => expect(useAstraTags.getState().results.next).toBeDefined());
  expect(run.mock.calls.map(([n]) => n.id)).toEqual(['clip', 'next']);
});

it('honors another tab narrowing or revoking permission and never starts on its opt-in', () => {
  const key = 'dge:astra-tags:v1';
  const notify = (consent: string, localShort: boolean) => act(() => {
    const newValue = JSON.stringify({ consent, mode: 'primary', localShort, results: {} });
    localStorage.setItem(key, newValue);
    window.dispatchEvent(new StorageEvent('storage', { key, newValue }));
  });
  useGraphStore.getState().addNodes([file('short', 'short', 8), file('long')]);
  run.mockImplementation(() => new Promise(() => {}));
  render(<AstraAutoTagger/>);
  notify('on', true);
  expect(run.mock.calls[0][1].aborted).toBe(true);
  expect(run.mock.calls[1][0].id).toBe('long');
  notify('off', true);
  expect(run.mock.calls[1][1].aborted).toBe(true);
  notify('on', false);
  expect(useAstraTags.getState()).toMatchObject({ consent: 'off', localShort: true });
  expect(run).toHaveBeenCalledTimes(2);
});

it('keeps a dispatched attempt off the queue after an opt-out and reload', () => {
  useGraphStore.getState().addNodes([file('clip')]);
  run.mockImplementation(() => new Promise(() => {}));
  const { unmount } = render(<AstraAutoTagger/>);
  act(() => useAstraTags.getState().saveResult('clip', { ...answer('clip'), invalid: true, attempted: true }));
  act(() => useAstraTags.getState().setConsent('off'));
  expect(run.mock.calls[0][1].aborted).toBe(true);
  unmount();
  useAstraTags.setState(loadAstraState(localStorage.getItem('dge:astra-tags:v1')));
  useAstraTags.getState().setConsent('on');
  render(<AstraAutoTagger/>);
  expect(run).toHaveBeenCalledOnce();
});

it('pauses the whole queue when the paid answer no longer fits on disk', async () => {
  useGraphStore.getState().addNodes([file('clip'), file('next')]);
  useAstraTags.getState().setConsent('on');
  const original = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
    if (key === 'dge:astra-tags:v1' && !JSON.parse(value).results.clip?.attempted) throw Error('QuotaExceededError');
    original.call(this, key, value);
  });
  run.mockImplementationOnce(async () => {
    useAstraTags.getState().saveResult('clip', { ...answer('clip'), invalid: true, attempted: true });
    return { ...answer('clip'), primary: ['guitar'] };
  });
  render(<AstraAutoTagger/>);
  expect(await screen.findByRole('alert')).toHaveTextContent('browser could not save');
  expect(useAstraTags.getState()).toMatchObject({ consent: 'off', results: { clip: { primary: ['guitar'] } } });
  const disk = loadAstraState(localStorage.getItem('dge:astra-tags:v1'));
  expect(disk).toMatchObject({ consent: 'off', results: { clip: { attempted: true } } });
  expect(run).toHaveBeenCalledOnce();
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
  expect(run.mock.calls[0][1].aborted).toBe(true);
  expect(screen.queryByText(/Astra is tagging/)).toBeNull();
});

it('only queues files with consent, an online app and an authenticated server session', () => {
  useGraphStore.getState().addNodes([file('clip')]);
  useAstraTags.setState({ consent: 'unset' });
  render(<AstraAutoTagger/>);
  act(() => {
    useSettingsStore.setState({ offlineMode: true });
    useAstraTags.setState({ consent: 'on' });
  });
  act(() => {
    useAstraTags.getState().setSession({ available: false, signedIn: false });
    useSettingsStore.setState({ offlineMode: false });
  });
  act(() => useAstraTags.getState().setSession({ available: true, signedIn: false }));
  expect(run).not.toHaveBeenCalled();
  run.mockReturnValueOnce(new Promise(() => {}));
  act(() => useAstraTags.getState().setSession(signedIn));
  expect(run).toHaveBeenCalledWith(expect.objectContaining({ id: 'clip' }), expect.objectContaining({ aborted: false }), 'automatic');
  act(() => useAstraTags.getState().setSession({ available: true, signedIn: false }));
  expect(run.mock.calls[0][1].aborted).toBe(true);
});

it('cancels an active run on a mode change and waits for fresh permission', () => {
  useGraphStore.getState().addNodes([file('clip')]);
  run.mockImplementation(() => new Promise(() => {}));
  render(<AstraAutoTagger/>);
  act(() => useAstraTags.getState().setMode('catalog'));
  expect(run.mock.calls[0][1].aborted).toBe(true);
  expect(useAstraTags.getState().consent).toBe('off');
  expect(run).toHaveBeenCalledOnce();
  act(() => useAstraTags.getState().setConsent('on'));
  expect(run).toHaveBeenCalledTimes(2);
});

it('saves the last paid reply if quota reaches zero before the answer is stored', async () => {
  useGraphStore.getState().addNodes([file('first'), file('later')]);
  useAstraTags.getState().setSession({ ...signedIn, remaining: 1 });
  let finish!: (value: ReturnType<typeof answer>) => void;
  run.mockImplementationOnce(() => {
    useAstraTags.getState().saveResult('first', { ...answer('first'), invalid: true, attempted: true });
    return new Promise(resolve => { finish = resolve; });
  });
  render(<AstraAutoTagger/>);
  expect(screen.getByRole('status')).toHaveTextContent('Astra is tagging 1 file');
  act(() => useAstraTags.getState().setSession({ ...signedIn, remaining: 0 }));
  expect(run.mock.calls[0][1].aborted).toBe(false);
  await act(async () => finish(answer('first', 2)));
  expect(useAstraTags.getState().results.first).toEqual(answer('first', 2));
  expect(screen.getByRole('status')).toHaveTextContent('midnight UTC');
  expect(run).toHaveBeenCalledOnce();
});

it('stops on a daily-limit refusal from a different tab’s spend', async () => {
  useGraphStore.getState().addNodes([file('one'), file('two')]);
  run.mockRejectedValueOnce(new Error('The daily limit of 200 files is used up.'));
  render(<AstraAutoTagger/>);
  await screen.findByText(/midnight UTC/);
  expect(useAstraTags.getState().session?.remaining).toBe(0);
  expect(run).toHaveBeenCalledOnce();
});

it.each(['Astra could not tag this clip (OpenAI HTTP 400).', 'Astra returned an invalid tag list.', 'Astra took too long',
  'Astra did not return an answer', 'Astra is busy', 'Your OpenAI key is not allowed to use this model.',
  'Astra is not set up', 'Network error', 'Your OpenAI account is out of credit.'])(
  'stops paid processing after a service-wide error (%s)', async message => {
    useGraphStore.getState().addNodes([file('one'), file('two')]);
    run.mockRejectedValueOnce(new Error(message));
    render(<AstraAutoTagger/>);
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(run).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Turn Astra off' })).toBeVisible();
  },
);

it('stops before the next upload if the server rejects the app’s prompt', async () => {
  useGraphStore.getState().addNodes([file('one'), file('two')]);
  run.mockRejectedValueOnce(new AstraValidationError('Update the server.'));
  render(<AstraAutoTagger />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Update the server.');
  expect(run).toHaveBeenCalledOnce();
});

it('refreshes yesterday’s exhausted allowance when returning online', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(Date.UTC(2026, 11, 13, 23, 0)));
  useSettingsStore.setState({ offlineMode: true });
  useAstraTags.getState().setSession({ ...signedIn, remaining: 0 });
  const fetchMock = vi.fn(() => Promise.resolve(Response.json(signedIn)));
  vi.stubGlobal('fetch', fetchMock);
  render(<AstraAutoTagger />);
  vi.setSystemTime(new Date(Date.UTC(2026, 11, 14, 1, 0)));
  expect(fetchMock).not.toHaveBeenCalled();
  await act(async () => useSettingsStore.setState({ offlineMode: false }));
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(useAstraTags.getState().session?.remaining).toBe(200);
});

it('asks the server again after midnight UTC once the day’s allowance is used up', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(Date.UTC(2026, 11, 13, 23, 0)));
  useGraphStore.getState().addNodes([file('clip')]);
  run.mockResolvedValueOnce(answer('clip'));
  const fetchMock = vi.fn(() => Promise.resolve(new Response(JSON.stringify(signedIn), { headers: { 'Content-Type': 'application/json' } })));
  vi.stubGlobal('fetch', fetchMock);
  useAstraTags.getState().setSession({ ...signedIn, remaining: 0 });
  render(<AstraAutoTagger />);
  await act(() => vi.advanceTimersByTimeAsync(59 * 60_000));
  expect(fetchMock).not.toHaveBeenCalled();
  expect(run).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTimeAsync(2 * 60_000));
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(useAstraTags.getState().session?.remaining).toBe(200);
  expect(run).toHaveBeenCalledOnce();
});

it('does not ask the server at start-up unless Astra was turned on', async () => {
  const fetchMock = vi.fn(() => Promise.resolve(new Response('{}')));
  vi.stubGlobal('fetch', fetchMock);
  useAstraTags.setState({ consent: 'unset', results: {}, session: null });
  render(<AstraAutoTagger />);
  act(() => {
    useSettingsStore.setState({ offlineMode: true });
    useAstraTags.setState({ consent: 'on' });
  });
  expect(fetchMock).not.toHaveBeenCalled();
  await act(async () => useSettingsStore.setState({ offlineMode: false }));
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(fetchMock).toHaveBeenCalledWith('/api/astra', expect.objectContaining({ method: 'GET' }));
});
