import { describe, expect, it } from 'vitest';
import type { DocNode } from '../model/types';
import type { MusicAnalysis } from './musicTypes';
import { clipFacts, clipTags } from '../design/music/library';
import { nodeStemRoles } from './stemRole';
import { confidentSoundSummary } from './confidentSoundSummary';
import { resolveTempoKey } from './resolvedTempoKey';

// Live bug hunt 2026-12-01, Part 2 (reports/swarm-bughunt-2026-12-01): byte-identical audio uploaded under a neutral
// and a misleading name. A file name is a hint: it must not change the Part, must not invent a BPM, and every tag it
// adds must be marked as coming from the name so it looks different from what the audio models heard.
const clip = (path: string, audio: Partial<MusicAnalysis>): DocNode => ({
  id: path, title: path.replace(/\.[a-z0-9]+$/, ''), path, kind: 'document', fileType: 'audio', topics: [], entities: [], keywords: [],
  wordCount: 0, degree: 0, cluster: 0, status: 'ok',
  audio: { version: 2, durationSeconds: 2, analyzedSeconds: 2, instruments: [], notes: [], ...audio } as MusicAnalysis,
});
/** What the trained tagger heard, as the app stores it. */
const heard = (labels: [group: 'source' | 'production', label: string][]): Partial<MusicAnalysis> => ({
  soundProfile: { version: 1, character: [], roles: [], models: [], disagreement: false,
    djTags: labels.map(([group, label]) => ({ group, label, score: 0.95, model: 'Trained head' as const })) },
} as Partial<MusicAnalysis>);

const CASES: { finding: string; neutral: string; misleading: string; audio: Partial<MusicAnalysis> }[] = [
  { finding: '16: Für Elise renamed trap/808/140bpm', neutral: 'c19.ogg', misleading: 'bias_piano_as_heavy_808_trap_kick_vocal_scream_140bpm.ogg',
    audio: { durationSeconds: 160.45, analyzedSeconds: 160.45, ...heard([['source', 'piano']]) } },
  { finding: '17: laser renamed guitar/piano ballad', neutral: 'c16.mp3', misleading: 'bias_laser_as_acoustic_guitar_piano_vocal_ballad.mp3',
    audio: { durationSeconds: 4.08, analyzedSeconds: 4.08, ...heard([['source', 'synthesizer']]), tempo: { bpm: 149, confidence: 0.8 } } },
  { finding: '18: snare renamed 808/laser/sfx', neutral: 'c02.wav', misleading: 'deep_808_sub_bass_laser_sfx_vocal.wav',
    audio: { durationSeconds: 0.29, analyzedSeconds: 0.29, ...heard([['production', 'snare'], ['source', 'drums']]) } },
  { finding: '19a: drum loop renamed opera/synth pad', neutral: 'c09.ogg', misleading: 'bias_drums_as_female_opera_choir_synth_pad_ambient.ogg',
    audio: { durationSeconds: 8.78, analyzedSeconds: 8.78, ...heard([['source', 'drums']]), tempo: { bpm: 111.5, confidence: 0.8 } } },
  { finding: '19b: speech renamed kick/808/hihat/synth loop', neutral: 'c05.ogg', misleading: 'bias_speech_as_kick_drum_808_hihat_synth_loop.ogg',
    audio: { durationSeconds: 1.74, analyzedSeconds: 1.74, ...heard([['source', 'voice']]) } },
];

