import { afterEach, describe, expect, it } from 'vitest';
import { ASTRA_PRIMARY_LABELS } from '../ai/astraPrimary';
import { isReliableSound, type DisplaySound } from './confidentSoundSummary';
import { setHiddenSoundTagsShown } from './hiddenSoundTagsSwitch';
import type { MusicAnalysis } from './musicTypes';
import { inPrimaryScope, primarySounds } from './primarySounds';
import { displayedSounds } from './soundFilterTags';
import { needsFixChip, sanitizeSoundTagFixes } from './soundTagFixes';

const audio: MusicAnalysis = { version: 2, durationSeconds: 12, analyzedSeconds: 12, instruments: [], notes: [] };
const at = '2026-12-13T00:00:00Z';
const estimate = (label: string, extra: Partial<DisplaySound> = {}): DisplaySound => ({
  label, dimension: 'source', origin: 'model estimate', tier: 'likely', ...extra,
});
afterEach(() => setHiddenSoundTagsShown(true));

describe('direct Astra tag selection', () => {
  it('routes exactly the measured pair on longer clips and keeps the rest local', () => {
    const local = [estimate('guitar'), estimate('piano'), estimate('drums')];
    const mixed = primarySounds(audio, local, ['voice', 'siren']);
    expect(mixed).toEqual([local[0], local[1],
      expect.objectContaining({ dimension: 'effect', label: 'siren', astraPrimary: true })]);
    const all = primarySounds(audio, [], [...ASTRA_PRIMARY_LABELS]);
    expect(all.map(s => s.dimension + ':' + s.label)).toEqual(['source:drums', 'effect:siren']);
    expect(primarySounds(audio, local, [])).toEqual(local.slice(0, 2));
    expect(primarySounds(audio, local, ['invalid'])).toBe(local);
  });

  it('only delegates water through the one-shot boundary in the standard direct mode', () => {
    const water = estimate('water ambience', { dimension: 'effect' });
    const short = { ...audio, durationSeconds: 2.25 };
    expect(primarySounds(short, [], [...ASTRA_PRIMARY_LABELS]).map(s => s.label))
      .toEqual(['drums', 'siren', 'water ambience']);
    expect(inPrimaryScope('effect', 'water', false, .1)).toBe(true);
    expect(primarySounds(short, [water], [])).toEqual([]);
    expect(primarySounds(short, [], [water.label])).toEqual([
      expect.objectContaining({ label: water.label, tier: 'possible', astraPrimary: true }),
    ]);
    expect(primarySounds(short, [water], [water.label]).filter(isReliableSound)).toHaveLength(1);
    for (const durationSeconds of [2.250001, 10, 0, -1, NaN, Infinity]) {
      const other = { ...audio, durationSeconds };
      expect(primarySounds(other, [water], [])).toEqual([water]);
      expect(primarySounds(other, [], [water.label])).toEqual([]);
    }
    expect(primarySounds(audio, [], [water.label], true)).toHaveLength(1);
  });

  it('keeps water reviews and fallback hints separate from a valid empty answer', () => {
    const short = { ...audio, durationSeconds: 1 };
    const node = { title: 'river.wav' };
    const hints = (answer?: string[]) => displayedSounds(short, node, undefined, answer).hints.map(s => s.label);
    expect(hints()).toContain('water ambience');
    expect(hints(['unknown'])).toEqual(hints());
    expect(hints([])).not.toContain('water ambience');
    expect(displayedSounds(audio, node, undefined, []).hints.map(s => s.label)).toContain('water ambience');
    const rejected: MusicAnalysis = { ...short, soundReviews: [{ dimension: 'effect', labelId: 'water ambience',
      decision: 'rejected', scope: 'track', evidenceRunId: 'r', at }] };
    expect(displayedSounds(rejected, node, undefined, ['water ambience']).scored).toEqual([]);
    const kept: MusicAnalysis = { ...short, soundTagFixes: [{ dimension: 'effect', label: 'water ambience', action: 'keep', at }] };
    expect(displayedSounds(kept, node, undefined, []).scored).toContainEqual(
      expect.objectContaining({ label: 'water ambience', origin: 'confirmed by you' }),
    );
  });

  it('accepts all 44 measured labels and can save a correction for every one', () => {
    const heard = primarySounds(audio, [], [...ASTRA_PRIMARY_LABELS], true);
    expect(heard.map(s => s.label)).toEqual(ASTRA_PRIMARY_LABELS);
    expect(heard).toHaveLength(44);
    expect(heard.every(s => inPrimaryScope(s.dimension, s.label, true) && needsFixChip(s))).toBe(true);
    expect(sanitizeSoundTagFixes(heard.map(s => ({ ...s, action: 'remove', at })))).toHaveLength(44);
    expect(heard.find(s => s.label === 'cymbal')?.dimension).toBe('effect');
    expect(heard.find(s => s.label === 'breath')?.dimension).toBe('source');
  });

  it('preserves unrelated estimates and listener decisions even on a valid empty response', () => {
    const flute = estimate('flute');
    const piano = estimate('piano', { origin: 'confirmed by you' });
    const local = [estimate('kick', { dimension: 'effect' }), estimate('cymbals'), estimate('acoustic guitar'), flute, piano];
    expect(primarySounds(audio, local, [], true)).toEqual([flute, piano]);
    expect(primarySounds(audio, local, undefined, true)).toBe(local);
    expect(primarySounds(audio, local, ['unknown'], true)).toBe(local);
    expect(primarySounds(audio, local, ['voice', 'voice'], true)).toBe(local);
  });

  it('requires reliable local corroboration and never fabricates a confidence score', () => {
    const scores = [{ model: 'local', score: .9 }];
    const local = [estimate('guitar', { scores }), estimate('piano', { maybe: true }), estimate('cymbals', { coverageUnknown: true })];
    const heard = primarySounds(audio, local, ['guitar', 'piano', 'voice', 'cymbal'], true);
    expect(heard.filter(isReliableSound).map(s => s.label)).toEqual(['guitar']);
    expect(heard[0].scores).toBe(scores);
    expect(heard.slice(1).every(s => needsFixChip(s) && !s.scores)).toBe(true);
  });

  it('respects saved reviews, quick fixes, empty snapshots and the hidden-tag switch', () => {
    const primary = ['piano', 'voice', 'guitar', 'cowbell', 'kick'];
    setHiddenSoundTagsShown(false);
    const edited: MusicAnalysis = { ...audio,
      soundReviews: [{ dimension: 'source', labelId: 'voice', at, scope: 'track', evidenceRunId: 'r', decision: 'rejected' }],
      soundTagFixes: [
        { dimension: 'source', label: 'acoustic guitar', action: 'remove', at },
        { dimension: 'source', label: 'piano', action: 'replace', to: { dimension: 'source', label: 'organ' }, at },
      ] };
    const rows = displayedSounds(edited, undefined, undefined, primary, true).scored;
    expect(rows.map(s => s.label).sort()).toEqual(['kick', 'organ']);
    expect(rows.find(s => s.label === 'organ')?.origin).toBe('confirmed by you');
    expect(primarySounds({ ...audio, confirmedInstruments: [] }, [], primary, true).map(s => s.label)).toEqual(['kick']);
    expect(primarySounds({ ...audio, confirmedDjTags: { source: [], production: [], character: [] } }, [], primary, true)).toEqual([]);
  });

  it('does not restore a rejected primary tag from a title', () => {
    const node = { title: 'piano.wav' };
    expect(displayedSounds(audio, node).hints.some(s => s.label === 'piano')).toBe(true);
    expect(displayedSounds(audio, node, undefined, []).hints.some(s => s.label === 'piano')).toBe(true);
    expect(displayedSounds(audio, node, undefined, [], true).hints.some(s => s.label === 'piano')).toBe(false);
  });

  it('respects decisions on a same-name instrument in the 44-label mode', () => {
    const show = (updates: Partial<MusicAnalysis>) => displayedSounds(
      { ...audio, ...updates }, undefined, undefined, ['hi-hat', 'kick'], true,
    ).scored;
    const native = { dimension: 'source', label: 'hi-hat', at } as const;
    expect(show({}).map(r => r.label)).toEqual(['hi-hat', 'kick']);
    for (const decision of ['rejected', 'uncertain'] as const) {
      const soundReviews = [{ dimension: native.dimension, labelId: native.label, decision, at, scope: 'track' as const, evidenceRunId: 'r' }];
      expect(show({ soundReviews }).map(r => r.label)).toEqual(['kick']);
    }
    expect(show({ soundTagFixes: [{ ...native, action: 'remove' }] }).map(r => r.label)).toEqual(['kick']);
    expect(show({ confirmedInstruments: ['hi-hat'] })).toEqual([
      { dimension: 'source', label: 'hi-hat', origin: 'confirmed by you' },
      expect.objectContaining({ label: 'kick', astraPrimary: true }),
    ]);
  });
});
