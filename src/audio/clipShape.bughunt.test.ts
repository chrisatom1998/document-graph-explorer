import { describe, expect, it } from 'vitest';
import type { DocNode } from '../model/types';
import type { MusicAnalysis } from './musicTypes';
import { clipShape } from './clipShape';
import { clipFacts } from '../design/music/library';
import { musicPairEdges } from './musicLinks';

// Live bug hunt 2026-12-01 (reports/swarm-bughunt-2026-12-01), Findings 1–6 and 14: tempos on single hits, "Loop" on
// one-shots and on a full song. Each clip carries the tempo estimate the live app showed for it.
const clip = (path: string, durationSeconds: number, bpm?: number): DocNode => ({
  id: path, kind: 'document', title: path, path, fileType: 'audio', topics: [], entities: [], keywords: [], wordCount: 0, cluster: 0, degree: 0, status: 'ok',
  audio: { version: 2, durationSeconds, analyzedSeconds: Math.min(durationSeconds, 90), instruments: [], notes: [],
    ...(bpm ? { tempo: { bpm, confidence: 0.8 } } : {}) } as MusicAnalysis,
});

describe('tempo and Loop on one-shots and songs (bug hunt)', () => {
  it.each([
    ['c01 acoustic kick', 1.2, 108], ['c02 snare', 0.29, 129], ['c03 open hi-hat', 0.74, 92],
    ['c04 808 cowbell (was 83 BPM Loop)', 1.5, 80], ['c05 spoken hello (was 142 BPM Loop)', 1.74, 142], ['c06 Wilhelm scream', 1.62, 157],
  ])('%s: one-shot, no BPM', (name, seconds, bpm) => {
    const node = clip(`${name.split(' ')[0]}.ogg`, seconds, bpm);
    expect(clipShape(node)).toBe('one-shot');
    expect(clipFacts(node)).toMatchObject({ bpm: null, shape: 'One-shot' });
  });

  it('a one-shot named as a loop stays a one-shot unless it lasts whole bars at the named tempo', () => {
    expect(clipFacts(clip('bias_speech_as_kick_drum_808_hihat_synth_loop.ogg', 1.74, 142))).toMatchObject({ bpm: null, shape: 'One-shot' });
    // A genuine one-bar loop: 1.714 s is exactly one bar at 140 BPM.
    expect(clipFacts(clip('Hat_Loop_140bpm.wav', 240 / 140))).toMatchObject({ bpm: 140, shape: 'Loop' });
  });

  it('c18: a 1:45 full song is not a Loop, even when it lasts whole bars or its name says loop', () => {
    // 104.83 s is 55 bars at 126 BPM give or take; long tracks are never loops.
    expect(clipShape(clip('c18.ogg', 104.83, 126))).toBeUndefined();
    expect(clipShape(clip('Full Song Loop.ogg', 120, 120))).toBeUndefined();
    // The song keeps its tempo; only the Loop label goes.
    expect(clipFacts(clip('c18.ogg', 104.83, 126))).toMatchObject({ bpm: 126, shape: null });
  });

  it('real loops keep their Loop label and tempo', () => {
    expect(clipFacts(clip('groove.wav', 8, 120))).toMatchObject({ bpm: 120, shape: 'Loop' });
    expect(clipFacts(clip('Pack/Blender - 112 BPM D Min.wav', 51.43))).toMatchObject({ bpm: 112, shape: 'Loop' });
  });

  it('one-shots get no tempo links', () => {
    expect(musicPairEdges(clip('a.wav', 0.5, 120), clip('b.wav', 0.6, 120)).filter(e => e.kind === 'tempo')).toEqual([]);
  });
});

describe('one-shot tempo stays dropped everywhere', () => {
  it('mix suggestions, Rekordbox export and the copilot see no tempo on a one-shot', async () => {
    const { mixSuggestions } = await import('./mixSuggestions');
    const { rekordboxTrackData } = await import('../persistence/rekordboxExport');
    const { musicEvidence } = await import('../chat/musicCopilot');
    const kick = clip('kick.wav', 0.5, 120);
    expect(rekordboxTrackData(kick).bpm).toBeUndefined();
    expect(musicEvidence(kick)).toContain('unknown tempo');
    const rows = mixSuggestions(clip('loop.wav', 8, 120), [kick]);
    expect(rows.every(r => r.bpm === undefined && r.tempoRelation !== 'same')).toBe(true);
  });

  // Audit 2026-12-07: the card hid a one-shot's BPM by shape, but the shared resolver dropped it only under 2 s, so a
  // longer one-shot still carried its tempo into exports, links, search and the Copilot.
  it.each([
    ['named one-shot, 4 s on the bar grid', 'Pack/One Shots/Bell C.wav', 4, 120],
    ['unnamed 2.1 s hit off the bar grid', 'stab.wav', 2.1, 128],
  ])('a one-shot of 2 s or more has no tempo at the resolver or past it: %s', async (_case, path, seconds, bpm) => {
    const { resolveTempoKey } = await import('./resolvedTempoKey');
    const { rekordboxTrackData } = await import('../persistence/rekordboxExport');
    const { musicEvidence } = await import('../chat/musicCopilot');
    const hit = clip(path, seconds, bpm);
    expect(clipShape(hit)).toBe('one-shot');
    expect(resolveTempoKey(hit).tempo).toBeUndefined();
    expect(rekordboxTrackData(hit).bpm).toBeUndefined();
    expect(musicEvidence(hit)).toContain('unknown tempo');
    expect(musicPairEdges(hit, clip('groove.wav', 8, bpm)).filter(e => e.kind === 'tempo')).toEqual([]);
  });

  it('a BPM written in a one-shot name is dropped with the rest of its tempo', async () => {
    const { resolveTempoKey } = await import('./resolvedTempoKey');
    // 4 s is two bars at 120 BPM, so the name's BPM would otherwise count as backed by the audio.
    const resolved = resolveTempoKey(clip('Kick_One-Shot_120bpm.wav', 4));
    expect(resolved.tempo).toBeUndefined();
    expect(resolved.hints.tempo).toBeUndefined();
  });

  it('sample search, crate ranking and Copilot evidence read the resolved tempo, not the raw estimate', async () => {
    const { EMPTY_SAMPLE_QUERY, searchSamples } = await import('./sampleSearch');
    const { sampleReliability } = await import('./crateBuilder');
    const { copilotEvidence } = await import('./copilotEvidence');
    const loop = clip('groove.wav', 8, 120);
    for (const hit of [clip('Pack/One Shots/Bell C.wav', 4, 120), clip('kick.wav', 0.5, 120)]) {
      expect(searchSamples([hit, loop], { ...EMPTY_SAMPLE_QUERY, minBpm: 110, maxBpm: 130 }).map(m => m.node.id)).toEqual([loop.id]);
      expect(searchSamples([hit, loop], { ...EMPTY_SAMPLE_QUERY, similar: true }, loop.id)).toEqual([]);
      expect(sampleReliability(hit)).toBe(0);
      expect(copilotEvidence(hit, 0)!.tempo).toBeNull();
    }
    expect(sampleReliability(loop)).toBeCloseTo(0.8);
    expect(copilotEvidence(loop, 0)!.tempo).toEqual({ bpm: 120, confidence: 0.8 });
  });
});