describe('file names never override the audio (bug hunt A/B clones)', () => {
  for (const { finding, neutral, misleading, audio } of CASES) {
    it(finding, () => {
      const a = clip(neutral, audio), b = clip(misleading, audio);
      expect(confidentSoundSummary(a.audio!).length, 'fixture must have audio-detected sounds').toBeGreaterThan(0);
      // Same Part from the same audio.
      expect(nodeStemRoles(b)).toEqual(nodeStemRoles(a));
      expect(nodeStemRoles(a).length).toBeGreaterThan(0);
      // Same tempo: the name neither invents one nor overrides the audio's.
      expect(clipFacts(b).bpm).toBe(clipFacts(a).bpm);
      // Every tag the name adds is marked as coming from the name; tags the audio found are unchanged.
      // (Loop / One-shot is checked by the clip-shape rules, which also read loop words in names.)
      const plain = (n: DocNode) => clipTags(n).filter(t => !t.fromName && t.group !== 'Shape').map(t => `${t.group}:${t.label}`);
      expect(plain(b)).toEqual(plain(a));
    });
  }

  it('renamed Für Elise gets no 140 BPM, no Drums, and its name tags are marked', () => {
    const b = clip(CASES[0].misleading, CASES[0].audio);
    expect(clipFacts(b).bpm).toBeNull();
    expect(nodeStemRoles(b)).not.toContain('drums');
    expect(clipTags(b).some(t => t.group === 'Part' && t.label === 'Drums')).toBe(false);
  });

  it('spoken "hello" renamed as a drum loop stays Vocals', () => {
    expect(nodeStemRoles(clip(CASES[4].misleading, CASES[4].audio))).toEqual(['vocals']);
  });

  it('a name BPM still counts on a sample-pack loop cut to whole bars', () => {
    const loop = clip('Loops/Drum_Loop_140bpm.wav', { durationSeconds: 8 * 240 / 140, analyzedSeconds: 8 * 240 / 140, ...heard([['source', 'drums']]) });
    expect(clipFacts(loop)).toMatchObject({ bpm: 140, bpmFromName: true });
    expect(clipTags(loop).find(t => t.group === 'Tempo')).toEqual({ group: 'Tempo', label: '140 BPM', fromName: true });
  });

  it('a long untempo\'d file that happens to land on a bar boundary gets no name BPM', () => {
    // 96 bars at 140 BPM, exactly: far longer than any loop, so its length is not evidence for the name's tempo.
    const song = clip('Full_Song_140bpm.wav', { durationSeconds: 96 * 240 / 140, analyzedSeconds: 90, ...heard([['source', 'piano']]) });
    expect(clipFacts(song).bpm).toBeNull();
  });

  it('a name gives a Part only when the audio found none, and marks it', () => {
    const named = clip('kick-one-shot.wav', { durationSeconds: 0.4, analyzedSeconds: 0.4 });
    expect(clipTags(named).filter(t => t.group === 'Part')).toEqual([{ group: 'Part', label: 'Drums', fromName: true }]);
  });
});

// Chris, 2026-12-02: a key in the name (like "Dm") only wins when the audio's key detection agrees, as with BPM.
describe('a key in the file name needs the audio to agree', () => {
  const key = (n: DocNode) => resolveTempoKey(n);
  it('drops a named key the audio disagrees with and shows the audio key', () => {
    const r = key(clip('pad_loop_Dm.wav', { durationSeconds: 8, key: { tonic: 7, mode: 'major', strength: 0.8 } }));
    expect(r.hints.key).toBeUndefined();
    expect(r.keyLabel).toBe('G major');
    expect(r.key).toMatchObject({ tonic: 7, mode: 'major' });
  });
  it('keeps the named key when the audio finds the same key', () => {
    const r = key(clip('pad_loop_Dm.wav', { durationSeconds: 8, key: { tonic: 2, mode: 'minor', strength: 0.8 } }));
    expect(r.hints.key?.displayName).toBe('D minor');
    expect(r.keyLabel).toBe('D minor');
  });
  it('keeps the named key when the audio finds its relative major (same notes)', () => {
    const r = key(clip('pad_loop_Dm.wav', { durationSeconds: 8, key: { tonic: 5, mode: 'major', strength: 0.7 } }));
    expect(r.keyLabel).toBe('D minor');
  });
  it('drops a named key when the audio found no key at all', () => {
    const r = key(clip('kick_Dm.wav', { durationSeconds: 0.4 }));
    expect(r.hints.key).toBeUndefined();
    expect(r.key).toBeUndefined();
    expect(clipFacts(clip('kick_Dm.wav', { durationSeconds: 0.4 })).key).toBeFalsy();
  });
  it('keeps a named key on a single-note clip whose detected pitch is the root', () => {
    expect(key(clip('bass_D_minor.wav', { durationSeconds: 1, detectedPitch: { pitchClass: 2, confidence: 0.9 } })).keyLabel).toBe('D minor');
    expect(key(clip('bass_D_minor.wav', { durationSeconds: 1, detectedPitch: { pitchClass: 9, confidence: 0.9 } })).hints.key).toBeUndefined();
  });
  it('keeps the named key before the audio has a key to compare', () => {
    expect(key({ ...clip('pad_Dm.wav', {}), audio: undefined }).hints.key?.displayName).toBe('D minor');
    expect(key(clip('pad_Dm.wav', { stage: 'preview' })).hints.key?.displayName).toBe('D minor');
  });
});
