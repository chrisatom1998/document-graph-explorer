import { describe, expect, it } from 'vitest';
import type { DocNode } from '../../model/types';
import { describe as describeSound, soundMatcher } from './sound';

function pad(tonic: number, mode: 'major' | 'minor' = 'minor') {
  const node: DocNode = {
    id: 'pad', kind: 'document', title: 'Warm pad', fileType: 'audio', path: 'samples/collection/warm-pad.wav',
    topics: [], entities: [], keywords: [], wordCount: 0, cluster: 0, degree: 0, status: 'ok',
    audio: {
      version: 2, durationSeconds: 8, analyzedSeconds: 8, instruments: [], notes: [],
      key: { tonic, mode, strength: 0.9 }, tempo: { bpm: 120, confidence: 0.9 },
    },
  };
  return describeSound(node);
}

describe('Library and Discover search', () => {
  it('does not take the tonic from a folder name or ignore the requested mode', () => {
    const matches = soundMatcher('C minor');
    expect(matches(pad(7))).toBe(false);
    expect(matches(pad(0, 'major'))).toBe(false);
    expect(matches(pad(0))).toBe(true);
  });

  it('accepts keyboard and musical accidentals as well as equivalent key spellings', () => {
    for (const term of ['F# minor', 'F♯ minor', 'F#m', 'Gb minor', 'G♭ minor', 'F#']) {
      expect(soundMatcher(term)(pad(6))).toBe(true);
      expect(soundMatcher(term)(pad(5))).toBe(false);
    }
    for (const term of ['Bb major', 'B♭ major', 'A# maj', 'Bb']) {
      expect(soundMatcher(term)(pad(10, 'major'))).toBe(true);
    }
  });

  it('combines key, tempo and ordinary search terms', () => {
    expect(soundMatcher('warm pads in F# minor around 120bpm')(pad(6))).toBe(true);
    expect(soundMatcher('warm pads in F# minor around 128bpm')(pad(6))).toBe(false);
    expect(soundMatcher('bass in F# minor')(pad(6))).toBe(false);
  });
});
