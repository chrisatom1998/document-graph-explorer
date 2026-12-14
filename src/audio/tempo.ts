import type Essentia from 'essentia.js/dist/essentia.js-core.es.js';
import type { MusicAnalysis } from './musicTypes';
import { beatTempogram, correctTempo } from './tempoCorrection';

type Tempo = NonNullable<MusicAnalysis['tempo']>;
export type TempoEngine = Pick<Essentia, 'arrayToVector' | 'vectorToArray' | 'OnsetRate' | 'OnsetDetectionGlobal' | 'LoopBpmEstimator' | 'RhythmExtractor2013'>;
const RATE = 44100;
const validBpm = (bpm: number) => Number.isFinite(bpm) && bpm >= 40 && bpm <= 250;

function shortEstimate(bpm: number, confidence: number): Tempo {
  return {
    bpm, confidence,
    // A short recording does not establish the intended metrical level.
    // These are alternatives, never extra evidence for graph links.
    alternatives: [bpm / 2, bpm * 2].filter(validBpm).map(v => Math.round(v * 10) / 10),
  };
}

/** A recording needs this many attacks before any tempo is read from it (a one-shot or a held tone has none). */
export const MIN_ATTACKS = 3;
export function countAttacks(engine: TempoEngine, vector: ReturnType<TempoEngine['arrayToVector']>): number {
  const attacks = engine.OnsetRate(vector);
  try { return attacks.onsets.size(); }
  finally { attacks.onsets.delete(); }
}

/** Input is real 44.1 kHz audio: never repeat a clip or infer BPM from its name. */
export function estimateTempo(engine: TempoEngine, samples: Float32Array, onAttacks?: (count: number) => void): Tempo | undefined {
  if (samples.length < 2 * RATE) return;
  const energy = samples.reduce((sum, value) => sum + value * value, 0) / samples.length;
  if (!Number.isFinite(energy) || energy <= 1e-8) return;
  const vector = engine.arrayToVector(samples);
  const short = samples.length < 8 * RATE;
  try {
    if (short) {
      // Beat trackers can report a convincing BPM for a steady tone or noise.
      // Require at least three actual attacks before trying the loop estimator.
      const attacks = countAttacks(engine, vector);
      onAttacks?.(attacks);
      if (attacks < MIN_ATTACKS) return;
      try {
        // Uses Percival's periodicity estimate and requires a 0.95 loop fit.
        const loop = engine.LoopBpmEstimator(vector, 0.95);
        if (validBpm(loop.bpm)) return shortEstimate(loop.bpm, 0.75);
      } catch { /* Non-loop fragments can still be supported by beat tracking. */ }
    }
    const rhythm = engine.RhythmExtractor2013(vector);
    try {
      if (rhythm.confidence >= 1.5 && rhythm.ticks.size() >= (short ? 4 : 6) && validBpm(rhythm.bpm)) {
        const confidence = Math.min(short ? 0.75 : 1, rhythm.confidence / 3);
        if (short) return shortEstimate(rhythm.bpm, confidence);
        let bpm = rhythm.bpm;
        try { bpm = correctTempo(beatTempogram(engine, vector), bpm); }
        catch { /* Keep the beat tracker's tempo if the periodicity check fails. */ }
        return { bpm, confidence };
      }
    } finally {
      rhythm.ticks.delete(); rhythm.estimates.delete(); rhythm.bpmIntervals.delete();
    }
  } catch { /* Leave tempo uncertain while allowing key/instrument analysis. */ }
  finally { vector.delete(); }
  return undefined;
}
