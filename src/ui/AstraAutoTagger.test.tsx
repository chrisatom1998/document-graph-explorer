// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import AstraAutoTagger from './AstraAutoTagger';
import { useAstraTags } from '../store/astraTags';
import { useSettingsStore } from '../store/settingsStore';
import { useGraphStore } from '../store/graphStore';

const runMock = vi.hoisted(() => vi.fn());
// Reading a clip is stubbed to hand back the file's id, so the send stub can tell which file it got.
vi.mock('../ai/astraTagRun', () => ({ prepareAstraClip: (node: { id: string }) => Promise.resolve(node.id), sendAstraClip: runMock }));

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(Date.UTC(2026, 11, 13, 23, 0))); useSettingsStore.setState({ offlineMode: false }); });
afterEach(() => { cleanup(); runMock.mockReset(); useGraphStore.setState({ nodes: [] } as never); vi.useRealTimers(); vi.unstubAllGlobals(); });

it('asks the server again after midnight UTC once the day’s allowance is used up', async () => {
  const fetchMock = vi.fn(() => Promise.resolve(new Response(JSON.stringify({ available: true, signedIn: true, limit: 200, remaining: 200 }), { headers: { 'Content-Type': 'application/json' } })));
  vi.stubGlobal('fetch', fetchMock);
  useAstraTags.setState({ consent: 'on', results: {}, session: { available: true, signedIn: true, limit: 200, remaining: 0 } });
  render(<AstraAutoTagger />);
  await act(() => vi.advanceTimersByTimeAsync(59 * 60_000));
  expect(fetchMock).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTimeAsync(2 * 60_000));
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(useAstraTags.getState().session?.remaining).toBe(200);
});

it('does not ask the server at start-up unless Astra was turned on', async () => {
  const fetchMock = vi.fn(() => Promise.resolve(new Response('{}')));
  vi.stubGlobal('fetch', fetchMock);
  useAstraTags.setState({ consent: 'unset', results: {}, session: null });
  render(<AstraAutoTagger />);
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(fetchMock).not.toHaveBeenCalled();
});

const clip = (id: string) => ({ id, title: `${id}.wav`, audio: { stage: 'full' } });
const start = (ids: string[], remaining = 200) => {
  useGraphStore.setState({ phase: 'ready', nodes: ids.map(clip) } as never);
  useAstraTags.setState({ consent: 'on', results: {}, session: { available: true, signedIn: true, limit: 200, remaining } });
  return render(<AstraAutoTagger />);
};
const sent = () => runMock.mock.calls.map(([id, , group]) => `${id as string}/${(group as { size: number }).size}`);
const groupIds = () => runMock.mock.calls.map(([, , group]) => (group as { id: string }).id);

it('stops the whole run, and says why, when the key may not use the model', async () => {
  runMock.mockRejectedValue(new Error('Your OpenAI key is not allowed to use this model. Check the key\'s permissions.'));
  const view = start(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(runMock).toHaveBeenCalledTimes(6);
  expect(view.getByRole('alert').textContent).toMatch(/not allowed to use this model/);
});

it('sends six files together, then the rest, and never more than are left today', async () => {
  runMock.mockImplementation(() => Promise.resolve({ result: { checked: {}, extras: {}, at: 1, model: 'm' }, remaining: 100, limit: 200 }));
  start(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(sent()).toEqual(['a/6', 'b/6', 'c/6', 'd/6', 'e/6', 'f/6', 'g/2', 'h/2']);
  expect(Object.keys(useAstraTags.getState().results)).toHaveLength(8);
  expect(new Set(groupIds().slice(0, 6)).size).toBe(1);
  expect(groupIds()[6]).toBe(groupIds()[7]);
  expect(groupIds()[6]).not.toBe(groupIds()[0]);
  cleanup(); runMock.mockClear();
  runMock.mockImplementation(() => Promise.resolve({ result: { checked: {}, extras: {}, at: 1, model: 'm' }, remaining: 0, limit: 200 }));
  start(['a', 'b', 'c'], 2);
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(sent()).toEqual(['a/2', 'b/2']);
});

it('sends a smaller group after a pause when OpenAI says it is busy, and only stops when one file alone is refused', async () => {
  runMock.mockRejectedValue(new Error('Astra is busy. Try again in a minute.'));
  const view = start(['a', 'b', 'c', 'd', 'e', 'f']);
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(sent()).toHaveLength(6);
  expect(view.queryByRole('alert')).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(5000));
  expect(sent().slice(6)).toEqual(['a/3', 'b/3', 'c/3']);
  await act(() => vi.advanceTimersByTimeAsync(5000));
  await act(() => vi.advanceTimersByTimeAsync(5000));
  expect(sent().slice(9)).toEqual(['a/2', 'b/2', 'a/1']);
  expect(view.getByRole('alert').textContent).toMatch(/busy/);
});

it('still pauses and shrinks the group when some files in a busy group were tagged', async () => {
  const ok = { result: { checked: {}, extras: {}, at: 1, model: 'm' }, remaining: 100, limit: 200 };
  runMock.mockImplementation((id: string) => id < 'd' && runMock.mock.calls.length <= 6 ? Promise.resolve(ok) : runMock.mock.calls.length <= 6 ? Promise.reject(new Error('Astra is busy. Try again in a minute.')) : Promise.resolve(ok));
  start(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i']);
  await act(() => vi.advanceTimersByTimeAsync(4000));
  expect(sent()).toHaveLength(6);
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(sent().slice(6, 9)).toEqual(['d/3', 'e/3', 'f/3']);
});

it('asks the server how many files are left once it holds the lock, so another tab\'s use is not overrun', async () => {
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response(JSON.stringify({ available: true, signedIn: true, limit: 200, remaining: 4 }), { headers: { 'Content-Type': 'application/json' } }))));
  runMock.mockResolvedValue({ result: { checked: {}, extras: {}, at: 1, model: 'm' }, remaining: 0, limit: 200 });
  start(['a', 'b', 'c', 'd', 'e', 'f'], 10);
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(sent()).toEqual(['a/4', 'b/4', 'c/4', 'd/4']);
  cleanup(); runMock.mockClear();
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response(JSON.stringify({ available: true, signedIn: true, limit: 200, remaining: 0 }), { headers: { 'Content-Type': 'application/json' } }))));
  start(['a', 'b'], 10);
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(runMock).not.toHaveBeenCalled();
  expect(useAstraTags.getState().session?.remaining).toBe(0);
});
