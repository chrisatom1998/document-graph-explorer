import { afterEach, expect, it, vi } from 'vitest';
import type { MusicAnalysis } from '../audio/musicTypes';
import { activeAstraResult, astraSlot, loadAstraState, useAstraTags } from './astraTags';

const saved = { at: 1, model: 'astra', checked: { voice: .9 }, extras: {}, audioFingerprint: 'first' };

it('finds a paid answer for the selected method even when a newer copy used a different prompt', () => {
  const audioFingerprint = 'b'.repeat(64);
  const audio = { durationSeconds: 5, recognition: { audioFingerprint } } as MusicAnalysis;
  const state = loadAstraState(JSON.stringify({ consent: 'on', mode: 'primary', results: {
    a: { ...saved, audioFingerprint, primary: ['siren'] },
    b: { ...saved, at: 2, audioFingerprint, catalog: ['clock'] },
  } }));
  for (const id of ['a', 'b', 'copy']) {
    expect(activeAstraResult(state, id, audio)?.primary).toEqual(['siren']);
    expect(activeAstraResult({ ...state, mode: 'catalog' }, id, audio)?.catalog).toEqual(['clock']);
  }
  expect(astraSlot(state.results, 'review', 'copy', audio)).toBeUndefined();
});

it('keeps the two audio-only prompts separate without re-queuing the paid clip or a renamed copy', () => {
  const audioFingerprint = 'd'.repeat(64);
  const audio = { durationSeconds: 5, recognition: { audioFingerprint } } as MusicAnalysis;
  const state = loadAstraState(JSON.stringify({ consent: 'on', mode: 'catalog', results: {
    a: { ...saved, audioFingerprint, catalog: ['supersaw'] },
    b: { ...saved, catalog: [], primary: [] },
    c: { ...saved, catalog: ['unknown'] },
    d: { ...saved, primary: ['voice'] },
  } }));
  expect(state.mode).toBe('catalog');
  expect(state.results.b.invalid).toBe(true);
  expect(state.results.c.invalid).toBe(true);
  expect(activeAstraResult(state, 'renamed', audio)).toMatchObject({ catalog: ['supersaw'], checked: {} });
  expect(activeAstraResult({ ...state, localShort: true }, 'a', audio)).toBeUndefined();
  expect(activeAstraResult({ ...state, mode: 'primary' }, 'a', audio)).toBeUndefined();
  expect(activeAstraResult({ ...state, mode: 'review' }, 'a', audio)).toBeUndefined();
  expect(astraSlot(state.results, 'primary', 'renamed', audio)).toBe('a');
  expect(astraSlot(state.results, 'catalog', 'd', audio)).toBe('d');
});
afterEach(() => {
  vi.unstubAllGlobals();
  useAstraTags.setState({ ...loadAstraState(null), storageIssue: false });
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
  expect(loadAstraState(disk)).toEqual({ ...previous, consent: 'off', mode: 'primary', localShort: false, allLabels: false });
  expect(useAstraTags.getState().consent).toBe('off');
  if (action === 'saving a new answer') expect(useAstraTags.getState().results.second).toBeDefined();
});

it('requires a new opt-in after browser storage becomes available', () => {
  let blocked = true;
  let disk: string | null = null;
  vi.stubGlobal('localStorage', { getItem: () => disk, setItem: (_: string, value: string) => {
    if (blocked) throw new Error('QuotaExceededError');
    disk = value;
  } });
  useAstraTags.getState().setConsent('on');
  expect(useAstraTags.getState()).toMatchObject({ consent: 'off', storageIssue: true });
  blocked = false;
  useAstraTags.getState().setConsent('on');
  expect(useAstraTags.getState()).toMatchObject({ consent: 'on', storageIssue: false });
  expect(loadAstraState(disk).consent).toBe('on');
});

const clip = (durationSeconds = 15, audioFingerprint = 'first') =>
  ({ durationSeconds, recognition: { audioFingerprint } } as MusicAnalysis);

