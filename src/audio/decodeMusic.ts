import type { FFmpeg as DecoderWorker } from '@ffmpeg/ffmpeg';
import { shortClipRates, SHORT_CLIP_SECONDS, type DecodedMusicSnapshot } from './musicDecodedCache';
import { INSTRUMENT_WINDOW_SECONDS, instrumentWindowStarts } from './instrumentEvidence';
import { parkMusicDecoder, takeMusicDecoder } from './musicDecoderPool';
/** This FFmpeg WASM build runs out of memory after roughly 150 section decodes in one instance (a 5-minute
 * song crashed with "memory access out of bounds" about 4 minutes in, 2026-10-05). A fresh instance every
 * 50 decodes stays well clear; the decoded samples are unchanged. */
const RECYCLE_AFTER_DECODES = 50;
// Avoid retaining an enlarged WASM heap for unusually large or video-backed sources.
const MAX_POOLED_SOURCE_BYTES = 32 * 1024 * 1024;
const IS_LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
export interface MusicExcerpts { samples: Float32Array[]; durationSeconds: number; }
export interface MusicDecoder {
  durationSeconds: number;
  read: (start: number, seconds: number, sampleRate: number) => Promise<Float32Array>;
  close: () => void;
  snapshot?: () => Promise<DecodedMusicSnapshot | undefined>;
}

