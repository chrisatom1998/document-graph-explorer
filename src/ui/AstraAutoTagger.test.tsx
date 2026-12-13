// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import AstraAutoTagger from './AstraAutoTagger';
import { useAstraTags } from '../store/astraTags';
import { useSettingsStore } from '../store/settingsStore';
import { useGraphStore } from '../store/graphStore';

const runMock = vi.hoisted(() => vi.fn());
vi.mock('../ai/astraTagRun', () => ({ runAstraForNode: runMock }));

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

it('stops the whole run, and says why, when the key may not use the model', async () => {
  runMock.mockRejectedValue(new Error('Your OpenAI key is not allowed to use this model. Check the key\'s permissions.'));
  const clip = (id: string) => ({ id, title: `${id}.wav`, audio: { stage: 'full' } });
  useGraphStore.setState({ phase: 'ready', nodes: [clip('a'), clip('b'), clip('c')] } as never);
  useAstraTags.setState({ consent: 'on', results: {}, session: { available: true, signedIn: true, limit: 200, remaining: 200 } });
  const view = render(<AstraAutoTagger />);
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(runMock).toHaveBeenCalledTimes(1);
  expect(view.getByRole('alert').textContent).toMatch(/not allowed to use this model/);
});
