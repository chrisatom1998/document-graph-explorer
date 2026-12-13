import { afterEach, expect, it, vi } from 'vitest';
import { loadAstraState, useAstraTags } from './astraTags';

const saved = { at: 1, model: 'astra', checked: { voice: .9 }, extras: {}, audioFingerprint: 'first' };
afterEach(() => {
  vi.unstubAllGlobals();
  useAstraTags.setState({ consent: 'unset', results: {} });
});

it.each(['turning Astra off', 'saving a new answer'])('drops persistent consent without losing saved answers when full storage prevents %s', action => {
  const previous = { consent: 'on' as const, results: { first: saved } };
  let disk = JSON.stringify(previous);
  const capacity = disk.length;
  const setItem = vi.fn((_key: string, value: string) => {
    if (value.length > capacity) throw new Error('QuotaExceededError');
    disk = value;
  });
  vi.stubGlobal('localStorage', { getItem: () => disk, setItem });
  useAstraTags.setState(previous);
  if (action === 'turning Astra off') useAstraTags.getState().setConsent('off');
  else useAstraTags.getState().saveResult('second', { ...saved, audioFingerprint: 'second' });
  expect(setItem).toHaveBeenCalledTimes(2);
  expect(loadAstraState(disk)).toEqual({ ...previous, consent: 'off' });
  if (action === 'saving a new answer') expect(useAstraTags.getState().results.second).toBeDefined();
});
