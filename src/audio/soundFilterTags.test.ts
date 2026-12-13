import { afterEach, expect, it } from 'vitest';
import type { DocNode } from '../model/types';
import { sanitizeMusicAnalysis, type MusicAnalysis } from './musicTypes';
import { isReliableSound } from './confidentSoundSummary';
import { displayedSounds, matchesSounds, nodeSoundFilterKeys, nodeSoundTags, nodeSoundTagsWithOrigin, soundFilterKey } from './soundFilterTags';
import { MERGED_DJ_LABELS } from './djTags';
import { soundReviewKey } from './soundReviewIdentity';
import { TAGGER_REVISION } from './tagger';
import { nodeStemRolesWithOrigin } from './stemRole';
import { setHiddenSoundTagsShown } from './hiddenSoundTagsSwitch';
import { soundMatchLabels } from './soundMatchLabels';

const at = '2026-10-31T12:00:00Z';
const clip = (path: string, extra: Partial<MusicAnalysis> = {}) => ({
  path, title: path, fileType: 'audio',
  audio: { version: 2, durationSeconds: 8, analyzedSeconds: 8, instruments: [], notes: [], ...extra },
} as DocNode);
it('honors a hi-hat instrument choice when the local model and filename also suggest it as an effect', () => {
  const node = clip('hi-hat.wav', {
    durationSeconds: 1, analyzedSeconds: 1,
    tagger: { revision: TAGGER_REVISION, windows: 1, scores: { 'cat:hi-hat': .95 } },
  });
  const audio = node.audio!;
  const rows = () => {
    const { scored, hints } = displayedSounds(audio, node);
    return [...scored, ...hints].filter(s => s.label === 'hi-hat');
  };
  expect(rows()).toEqual([expect.objectContaining({ dimension: 'effect', origin: 'model estimate' })]);
  audio.confirmedInstruments = ['hi-hat'];
  expect(rows()).toEqual([{ dimension: 'source', label: 'hi-hat', origin: 'confirmed by you' }]);
  audio.confirmedDjTags = { source: [], production: ['hi-hat'], character: [] };
  expect(rows()).toHaveLength(1);
  expect(rows()[0].origin).toBe('confirmed by you');
  delete audio.confirmedDjTags;
  delete audio.confirmedInstruments;
  audio.soundReviews = [{ dimension: 'source', labelId: 'hi-hat', decision: 'rejected', at, scope: 'track', evidenceRunId: 'run' }];
  expect(rows()).toEqual([]);
  expect(nodeSoundTags(node)).not.toContain('hi-hat');
  delete audio.tagger;
  expect(rows()).toEqual([]);
  delete audio.soundReviews;
  audio.soundTagFixes = [{ dimension: 'source', label: 'hi-hat', action: 'remove', at }];
  expect(rows()).toEqual([]);
});
const profile: MusicAnalysis['soundProfile'] = {
  version: 1, character: [], roles: [], models: [], disagreement: false,
  djTags: [
    { group: 'source', label: 'synthesizer', score: .45, model: 'Trained head' },
    { group: 'source', label: 'organ', score: .95, model: 'Trained head (maybe)' },
    { group: 'production', label: 'kick', score: .8, model: 'Trained head' },
    { group: 'production', label: 'cowbell', score: .9, model: 'Trained head' },
  ],
};
afterEach(() => setHiddenSoundTagsShown(true));

it('honors a saved violin / fiddle removal when reanalysis returns a strong violin score', () => {
  const node = clip('violin.wav', { tagger: { revision: TAGGER_REVISION, windows: 1, scores: { 'cat:violin / fiddle': 1 } } });
  expect(nodeSoundTags(node, true)).toEqual(['violin']);
  expect(matchesSounds(node, ['violin / fiddle'], true)).toBe(true);
  const audio = sanitizeMusicAnalysis({ ...node.audio!, soundTagFixes: [
    { dimension: 'source', label: 'violin / fiddle', action: 'remove', at },
  ] });
  expect(audio?.soundTagFixes).toHaveLength(1);
  expect(displayedSounds(audio!, node)).toEqual({ scored: [], hints: [] });
  expect(matchesSounds({ ...node, audio }, ['violin'])).toBe(false);
});

