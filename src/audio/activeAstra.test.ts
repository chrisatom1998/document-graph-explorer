import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { DocNode } from '../model/types';
import { ASTRA_PRIMARY_LABELS } from '../ai/astraPrimary';
import { refreshAstraStorage, useAstraTags, type AstraResult } from '../store/astraTags';
import { useGraphStore } from '../store/graphStore';
import { DEFAULT_FILTER, useUiStore } from '../store/uiStore';
import { primaryAstraFor } from './activeAstra';
import { createRecognition } from './recognition';
import { EMPTY_SAMPLE_QUERY, sampleLabelKey, sampleLabels, searchSamples } from './sampleSearch';
import { nodeSoundTags, nodeSoundTagsWithOrigin } from './soundFilterTags';
import { soundMatchLabels } from './soundMatchLabels';
import { nodeStemRoles } from './stemRole';

const clip = (): DocNode => ({
  id: 'sound', title: 'piano.wav', fileType: 'audio', kind: 'document',
  topics: [], keywords: [], entities: [], cluster: 0, degree: 0, status: 'ok', wordCount: 0,
  audio: {
    version: 2, durationSeconds: 4, analyzedSeconds: 4, notes: [], instruments: [],
    recognition: createRecognition(4, 'full', 'hash'),
  },
});
const answer = (...primary: string[]): AstraResult => ({
  at: 1, model: 'astra', audioFingerprint: 'hash', primary, checked: {}, extras: {},
});
const activate = (result: AstraResult) => useAstraTags.setState({
  mode: 'primary', localShort: false, allLabels: true, consent: 'on', results: { sound: result },
});
beforeEach(() => {
  let disk: string | null = null;
  vi.stubGlobal('localStorage', { getItem: () => disk, setItem: (_: string, value: string) => { disk = value; } });
  refreshAstraStorage();
});
afterEach(() => {
  vi.unstubAllGlobals();
  useAstraTags.setState({ consent: 'unset', mode: 'primary', localShort: false, allLabels: false, results: {} });
  useGraphStore.getState().reset();
  useUiStore.setState({ filter: { ...DEFAULT_FILTER } });
});

it('refreshes cached display tags and parts for one node without patching the local graph or filter picks', () => {
  const node = clip();
  useGraphStore.getState().addNodes([node]);
  useUiStore.getState().setFilter({ sounds: ['drums'], stem: 'drums' });
  const graph = useGraphStore.getState();
  const before = structuredClone(node);
  const links = soundMatchLabels(node);
  const filter = useUiStore.getState().filter;
  expect(nodeSoundTags(node)).toEqual(['piano']);
  expect(nodeStemRoles(node)).toEqual(['melody']);
  const first = answer('drums');
  activate(first);
  expect(primaryAstraFor(node.id, node.audio!)).toEqual({ ...first, allLabels: true });
  expect(useUiStore.getState().filter).not.toBe(filter);
  const tags = nodeSoundTagsWithOrigin(node);
  expect(tags).toEqual([{ label: 'drums', confidence: 'possible', fromName: false }]);
  expect(nodeStemRoles(node)).toEqual(['drums']);
  expect(nodeSoundTags(node, true)).toEqual([]);
  useAstraTags.getState().saveResult('other', answer('voice'));
  expect(nodeSoundTagsWithOrigin(node)).toBe(tags);
  useAstraTags.getState().saveResult(node.id, answer('voice'));
  expect(nodeSoundTags(node)).toEqual(['voice']);
  expect(nodeStemRoles(node)).toEqual(['vocals']);
  expect(soundMatchLabels(node)).toEqual(links);
  useAstraTags.getState().saveResult(node.id, answer());
  expect(nodeSoundTags(node)).toEqual([]);
  useAstraTags.getState().clearResults();
  expect(nodeSoundTags(node)).toEqual(['piano']);
  expect(useUiStore.getState().filter).toEqual(filter);
  expect(useGraphStore.getState()).toBe(graph);
  expect(node).toEqual(before);
});

it('switches only the displayed and searchable labels when using the complete cached answer', () => {
  const node = clip();
  const store = useAstraTags.getState();
  store.setConsent('on');
  const result = answer('drums', 'voice');
  store.saveResult(node.id, result);
  expect(primaryAstraFor(node.id, node.audio!)).toBe(result);
  expect(nodeSoundTags(node)).toEqual(['drums', 'piano']);
  const find = (term: string) => searchSamples([node], { ...EMPTY_SAMPLE_QUERY, terms: [term] });
  expect(find('voice')).toHaveLength(0);
  expect(find('piano')).toHaveLength(1);
  store.setAllLabels(true);
  expect(nodeSoundTags(node)).toEqual(['drums', 'voice']);
  expect(find('voice')).toHaveLength(1);
  expect(find('piano')).toHaveLength(0);
  store.setAllLabels(false);
  expect(nodeSoundTags(node)).toEqual(['drums', 'piano']);
  expect(useAstraTags.getState().results[node.id]).toBe(result);
  expect(useAstraTags.getState().consent).toBe('on');
});

