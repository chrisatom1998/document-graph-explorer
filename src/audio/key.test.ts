import { describe, expect, it } from 'vitest';
import { chromaFeatures, excerptChroma, hasTonalContent, learnedKey, recordingKey, type KeyEngine } from './key';

describe('key analysis for short samples', () => {
  function analyzer(firstActive: number) {
    let frames = 0;
    const vector = { delete() {} };
    const engine = {
      arrayToVector: () => vector,
      Windowing: () => ({ frame: vector }),
      Spectrum: () => ({ spectrum: vector }),
      SpectralPeaks: () => ({ frequencies: vector, magnitudes: vector }),
      SpectralWhitening: () => ({ magnitudes: vector }),
      HPCP: (...args: unknown[]) => ({ hpcp: { ...vector, diversity: args.length === 2 } }),
      vectorToArray: ({ diversity }: { diversity: boolean }) => {
        if (diversity) return new Float32Array(12).fill(1);
        const index = ++frames;
        const values = new Float32Array(36);
        if (index >= firstActive) values[index % 36] = 1;
        return values;
      },
    } as unknown as KeyEngine;
    return { engine, count: () => frames };
  }
  const clip = new Float32Array(3 * 44100);
  it('checks up to the first tonal frame and keeps the same full profile for fallback', () => {
    const probe = analyzer(3), full = analyzer(3);
    expect(hasTonalContent(probe.engine, clip)).toBe(true);
    expect(probe.count()).toBe(3);
    const profile = excerptChroma(full.engine, clip);
    expect(full.count()).toBeGreaterThan(3);
    expect(chromaFeatures(analyzer(3).engine, clip)?.full).toEqual(profile);
  });
  it('still rejects an empty profile, a short click and a strong repeated pitch', () => {
    const empty = analyzer(Infinity);
    expect(hasTonalContent(empty.engine, clip)).toBe(false);
    expect(excerptChroma(analyzer(Infinity).engine, clip)).toBeUndefined();
    const pitched = analyzer(1);
    expect(hasTonalContent(pitched.engine, clip.subarray(0, 44100))).toBe(false);
    expect(hasTonalContent(pitched.engine, clip, { pitchClass: 2, confidence: .91 })).toBe(false);
    expect(pitched.count()).toBe(0);
  });
});

/** 36-bin chroma (bin 0 = A, three bins per semitone) with energy on the given C-indexed pitch classes. */
function chroma(pitchClasses: number[], weights = pitchClasses.map(() => 1)): number[] {
  const bins = new Array<number>(36).fill(0.02);
  pitchClasses.forEach((pc, i) => { bins[(3 * (pc - 9) + 36) % 36] = weights[i]; });
  return bins;
}

describe('learnedKey', () => {
  it('reads natural minor and major scales with a stressed tonic triad', () => {
    // A natural minor: A B C D E F G, triad A C E stressed.
    expect(learnedKey(chroma([9, 11, 0, 2, 4, 5, 7], [1, .4, .8, .4, .8, .4, .4]))).toMatchObject({ tonic: 9, mode: 'minor' });
    // C major: C D E F G A B, triad C E G stressed.
    expect(learnedKey(chroma([0, 2, 4, 5, 7, 9, 11], [1, .4, .8, .4, .8, .4, .4]))).toMatchObject({ tonic: 0, mode: 'major' });
  });

  it('is transposition-invariant', () => {
    const minor = [0, 2, 3, 5, 7, 8, 10], weights = [1, .4, .8, .4, .8, .4, .4];
    for (let t = 0; t < 12; t++) expect(learnedKey(chroma(minor.map(pc => (pc + t) % 12), weights))).toMatchObject({ tonic: t, mode: 'minor' });
  });

  it('shows a key only with strength of at least 0.6 and none for flat or malformed chroma', () => {
    const key = learnedKey(chroma([9, 0, 4]));
    expect(key?.strength).toBeGreaterThanOrEqual(0.6);
    expect(key?.strength).toBeLessThanOrEqual(1);
    expect(learnedKey(new Array(36).fill(0.5))).toBeUndefined();
    expect(learnedKey(new Array(12).fill(1))).toBeUndefined();
  });
});

describe('recordingKey', () => {
  it('reads the mean chroma of the tonal excerpts, if at least half of the excerpts are tonal', () => {
    const minor = chroma([9, 11, 0, 2, 4, 5, 7], [1, .4, .8, .4, .8, .4, .4]);
    const weak = chroma([9, 0, 4, 7]);
    expect(recordingKey([minor, weak], 3)).toMatchObject({ tonic: 9, mode: 'minor' });
    expect(recordingKey([minor], 3)).toBeUndefined();
    expect(recordingKey([minor], 1)).toEqual(learnedKey(minor));
    expect(recordingKey([], 0)).toBeUndefined();
  });
});