/** The optional batch identity allows clean short-clip workers to serve the next file in this import. */
export async function openMusicDecoder(blob: Blob, name: string, signal?: AbortSignal, batch?: object): Promise<MusicDecoder> {
  const { FFmpeg } = await import('@ffmpeg/ffmpeg');
  signal?.throwIfAborted();
  let reusableBatch = blob.size <= MAX_POOLED_SOURCE_BYTES ? batch : undefined;
  const reused = reusableBatch && takeMusicDecoder(reusableBatch);
  const ff = reused?.ff ?? new FFmpeg();
  let owned: DecoderWorker | undefined = ff;
  let replacement: DecoderWorker | undefined;
  let decodes = reused?.decodes ?? 0;
  const decoded = new Map<number, Float32Array>();
  let shortDecode: Promise<void> | undefined;
  let closed = false;
  const terminate = () => {
    owned?.terminate(); owned = undefined;
    replacement?.terminate(); replacement = undefined;
  };
  const close = () => {
    if (closed) return;
    closed = true; decoded.clear();
    signal?.removeEventListener('abort', close); terminate();
  };
  signal?.addEventListener('abort', close, { once: true });
  const timer = setTimeout(close, 120_000);
  const base = `${import.meta.env.BASE_URL}audio-runtime/`;
  const input = `input.${name.split('.').pop()?.replace(/[^a-z0-9]/gi, '') || 'audio'}`;
  try {
    const load = (instance: DecoderWorker) => instance.load({ coreURL: `${base}ffmpeg-core.js`, wasmURL: `${base}ffmpeg-core.wasm`, classWorkerURL: `${base}worker.js` });
    // Read from the OS-backed Blob on demand rather than pinning a full duplicate copy in JS heap
    // alongside FFmpeg MEMFS (critical for 250-500 MB lossless files).
    const readBlobBytes = async () => {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      signal?.throwIfAborted();
      if (closed) throw new Error('The audio decoder was closed.');
      return bytes;
    };
    const initialBytes = await readBlobBytes();
    if (!reused) await load(ff);
    await ff.writeFile(input, initialBytes);
    const fresh = async () => {
      const bytes = await readBlobBytes();
      const next = new FFmpeg();
      replacement = next;
      try {
        await load(next); await next.writeFile(input, bytes);
        signal?.throwIfAborted();
        if (closed || !replacement) throw new Error('The audio decoder was closed.');
      } catch (error) { replacement?.terminate(); throw error; }
      finally { replacement = undefined; }
      owned?.terminate(); owned = next; decodes = 0;
      return next;
    };
    const probeStatus = await ff.ffprobe(['-v', 'error', '-show_entries', 'format=duration', '-of', 'json', input, '-o', 'probe.json']);
    let durationSeconds = 0;
    let duration = 0;
    // This WASM build can return -1 even after writing valid probe JSON.
    // Validate the output itself; missing/invalid metadata keeps discovery mode.
    if (probeStatus !== 0 && probeStatus !== -1) reusableBatch = undefined;
    try {
      const probe = await ff.readFile('probe.json', 'utf8');
      duration = Number(JSON.parse(String(probe)).format?.duration);
    } catch { /* Some containers need decoding to discover their duration. */ }
    if (Number.isFinite(duration) && duration > 86400) throw new Error('Split recordings longer than 24 hours before analysis.');
    if (Number.isFinite(duration) && duration > 0) durationSeconds = duration;
    signal?.throwIfAborted();
    if (closed) throw new Error('The audio decoder was closed.');
    const readSamples = async (ff: DecoderWorker, file: string, maxSamples = Infinity): Promise<Float32Array> => {
      const data = await ff.readFile(file);
      if (typeof data === 'string') throw new Error('No audio samples found.');
      const count = Math.min(Math.floor(data.byteLength / 4), maxSamples);
      let samples: Float32Array;
      if (IS_LITTLE_ENDIAN && data.byteOffset % 4 === 0) {
        samples = new Float32Array(data.buffer, data.byteOffset, count).slice();
      } else {
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        samples = new Float32Array(count);
        for (let j = 0; j < count; j++) samples[j] = view.getFloat32(j * 4, true);
      }
      if (await ff.deleteFile(file) === false) throw new Error('Failed to remove temporary audio samples.');
      signal?.throwIfAborted();
      if (closed) throw new Error('The audio decoder was closed.');
      return samples;
    };
    let rates = shortClipRates(durationSeconds);
    const decodeShortClip = async () => {
      const timer = setTimeout(close, 120_000);
      try {
        signal?.throwIfAborted();
        if (closed) throw new Error('The audio decoder was closed.');
        const ff = !owned || decodes >= RECYCLE_AFTER_DECODES ? await fresh() : owned;
        // A 10 s MP3 can report 10.032 s including encoder padding. Only keep
        // the extra rate if the actual samples fit one window. Use the same
        // one-second limit on duration corrections as the analysis tail check.
        const mayHavePadding = durationSeconds > INSTRUMENT_WINDOW_SECONDS && durationSeconds <= INSTRUMENT_WINDOW_SECONDS + 1;
        const outputsAt = mayHavePadding ? shortClipRates(INSTRUMENT_WINDOW_SECONDS) : rates;
        // One input decoder feeds all model rates. FFmpeg retains the same
        // antialiasing/downmix filters; no JS resampler changes the model input.
        // Preserve the codec-tail flush at the 30-second boundary. Only clips
        // actually within the bound are retained; longer output falls back to
        // the original bounded section reader rather than truncating coverage.
        const split = `[0:a:0]asplit=${outputsAt.length}${outputsAt.map(rate => `[rate${rate}]`).join('')}`;
        const outputs = outputsAt.flatMap(rate => [
          '-map', `[rate${rate}]`, '-t', String(SHORT_CLIP_SECONDS + 1), '-ac', '1',
          '-ar', String(rate), '-f', 'f32le', '-y', `decoded-${rate}.f32`,
        ]);
        decodes++;
        const status = await ff.exec([
          '-i', input, '-filter_complex', split, ...outputs,
        ], 90_000);
        if (status !== 0) throw new Error('This audio could not be decoded for music analysis.');
        for (const rate of outputsAt) {
          const samples = await readSamples(ff, `decoded-${rate}.f32`);
          signal?.throwIfAborted();
          if (closed) throw new Error('The audio decoder was closed.');
          decoded.set(rate, samples);
        }
        if (outputsAt.some(rate => decoded.get(rate)!.length > SHORT_CLIP_SECONDS * rate)) {
          decoded.clear();
        } else if (mayHavePadding) {
          const seconds = decoded.get(16000)!.length / 16000;
          if (seconds > 0 && seconds <= INSTRUMENT_WINDOW_SECONDS && durationSeconds - seconds <= 1) {
            durationSeconds = seconds;
            rates = outputsAt;
          } else decoded.delete(32000);
        }
        // The samples own their buffers. Release FFmpeg before preview inference starts.
        // A later request for an uncached rate reopens this Blob on a separate worker.
        if (reusableBatch && decoded.size && rates.every(rate => decoded.get(rate)?.length)) {
          if (decodes >= RECYCLE_AFTER_DECODES) { terminate(); return; }
          let cleaned = false;
          try {
            const removed = await Promise.all([ff.deleteFile(input), ff.deleteFile('probe.json')]);
            cleaned = removed.every(Boolean);
          } catch { /* Keep the decoded samples, discard the unclean worker. */ }
          signal?.throwIfAborted();
          if (closed) throw new Error('The audio decoder was closed.');
          if (!cleaned) { terminate(); return; }
          owned = undefined;
          parkMusicDecoder(reusableBatch, { ff, decodes }, signal);
        }
      } catch (error) { terminate(); decoded.clear(); throw error; }
      finally { clearTimeout(timer); }
    };
    // Serialize FFmpeg section reads on this instance so concurrent callers (including
    // experimental PaSST and short-clip decode vs 32 kHz tagger reads) can never overlap ff.exec().
    let readQueue: Promise<void> | undefined;
    const enqueueRead = <T>(task: () => Promise<T>): Promise<T> => {
      const prev = readQueue;
      const next = prev ? prev.then(task) : task();
      const settled = next.then(() => {}, () => {});
      readQueue = settled;
      void settled.then(() => { if (readQueue === settled) readQueue = undefined; });
      return next;
    };
    return {
      get durationSeconds() { return durationSeconds; }, close,
      async snapshot() {
        // Even clips too short for a Jamendo preview can use this decoder for the full scan.
        signal?.throwIfAborted();
        if (closed || !rates.length) return;
        await (shortDecode ??= enqueueRead(decodeShortClip));
        signal?.throwIfAborted();
        return !closed && decoded.size === rates.length ? { durationSeconds, rates: new Map(decoded) } : undefined;
      },
      async read(start, seconds, sampleRate) {
        signal?.throwIfAborted();
        if (closed) throw new Error('The audio decoder was closed.');
        if (rates.includes(sampleRate)) {
          await (shortDecode ??= enqueueRead(decodeShortClip));
          signal?.throwIfAborted();
          if (closed) throw new Error('The audio decoder was closed.');
          const samples = decoded.get(sampleRate);
          if (samples) {
            // Each request owns its buffer: sending it to the model worker must
            // not detach the retained PCM needed by the next check.
            const from = Math.max(0, Math.round(start * sampleRate));
            return samples.slice(from, Math.max(from, Math.round((start + seconds) * sampleRate)));
          }
        }
        return enqueueRead(async () => {
          signal?.throwIfAborted();
          if (closed) throw new Error('The audio decoder was closed.');
          reusableBatch = undefined;
          // Unstick a hung instance for this window only. Closing would take down every model.
          let readTimer = setTimeout(terminate, 120_000);
          const section = async (ff: DecoderWorker) => {
            decodes++;
            // Flush delayed codec/resampler samples, then crop by sample count.
            // Never pad a genuinely short endpoint.
            const status = await ff.exec(['-ss', String(start), '-i', input, '-t', String(seconds + 1), '-map', '0:a:0', '-vn', '-ac', '1', '-ar', String(sampleRate), '-f', 'f32le', '-y', 'clip.f32'], 90_000);
            if (status !== 0) throw new Error('This audio could not be decoded for music analysis.');
            return await readSamples(ff, 'clip.f32', Math.round(seconds * sampleRate));
          };
          try {
            try {
              return await section(!owned || decodes >= RECYCLE_AFTER_DECODES ? await fresh() : owned);
            } catch (error) {
              signal?.throwIfAborted();
              if (closed) throw error;
              // A crashed instance fails every later call; retry this section once on a fresh one.
              clearTimeout(readTimer);
              readTimer = setTimeout(terminate, 120_000);
              return await section(await fresh());
            }
          } finally { clearTimeout(readTimer); }
        });
      },
    };
  } catch (error) { close(); throw error; }
  finally { clearTimeout(timer); }
}

