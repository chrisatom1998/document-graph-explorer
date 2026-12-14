import type { MusicDecoder } from './decodeMusic';
import { INSTRUMENT_WINDOW_SECONDS } from './instrumentEvidence';

export const SHORT_CLIP_SECONDS = 30;
const MODEL_RATES = [16000, 44100, 48000];
const SINGLE_WINDOW_RATES = [...MODEL_RATES, 32000];

/** A single-window clip uses the entire 32 kHz stream for both tagging and timbre.
 * Longer clips still need separately sought 32 kHz excerpts. */
export function shortClipRates(duration: number): readonly number[] {
  if (!(duration > 0 && duration <= SHORT_CLIP_SECONDS)) return [];
  return duration <= INSTRUMENT_WINDOW_SECONDS ? SINGLE_WINDOW_RATES : MODEL_RATES;
}

export interface DecodedMusicSnapshot { durationSeconds: number; rates: ReadonlyMap<number, Float32Array> }
/** The same 27 MB budget holds two 30 s clips or several short samples while previews run ahead. */
export class DecodedMusicCache<Key = string> {
  private entries = new Map<Key, { snapshot: DecodedMusicSnapshot; bytes: number }>();
  private bytes = 0;

  remember(key: Key, snapshot: DecodedMusicSnapshot | undefined) {
    if (!snapshot) return;
    const rates = shortClipRates(snapshot.durationSeconds);
    if (!rates.length || snapshot.rates.size !== rates.length) return;
    let bytes = 0;
    for (const rate of rates) {
      const samples = snapshot.rates.get(rate);
      if (!samples || samples.length > SHORT_CLIP_SECONDS * rate) return;
      bytes += samples.buffer.byteLength;
    }
    this.forget(key);
    this.entries.set(key, { snapshot, bytes });
    this.bytes += bytes;
    while (this.bytes > 27_000_000 || this.entries.size > 32) this.forget(this.entries.keys().next().value!);
  }

  take(key: Key) {
    const entry = this.entries.get(key);
    this.forget(key);
    return entry?.snapshot;
  }

  forget(key: Key) {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.bytes -= entry.bytes;
    this.entries.delete(key);
  }
}
/** Cached reads still return owned buffers. Uncached rates retain the original decoder path. */
export function musicDecoderFromSnapshot(
  snapshot: DecodedMusicSnapshot,
  openFallback: () => Promise<MusicDecoder>,
  signal?: AbortSignal,
): MusicDecoder {
  let fallback: Promise<MusicDecoder> | undefined;
  let closed = false;
  const check = () => {
    signal?.throwIfAborted();
    if (closed) throw Error('The audio decoder was closed.');
  };
  const close = () => {
    if (closed) return;
    closed = true;
    signal?.removeEventListener('abort', close);
    void fallback?.then(d => d.close()).catch(() => {});
  };
  signal?.addEventListener('abort', close, { once: true });
  return {
    durationSeconds: snapshot.durationSeconds,
    close,
    async read(start, seconds, rate) {
      check();
      const samples = snapshot.rates.get(rate);
      if (samples) {
        const from = Math.max(0, Math.round(start * rate));
        return samples.slice(from, Math.max(from, Math.round((start + seconds) * rate)));
      }
      const decoder = await (fallback ??= openFallback());
      check();
      return decoder.read(start, seconds, rate);
    },
  };
}