it('only publishes eligible matching primary answers and leaves review activity outside the filter store', () => {
  const node = clip();
  const filter = useUiStore.getState().filter;
  useAstraTags.setState({ consent: 'on', mode: 'review', results: { sound: answer('drums') } });
  useAstraTags.getState().saveResult('sound', { at: 2, model: 'astra', checked: { piano: 0 }, extras: {} });
  expect(useUiStore.getState().filter).toBe(filter);
  expect(primaryAstraFor(node.id, node.audio!)).toBeUndefined();
  activate({ ...answer('voice'), audioFingerprint: 'other' });
  expect(nodeSoundTags(node)).toEqual(['piano']);
  activate(answer('voice'));
  expect(nodeSoundTags(node)).toEqual(['voice']);
  useAstraTags.getState().setLocalShort(true);
  expect(nodeSoundTags(node)).toEqual(['piano']);
  activate(answer('drums'));
  expect(nodeSoundTags(node)).toEqual(['drums']);
  useAstraTags.getState().setConsent('off');
  expect(nodeSoundTags(node)).toEqual(['piano']);
  useAstraTags.getState().setConsent('on');
  expect(nodeSoundTags(node)).toEqual(['drums']);
  useAstraTags.getState().setMode('review');
  expect(nodeSoundTags(node)).toEqual(['piano']);
});

it('uses the same canonical spellings for direct answers and search', () => {
  expect(ASTRA_PRIMARY_LABELS.map(sampleLabelKey)).toEqual(ASTRA_PRIMARY_LABELS);
});

it('uses short water answers in filters and search only while the clip is eligible', () => {
  const node = clip();
  node.title = 'sample.wav';
  node.audio!.durationSeconds = 2.25;
  node.audio!.analyzedSeconds = 2.25;
  node.audio!.recognition = createRecognition(2.25, 'full', 'hash');
  const long = { ...node, audio: { ...node.audio!, durationSeconds: 2.26 } };
  const find = (item: DocNode) => searchSamples([item], { ...EMPTY_SAMPLE_QUERY, terms: ['water'] });
  const store = useAstraTags.getState();
  store.setConsent('on');
  store.saveResult(node.id, answer('water ambience'));
  expect(nodeSoundTags(node)).toEqual(['water ambience']);
  expect(nodeSoundTags(node, true)).toEqual([]);
  expect(find(node)[0].reasons).toEqual(['Estimated from audio: water ambience']);
  expect(find(long)).toEqual([]);
  store.setAllLabels(true);
  expect(find(long)).toHaveLength(1);
  store.setAllLabels(false);
  store.setLocalShort(true);
  expect(nodeSoundTags(node)).toEqual([]);
  expect(find(node)).toEqual([]);
});

it('searches primary tags as estimates, keeps unrelated labels and avoids reviving omitted tags from filenames', () => {
  const node = clip();
  node.audio!.copilotProperties = { model: 'local', tags: { source: ['piano', 'flute'], production: [], character: [] } };
  const find = (term: string, confirmedOnly = false) => searchSamples([node], { ...EMPTY_SAMPLE_QUERY, terms: [term], confirmedOnly });
  activate(answer('hi-hat'));
  expect(sampleLabels(node)).toEqual([
    { label: 'flute', source: 'suggested' }, { label: 'hi-hat', source: 'estimated' },
  ]);
  expect(find('closed hat')[0].reasons).toEqual(['Estimated from audio: hi-hat']);
  expect(find('hi hat', true)).toEqual([]);
  expect(find('piano')).toEqual([]);
  expect(find('flute')).toHaveLength(1);
  expect(searchSamples([node], { ...EMPTY_SAMPLE_QUERY, exclude: ['hihat'] })).toEqual([]);
  useAstraTags.getState().setConsent('off');
  expect(find('piano')).toHaveLength(1);
  expect(find('hi-hat')).toEqual([]);
});

it('keeps explicit fixes, empty snapshots and rejections ahead of primary answers in search', () => {
  const at = '2026-10-03T00:00:00Z';
  const node = clip();
  node.audio!.soundTagFixes = [{ dimension: 'source', label: 'piano', action: 'replace', to: { dimension: 'source', label: 'flute' }, at }];
  node.audio!.soundReviews = [{ dimension: 'effect', labelId: 'kick', decision: 'rejected', scope: 'track', at, evidenceRunId: 'r' }];
  activate(answer('kick', 'piano'));
  expect(sampleLabels(node)).toEqual([{ label: 'flute', source: 'confirmed' }]);
  expect(searchSamples([node], { ...EMPTY_SAMPLE_QUERY, terms: ['piano'] })).toEqual([]);
  const corrected = { ...node, audio: { ...node.audio!, confirmedDjTags: { source: [], production: [], character: [] } } };
  expect(sampleLabels(corrected)).toEqual([]);
});