it('respects a violin rejection when a longer recording uses the native violin / fiddle estimate', () => {
  const node = clip('violin.wav', {
    durationSeconds: 65, analyzedSeconds: 65,
    tagger: { revision: TAGGER_REVISION, windows: 3, scores: { 'cat:violin / fiddle': 1 } },
    soundProfile: { ...profile!, djTags: [{ group: 'source', label: 'violin / fiddle', score: .9, model: 'Trained head' }] },
  });
  expect(nodeSoundTags(node, true)).toEqual(['violin / fiddle']);
  expect(matchesSounds(node, ['violin'], true)).toBe(true);
  for (const decision of ['rejected', 'uncertain'] as const) {
    const audio = sanitizeMusicAnalysis({ ...node.audio!, soundReviews: [
      { dimension: 'source', labelId: 'violin', decision, at, scope: 'track', evidenceRunId: 'r' },
    ] });
    expect(audio?.soundReviews).toHaveLength(1);
    expect(nodeSoundTags({ ...node, audio })).toEqual([]);
  }
});

it('matches a saved cymbal pick to a reliable cymbals result while keeping the clip label intact', () => {
  const node = clip('clip.wav', { tagger: { revision: TAGGER_REVISION, windows: 1, scores: { 'cat:cymbal': 1 } } });
  expect(nodeSoundTags(node, true)).toEqual(['cymbals']);
  expect(nodeSoundFilterKeys(node, true)).toEqual(['cymbal']);
  for (const name of ['cymbal', 'cymbals', 'cymbal hit']) expect(matchesSounds(node, [name], true)).toBe(true);
  expect(matchesSounds(node, ['ride cymbal'])).toBe(false);
});

it('keeps saved picks working after a catalog merge, including moves between categories', () => {
  for (const [key, { group, label }] of Object.entries(MERGED_DJ_LABELS)) {
    const old = key.slice(key.indexOf(':') + 1);
    const node = clip('clip.wav', { confirmedDjTags: { source: [], production: [], character: [], [group]: [label] } });
    expect(soundFilterKey(old), key).toBe(soundFilterKey(label));
    expect(matchesSounds(node, [old], true), key).toBe(true);
    expect(nodeSoundTags(node, true), key).toEqual([label]);
  }
});

it('does not make a filename suggestion reliable through an old pick', () => {
  const node = clip('guitar.wav');
  expect(matchesSounds(node, ['acoustic guitar'])).toBe(true);
  expect(matchesSounds(node, ['acoustic guitar'], true)).toBe(false);
});

it.each([['bass', 'double bass'], ['bass', 'bass guitar'], ['piano', 'electric piano'], ['drums', 'drum kit']])(
  'keeps %s separate from %s in source reviews and filter picks', (family, specific) => {
    const node = clip('clip.wav', { confirmedInstruments: [specific] });
    expect(soundReviewKey('source', specific)).not.toBe(soundReviewKey('source', family));
    expect(matchesSounds(node, [specific], true)).toBe(true);
    expect(matchesSounds(node, [family], true)).toBe(false);
  });

it.each([['bass', 'double bass', 'bass'], ['drums', 'drum kit', 'cat:drums']])(
  'keeps a confirmation of %s when the tagger also decides %s', (family, specific, output) => {
    for (const [confirmed, rejected] of [[family, specific], [specific, family]]) {
      const node = clip('clip.wav', {
        tagger: { revision: TAGGER_REVISION, windows: 1, scores: { [output]: .95 } },
        confirmedInstruments: [confirmed],
        soundReviews: [{ dimension: 'source', labelId: rejected, at, decision: 'rejected', scope: 'track', evidenceRunId: 'r' }],
      });
      expect(nodeSoundTags(node, true)).toEqual([confirmed]);
      expect(nodeSoundTags(node)).not.toContain(rejected);
    }
  });

it('separates reliability from score magnitude, file names and folder names', () => {
  const node = clip('piano/snare.wav', { soundProfile: profile });
  const tags = Object.fromEntries(nodeSoundTagsWithOrigin(node).map(t => [t.label, t.confidence]));
  expect(tags).toMatchObject({ synthesizer: 'possible', organ: 'maybe', kick: 'likely', piano: 'folder', snare: 'filename' });
  expect(nodeSoundTags(node, true)).toEqual(expect.arrayContaining(['kick', 'cowbell']));
  expect(nodeSoundTags(node, true)).not.toEqual(expect.arrayContaining(['piano']));
  for (const label of ['organ', 'synthesizer', 'snare']) expect(nodeSoundTags(node, true)).not.toContain(label);
  for (const flag of ['coverageUnknown', 'uncalibrated', 'maybe']) {
    expect(isReliableSound({ origin: 'model estimate', tier: 'likely', dimension: 'effect', label: 'kick', [flag]: true })).toBe(false);
  }
});