it('keeps legacy opt-ins on review and persists explicit mode and duration choices', () => {
  let disk = JSON.stringify({ consent: 'on', results: { first: saved } });
  vi.stubGlobal('localStorage', { getItem: () => disk, setItem: (_: string, value: string) => { disk = value; } });
  const legacy = loadAstraState(disk);
  expect(legacy.mode).toBe('review');
  expect(activeAstraResult(legacy, 'first', clip(120))).toEqual(saved);
  useAstraTags.setState(legacy);
  const { setMode, setConsent, setLocalShort } = useAstraTags.getState();
  setMode('primary');
  expect(loadAstraState(disk)).toMatchObject({ mode: 'primary', consent: 'off', results: legacy.results });
  setConsent('on');
  setLocalShort(true);
  expect(loadAstraState(disk)).toMatchObject({ mode: 'primary', consent: 'on', localShort: true });
  expect(activeAstraResult(loadAstraState(disk), 'first', clip())).toBeUndefined();
  setLocalShort(false);
  expect(loadAstraState(disk).consent).toBe('off');
});

it('accepts an empty prediction and discards any accompanying review probabilities', () => {
  const state = loadAstraState(JSON.stringify({ consent: 'on', mode: 'primary', localShort: true,
    results: { first: { ...saved, primary: [] }, second: { ...saved, primary: ['voice', 'rain ambience'] } } }));
  expect(activeAstraResult(state, 'first', clip())).toMatchObject({ primary: [], checked: {}, extras: {} });
  expect(activeAstraResult(state, 'second', clip(10))?.primary).toEqual(['voice', 'rain ambience']);
  expect(activeAstraResult(state, 'first', clip(9.99))).toBeUndefined();
  expect(activeAstraResult(state, 'first', clip(31))).toBeUndefined();
  expect(activeAstraResult(state, 'first', clip(15, 'second'))).toBeUndefined();
  expect(activeAstraResult(state, 'first', { ...clip(), stage: 'preview' })).toBeUndefined();
  expect(activeAstraResult({ ...state, mode: 'review' }, 'first', clip())).toBeUndefined();
  expect(activeAstraResult({ ...state, consent: 'off' }, 'first', clip())).toBeUndefined();
});

it('pauses instead of assuming consent covers a malformed scope', () => {
  expect(loadAstraState('{"consent":"on","mode":"other"}').consent).toBe('off');
  expect(loadAstraState('{"consent":"on","mode":"primary","localShort":"false"}').consent).toBe('off');
});

it.each([
  { consent: 'off', mode: 'primary', localShort: false, expected: 'off' },
  { consent: 'on', mode: 'primary', localShort: true, expected: 'on' },
  { consent: 'on', mode: 'review', localShort: false, expected: 'off' },
])('a late result cannot restore the previous grant after another tab sets $mode $consent $localShort', ({ expected, ...next }) => {
  let disk: string | null = null;
  vi.stubGlobal('localStorage', { getItem: () => disk, setItem: (_: string, value: string) => { disk = value; } });
  useAstraTags.getState().setConsent('on');
  disk = JSON.stringify({ ...next, results: { other: saved } });
  useAstraTags.getState().saveResult('first', saved);
  expect(useAstraTags.getState()).toMatchObject({ consent: expected, mode: 'primary', localShort: next.localShort });
  expect(loadAstraState(disk)).toEqual({ ...next, allLabels: false, results: { other: saved, first: saved } });
});

it('keeps corrupt primary answers off both displays and reserves their cache slots after reloading', () => {
  for (const primary of [null, 'voice', ['not a tag'], ['voice', 'voice'], [0.9]]) {
    const decoded = loadAstraState(JSON.stringify({ consent: 'on', mode: 'primary', results: { first: { ...saved, primary } } }));
    const reloaded = loadAstraState(JSON.stringify(decoded));
    expect(reloaded.results.first).toMatchObject({ invalid: true, checked: {}, extras: {} });
    expect(activeAstraResult(reloaded, 'first', clip())).toBeUndefined();
    expect(activeAstraResult({ ...reloaded, mode: 'review' }, 'first', clip())).toBeUndefined();
  }
});
