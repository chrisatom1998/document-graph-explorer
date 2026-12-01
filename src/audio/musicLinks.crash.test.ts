import { describe, expect, it } from 'vitest';
import type { DocNode } from '../model/types';
import type { MusicAnalysis } from './musicTypes';
import { buildMusicEdges, musicPairEdges } from './musicLinks';

// Regression for the live bug hunt (2026-12-01, Finding 20): "Cannot read properties of undefined (reading
// 'source')" in the music pass left the whole graph at N nodes / 0 links. Names like "..._sfx_vocal.wav" give
// filename labels from the name-sound lexicon (sound effect, voice) while the instrument name hints find nothing.
const node = (id: string, path: string, features: Partial<MusicAnalysis> = {}): DocNode => ({
  id, title: path, path, kind: 'document', fileType: 'audio', wordCount: 0, topics: [], entities: [], keywords: [],
  degree: 0, cluster: 0, status: 'ok',
  audio: { version: 2, durationSeconds: 2, analyzedSeconds: 2, instruments: [], notes: [], ...features },
});
const NAME = 'deep_808_sub_bass_laser_sfx_vocal.wav';

describe('music links with lexicon-only filename labels', () => {
  it('links two clips that share a lexicon-only name label instead of throwing', () => {
    const edges = musicPairEdges(node('a', NAME), node('b', NAME));
    const instrument = edges.find(e => e.kind === 'instrument');
    expect(instrument).toBeDefined();
    expect(instrument!.evidence[0]).toContain('Sources: file name and file name');
  });

  it('still builds every other link in the corpus, including exact duplicates', () => {
    const embedding = Array.from({ length: 512 }, (_, i) => Math.sin(i + 1));
    const other = Array.from({ length: 512 }, (_, i) => Math.cos(3 * i));
    const nodes = [
      node('a', NAME), node('b', `copy_${NAME}`),
      node('c', 'c02.wav', { embedding }), node('d', 'c02_copy.wav', { embedding }),
      node('e', 'c05.ogg', { embedding: other }),
    ];
    let edges: ReturnType<typeof buildMusicEdges> = [];
    expect(() => { edges = buildMusicEdges(nodes); }).not.toThrow();
    expect(edges.length).toBeGreaterThan(0);
    expect(edges.some(e => [e.source, e.target].sort().join() === 'c,d')).toBe(true);
  });
});
