import { describe, expect, it } from 'vitest';
import { applyAstraTags, ASTRA_SCORE, catalogSuggestions } from './astraSoundSummary';
import { loadAstraState } from '../store/astraTags';
import type { MusicAnalysis } from './musicTypes';
import type { Dimension } from './recognition';

const row = (label: string, origin = 'model estimate', dimension: Dimension = 'source') => ({ dimension, label, origin, scores: [{ model: 'tagger', score: 0.7 }] });

describe('applyAstraTags', () => {
  it('ignores cached assisted extras for signal words and manual-only labels', () => {
    const result = { at: 2, model: 'astra', checked: {}, extras: { airy: 1, warm: 1, distorted: 1 } };
    expect(applyAstraTags([], result)).toEqual([]);
  });
  it('keeps catalog suggestions separate and respects corrections, signal words and manual tags', () => {
    const catalog = ['piano', 'clock', 'supersaw', 'typing', 'warm', 'reverse effect', 'unknown'];
    const audio = { soundTagFixes: [{ dimension: 'effect', label: 'typing', action: 'remove', at: 'now' }] } as MusicAnalysis;
    const labels = [row('piano')];
    expect(applyAstraTags(labels, { at: 1, model: 'astra', catalog, checked: { piano: 0 }, extras: {} })).toBe(labels);
    expect(catalogSuggestions(audio, catalog, new Set(['piano', 'effect:clock']), false))
      .toEqual([{ dimension: 'effect', label: 'supersaw' }]);
    expect(catalogSuggestions({ ...audio, confirmedDjTags: {} } as MusicAnalysis, catalog, new Set(), true)).toEqual([]);
  });
  it('leaves tags alone without an Astra result', () => {
    const labels = [row('kick')];
    expect(applyAstraTags(labels, undefined)).toBe(labels);
  });
  it('keeps what Astra hears, drops what it does not, keeps your confirmations and unanswered tags, adds extras', () => {
    const out = applyAstraTags([row('kick'), row('snare'), row('piano', 'confirmed by you'), row('clap')],
      { at: 1, model: 'm', checked: { kick: 0.9, snare: 0.2, piano: 0.1 }, extras: { 'vocal chant': 0.8, 'dragon': 0.9, 'flute': 0.3 } });
    expect(out.map(r => r.label)).toEqual(['kick', 'piano', 'clap', 'vocal chant']);
    expect(out[0].scores?.[0]).toEqual({ model: ASTRA_SCORE, score: 0.9 });
    expect(out[3]).toMatchObject({ dimension: 'effect', origin: 'model estimate', astra: 0.8 });
  });
  it('keeps rejected aliases and newly hidden or corrected extras out of the review', () => {
    const audio: MusicAnalysis = { version: 2, durationSeconds: 8, analyzedSeconds: 8, instruments: [], notes: [],
      soundTagFixes: [{ at: '2026-12-13T00:00:00Z', action: 'remove', dimension: 'source', label: 'harp' }] };
    const answer = { at: 1, model: 'm', checked: { cymbals: .1 },
      extras: { cymbal: .95, distorted: .94, harp: .93, cowbell: .92, flute: .91 } };
    const show = (showHidden: boolean) => applyAstraTags([row('cymbals')], answer, { audio, showHidden }).map(r => r.label);
    expect(show(true)).toEqual(['cowbell', 'flute']);
    expect(show(false)).toEqual(['flute']);
  });
  it('respects listener choices when a suggestion has the same name in another dimension', () => {
    const at = '2026-12-13T00:00:00Z';
    const audio: MusicAnalysis = {
      version: 2, durationSeconds: 8, analyzedSeconds: 8, instruments: [], notes: [],
      confirmedInstruments: ['hi-hat'],
      soundTagFixes: [{ at, action: 'remove', dimension: 'source', label: 'bongo' }],
      soundReviews: [
        { dimension: 'vocal', labelId: 'choir', decision: 'rejected', scope: 'track', at, evidenceRunId: 'r' },
        { dimension: 'vocal', labelId: 'vocal chops', decision: 'uncertain', scope: 'track', at, evidenceRunId: 'r' },
      ],
    };
    const extras = { 'hi-hat': .9, bongo: .9, choir: .9, 'vocal chops': .9, kick: .9 };
    const answer = { at: 1, model: 'm', checked: {}, extras };
    const rows = applyAstraTags([], answer, { audio, showHidden: true });
    expect(rows).toEqual([expect.objectContaining({ dimension: 'effect', label: 'kick' })]);
    expect(catalogSuggestions(audio, Object.keys(extras), new Set(), true)).toEqual([{ dimension: 'effect', label: 'kick' }]);
  });
});

describe('loadAstraState', () => {
  it('defaults to asking and drops malformed rows', () => {
    expect(loadAstraState(null)).toEqual({ consent: 'unset', mode: 'primary', localShort: false, allLabels: false, results: {} });
    expect(loadAstraState('nope')).toEqual({ consent: 'unset', mode: 'primary', localShort: false, allLabels: false, results: {} });
    const s = loadAstraState(JSON.stringify({ consent: 'on', results: { a: { at: 1, model: 'm', checked: { kick: 2, x: 'y' }, extras: [] }, b: { at: 'x' } } }));
    expect(s).toEqual({ consent: 'on', mode: 'review', localShort: false, allLabels: false, results: { a: { at: 1, model: 'm', checked: { kick: 1 }, extras: {} } } });
  });
});