it('rechecks the hidden-tags preference even when the node has not changed', () => {
  const node = clip('clip.wav', { soundProfile: profile });
  expect(nodeSoundTags(node, true)).toContain('cowbell');
  setHiddenSoundTagsShown(false);
  expect(nodeSoundTags(node)).not.toContain('cowbell');
  expect(nodeSoundTags(node, true)).not.toContain('cowbell');
  setHiddenSoundTagsShown(true);
  expect(nodeSoundTags(node)).toContain('cowbell');
});

it('a correction changes both filters and part without modifying the original predictions', () => {
  const node = clip('piano/organ.wav', {
    soundTagFixes: [
      { dimension: 'source', label: 'piano', action: 'remove', at },
      { dimension: 'source', label: 'organ', action: 'replace', to: { dimension: 'source', label: 'voice' }, at },
    ],
  });
  const original = JSON.stringify(node);
  expect(nodeSoundTags(node)).toEqual(['voice']);
  expect(nodeSoundTags(node, true)).toEqual(['voice']);
  expect(nodeStemRolesWithOrigin(node)).toEqual({ roles: ['vocals'], fromName: false });
  expect(JSON.stringify(node)).toBe(original);
  expect(soundMatchLabels(node)).toEqual(soundMatchLabels({ ...node, audio: { ...node.audio!, soundTagFixes: undefined } }));
});

it('a saved list supersedes earlier display fixes even when the selected list is empty', () => {
  const node = clip('piano/kick.wav', { soundTagFixes: [
    { dimension: 'source', label: 'piano', action: 'keep', at },
    { dimension: 'effect', label: 'kick', action: 'keep', at },
  ] });
  expect(nodeSoundTags(node, true)).toEqual(['piano', 'kick']);
  expect(nodeSoundTags({ ...node, audio: { ...node.audio!, confirmedInstruments: [] } }, true)).toEqual(['kick']);
  expect(nodeSoundTags({ ...node, audio: { ...node.audio!, confirmedDjTags: { source: [], production: [], character: [] } } })).toEqual([]);
});

it('a confirmed source review supersedes other source fixes while leaving effects alone', () => {
  const node = clip('piano.wav', {
    soundTagFixes: [
      { dimension: 'source', label: 'piano', action: 'keep', at },
      { dimension: 'effect', label: 'kick', action: 'keep', at },
    ],
    soundReviews: [{ dimension: 'source', labelId: 'organ', decision: 'confirmed', at, scope: 'track', evidenceRunId: '1' }],
  });
  expect(nodeSoundTags(node, true)).toEqual(['organ', 'kick']);
  expect(nodeSoundTags(node)).toEqual(['organ', 'kick']);
});

it('presents an old kept alias under the surviving name and honors a later cross-dimension review', () => {
  const node = clip('turntable.wav', { soundTagFixes: [{ dimension: 'source', label: 'turntable', action: 'keep', at }] });
  expect(nodeSoundTags(node, true)).toEqual(['vinyl scratch']);
  for (const decision of ['uncertain', 'rejected'] as const) {
    const reviewed = { ...node.audio!, soundReviews: [
      { dimension: 'effect' as const, labelId: 'vinyl scratch', decision, at, scope: 'track' as const, evidenceRunId: 'v' },
    ] };
    expect(nodeSoundTags({ ...node, audio: reviewed })).toEqual([]);
  }
});

it('removed sounds stay removed under a merged name and explicit reviews outrank display fixes', () => {
  const node = clip('vinyl_scratch.wav', {
    soundTagFixes: [
      { dimension: 'source', label: 'turntable', action: 'remove', at },
      { dimension: 'source', label: 'piano', action: 'keep', at },
      { dimension: 'source', label: 'organ', action: 'remove', at },
    ],
    soundReviews: [
      { dimension: 'source', labelId: 'piano', decision: 'rejected', at, scope: 'track', evidenceRunId: '1' },
      { dimension: 'source', labelId: 'organ', decision: 'confirmed', at, scope: 'track', evidenceRunId: '1' },
    ],
  });
  expect(displayedSounds(node.audio!, node).hints).toEqual([]);
  expect(nodeSoundTags(node)).toEqual(['organ']);
  expect(nodeSoundTags(node, true)).toEqual(['organ']);
});