export async function decodeMusicExcerpts(decoder: MusicDecoder): Promise<MusicExcerpts> {
  const duration = decoder.durationSeconds;
  const starts = duration > 60 ? [Math.max(0, duration * 0.1 - 10), duration * 0.5 - 10, Math.min(duration - 20, duration * 0.9 - 10)] : [0];
  const samples: Float32Array[] = [];
  for (const start of starts) samples.push(await decoder.read(start, starts.length === 1 ? 60 : 20, 44100));
  if (!samples.some(s => s.length)) throw new Error('No audio samples found.');
  return { samples, durationSeconds: duration || samples[0].length / 44100 };
}

/** Overlapping 10-second windows cover every section, with at most 65 seconds of PCM held at once. */
export async function* instrumentWindows(decoder: MusicDecoder) {
  const rate = 16000;
  for (let start = 0; start < (decoder.durationSeconds || 86400); start += 60) {
    const data = await decoder.read(start, 65, rate);
    const seconds = data.length / rate;
    if (!seconds) return;
    const last = seconds < 65 - 1 / rate || (decoder.durationSeconds > 0 && start + seconds >= decoder.durationSeconds - 1 / rate);
    const offsets = instrumentWindowStarts(seconds);
    for (const offset of offsets) {
      if (!last && offset >= 60) continue;
      const sample = data.slice(Math.round(offset * rate), Math.round(Math.min(seconds, offset + 10) * rate));
      yield { samples: sample, start: start + offset, end: start + offset + sample.length / rate };
    }
    if (last) return;
  }
}

export async function decodeMusic(blob: Blob, name: string, signal?: AbortSignal): Promise<MusicExcerpts> {
  const decoder = await openMusicDecoder(blob, name, signal);
  try { return await decodeMusicExcerpts(decoder); } finally { decoder.close(); }
}
