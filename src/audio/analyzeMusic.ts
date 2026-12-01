import { musicWorkerCapacity } from './musicWorkerRetention';
import { DecodedMusicCache, musicDecoderFromSnapshot } from './musicDecodedCache';
import { loadBuiltInFusion, supportsFusionInput, fusionConfiguration, fusionRuntimeSupported } from './fusionRelease';
import {createMusicCacheContext,musicCacheKey,musicWorkerFingerprint,readMusicCache,writeMusicCache} from './musicAnalysisCache';
import { openMusicDecoder } from './decodeMusic';
import { FULL_MIX_PINNED, loadFullMixHeads } from './fullMixHeads';
import { addVersionPrint, analyzeDecodedMusic, previewDecodedMusic, type AnalysisOptions } from './analyzeDecodedMusic';
import { VERSION_PRINT_MIN_SECONDS, VERSION_PRINT_SAMPLE_RATE } from './versionPrint';
import type { MusicAnalysis } from './musicTypes';
import { TAGGER_UNAVAILABLE } from './tagger';
import { ResultCache } from './recognition';
import { rememberAudioAnalysisUsed, setSpeculativePreloadStop } from './speculativePreload';
const cache = new ResultCache(128);
const decodedCache = new DecodedMusicCache();
import { MusicTaskQueue } from './musicTaskQueue';
import { isTouchMac } from './gpuModelPolicy';
import { musicInferenceThreads, musicRuntimeIdentity, THREADED_RUNTIME_STALLED, switchToSingleThreadRuntime } from './musicRuntime';
const workers = new Map<string, Worker>();
// Pinned quantized native weights total about190MB. Bound retained family sessions
// and preserve the low-memory fallback of one serialized session.
const workerCapacity = () => musicWorkerCapacity(
  typeof navigator === 'undefined' ? undefined : (navigator as Navigator & {deviceMemory?:number}).deviceMemory,
  typeof navigator === 'undefined' ? undefined : navigator.hardwareConcurrency,
);
let workerFingerprint: string | undefined;
// Two decoders can prepare audio. Up to four family sessions stay warm.
const decoderQueue = new MusicTaskQueue(2, () => concurrentModels());
const modelQueue = new MusicTaskQueue(1);
// With a retained worker per family and cores to spare, the families run side by side:
// each worker still takes one request at a time, so per-model memory stays bounded.
// AST and CLAP use four threads each; smaller hosts keep one serialized queue.
const familyQueues = new Map<string, MusicTaskQueue>();
const concurrentModels = () => workerCapacity() >= 4 && typeof navigator !== 'undefined' && navigator.hardwareConcurrency >= 8;
// The trained tagger shares the Jamendo worker: both are small single-thread onnxruntime sessions.
const familyOf = (kind: unknown) => kind === 'rhythm' || kind === 'tonal' ? 'essentia' : kind === 'tagger' ? 'jamendo' : String(kind);
function queueFor(family: string): MusicTaskQueue {
  if (!concurrentModels()) return modelQueue;
  let queue = familyQueues.get(family);
  if (!queue) familyQueues.set(family, queue = new MusicTaskQueue(1));
  return queue;
}
let nextId = 0;
let idleTimer: ReturnType<typeof setTimeout> | undefined;
// A terminated worker never answers: fail its request now instead of at the timeout.
const inFlight = new Map<Worker, (error: Error) => void>();
// Same for a preload warm, so a discarded warmup settles now instead of at its 180 s timeout.
const warming = new Map<Worker, (error: Error) => void>();
const WORKER_REPLACED = 'Music analysis worker was replaced.';
// Track each retained worker that has completed actual multi-threaded WASM inference.
// WebGPU runs, warmups, cache hits, and one-shot workers never verify WASM startup for
// themselves or for sibling workers that have not demonstrated WASM startup yet.
const verifiedWasmWorkers = new WeakSet<Worker>();
const isThreadedFamily = (family: string) => family === 'instruments' || family === 'profile' || family === 'sound';
function discard(current?: Worker) {
  for (const [family, worker] of workers) {
    if (current && current !== worker) continue;
    const fail = inFlight.get(worker);
    const failWarm = warming.get(worker);
    inFlight.delete(worker); warming.delete(worker); worker.terminate(); workers.delete(family);
    fail?.(new Error(WORKER_REPLACED));
    failWarm?.(new Error(WORKER_REPLACED));
  }
}
/** Retire only idle retained workers so sibling families running concurrently are never killed. */
function discardIdle() {
  for (const [family, worker] of workers) {
    if (inFlight.has(worker) || warming.has(worker)) continue;
    worker.terminate();
    workers.delete(family);
  }
}
function parkWorker() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(discard, 5 * 60_000);
}
type Options = AnalysisOptions;

function workerFor(family: string, fingerprint?: string): { worker: Worker; retained: boolean } {
  // Missing manifests cannot establish that a retained session is current: retire idle pinned
  // sessions and run on a one-shot worker without killing concurrent sibling families.
  if (!fingerprint) {
    discardIdle();
    workerFingerprint = undefined;
    return { worker: new Worker(new URL('./musicAnalysis.worker.ts', import.meta.url), { type: 'module' }), retained: false };
  }
  if (workerFingerprint !== fingerprint) discard();
  workerFingerprint = fingerprint;
  let current = workers.get(family);
  if (!current) {
    if (workers.size >= workerCapacity()) {
      const victim = [...workers.values()].find(w => !inFlight.has(w) && !warming.has(w)) ?? workers.values().next().value;
      discard(victim);
    }
    current = new Worker(new URL('./musicAnalysis.worker.ts', import.meta.url), { type: 'module' });
  }
  // Refresh insertion order so an unexpected fifth family evicts the least recently used.
  workers.delete(family); workers.set(family, current);
  return { worker: current, retained: true };
}

// Every family a full analysis touches; each holds its own retained worker.
const PRELOAD_FAMILIES = ['instruments', 'profile', 'jamendo', 'essentia'] as const;
let preloading: Promise<void> | undefined;

/** A speculative warmup yields to a document-only ingest: retire its workers unless real analysis is using them. */
function stopSpeculativePreload(): void {
  if (inFlight.size) return;
  clearTimeout(idleTimer);
  discard();
}

/** Start the model workers and load their weights before the first clip needs them.
 * Uses the same fingerprint as real requests, so the warm workers are reused rather than discarded.
 * Skipped on one-worker hosts, where each family would evict the previous one. A `speculative`
 * warmup (app open, no audio yet) can be stopped by stopSpeculativeAudioPreload until audio
 * actually needs the models; a non-speculative call claims the workers for real use. */
export function preloadMusicModels(mode: AnalysisOptions['mode'] = 'fast', options: { speculative?: boolean } = {}): Promise<void> {
  if (typeof Worker === 'undefined' || workerCapacity() < PRELOAD_FAMILIES.length) return Promise.resolve();
  if (!options.speculative) { setSpeculativePreloadStop(null); rememberAudioAnalysisUsed(); }
  else if (!preloading) setSpeculativePreloadStop(stopSpeculativePreload);
  return preloading ??= (async () => {
    const key = await musicCacheKey(new Blob([]), mode ?? 'fast');
    if (!key) return;
    const fingerprint = musicWorkerFingerprint(key);
    clearTimeout(idleTimer);
    await Promise.allSettled(PRELOAD_FAMILIES.map(family => warmWorker(workerFor(family, fingerprint).worker, family, mode ?? 'fast')));
  })().finally(() => { preloading = undefined; parkWorker(); });
}

function warmWorker(worker: Worker, family: string, mode: 'fast' | 'full' = 'fast'): Promise<void> {
  const id = ++nextId;
  return new Promise<void>((resolve, reject) => {
    // A listener, not onmessage, so a real request that starts meanwhile keeps its own handler.
    const done = (error?: Error) => { clearTimeout(timer); warming.delete(worker); worker.removeEventListener('message', onMessage); worker.removeEventListener('error', onError); if (error) reject(error); else resolve(); };
    const onMessage = ({ data }: MessageEvent<{ id: number; warmed?: boolean; error?: string }>) => {
      if (data.id !== id) return;
      if (data.error === THREADED_RUNTIME_STALLED) singleThreadEverywhere();
      done(data.error ? new Error(data.error) : undefined);
    };
    const onError = () => done(new Error('Music model preload failed.'));
    const timer = setTimeout(() => done(new Error('Music model preload timed out.')), 180_000);
    warming.set(worker, error => done(error));
    worker.addEventListener('message', onMessage);
    worker.addEventListener('error', onError);
    worker.postMessage({ kind: 'warm', family, mode, id, ...threadHint() });
  });
}

/** Tells a worker to use one inference thread once this browser has shown its threads never start. */
const threadHint = () => ({ ...(musicInferenceThreads() === 1 ? { singleThread: true } : {}), ...(isTouchMac() ? { touchTablet: true } : {}) });
/** Once one worker's threads fail to start, every retained model worker is retired, not only that one: a sibling
 * that already loaded a multi-threaded session would otherwise keep it and report results under the one-thread
 * identity. Their in-flight requests fail with WORKER_REPLACED and are retried below on fresh workers. */
function singleThreadEverywhere(): void {
  if (musicInferenceThreads() === 1) return;
  switchToSingleThreadRuntime();
  discard();
}
function canSkipRetryCopy(family: string, fingerprint?: string): boolean {
  if (musicInferenceThreads() <= 1) return true;
  if (!fingerprint || workerFingerprint !== fingerprint || warming.size > 0) return false;
  const target = workers.get(family);
  if (!target) return false;
  if (isThreadedFamily(family) && !verifiedWasmWorkers.has(target)) return false;
  if (concurrentModels()) {
    // Any concurrent threaded sibling that has not verified multi-threaded WASM can still stall
    // and call singleThreadEverywhere() -> discard(), failing this request with WORKER_REPLACED.
    for (const sibling of ['instruments', 'profile'] as const) {
      const worker = workers.get(sibling);
      if (!worker || !verifiedWasmWorkers.has(worker)) return false;
    }
    for (const [siblingFamily, worker] of workers) {
      if (isThreadedFamily(siblingFamily) && !verifiedWasmWorkers.has(worker)) return false;
    }
  }
  return true;
}
function request<T>(message: Record<string, unknown>, transfer: Transferable[], options: Options, priority: 'preview' | 'analysis', fingerprint?: string): Promise<T> {
  const family = familyOf(message.kind);
  return queueFor(family).schedule(priority, async () => {
    // Preserve a retry copy until the relevant retained WASM worker (and any concurrent threaded
    // sibling that could trigger singleThreadEverywhere) has proven multi-threaded WASM execution.
    const retryCopy = canSkipRetryCopy(family, fingerprint) ? undefined : structuredClone(message);
    try { return await runRequest<T>(message, transfer, options, fingerprint); }
    catch (error) {
      // Retry once on a fresh single-thread worker: this worker's threads never started, or the switch retired it.
      const stalled = error instanceof Error && error.message === THREADED_RUNTIME_STALLED;
      if (stalled) singleThreadEverywhere();
      const switched = stalled || (error instanceof Error && error.message === WORKER_REPLACED && musicInferenceThreads() === 1);
      if (!switched || !retryCopy) throw error;
      return runRequest<T>(retryCopy, [], options, fingerprint);
    }
  }, options.signal);
}

function runRequest<T>(message: Record<string, unknown>, transfer: Transferable[], options: Options, fingerprint?: string): Promise<T> {
  options.signal?.throwIfAborted();
  // Real analysis owns the workers now; a later document ingest must not retire them.
  setSpeculativePreloadStop(null);
  clearTimeout(idleTimer);
  const family = familyOf(message.kind);
  const { worker: current, retained } = workerFor(family, fingerprint);
  const id = ++nextId;
  return new Promise<T>((resolve, reject) => {
    const cleanup = () => { clearTimeout(timer); options.signal?.removeEventListener('abort', abort); current.onmessage = null; current.onerror = null; if (inFlight.get(current) === fail) inFlight.delete(current); if (!retained) current.terminate(); };
    const fail = (error: Error) => { cleanup(); if (retained) discard(current); reject(error); };
    inFlight.set(current, fail);
    const abort = () => fail(new DOMException('Music analysis cancelled.', 'AbortError'));
    const timer = setTimeout(() => fail(new Error('An audio section took too long to analyze. Try again on this device.')), 180_000);
    options.signal?.addEventListener('abort', abort, { once: true });
    current.onerror = e => fail(new Error(e.message || 'Music analysis worker failed.'));
    current.onmessage = ({ data }: MessageEvent<{ id: number; progress?: string; result?: T; error?: string; runtime?: {backend:string;configuredInferenceThreads:number;effectiveInferenceThreads?:number;inferenceExecuted:boolean} }>) => {
      if (data.id !== id) return;
      if (data.progress) options.onProgress?.(data.progress);
      else if (data.result) {
        if (data.runtime) {
          if (retained && data.runtime.backend === 'wasm' && data.runtime.inferenceExecuted && (data.runtime.effectiveInferenceThreads ?? data.runtime.configuredInferenceThreads) > 1 && musicInferenceThreads() > 1 && isThreadedFamily(family)) {
            verifiedWasmWorkers.add(current);
          }
          try { options.onRuntime?.({ kind: String(message.kind), ...data.runtime }); } catch { /* Observations cannot change classification. */ }
        }
        cleanup(); resolve(data.result);
      }
      else fail(new Error(data.error || 'Music analysis failed.'));
    };
    try { current.postMessage({ ...message, id, ...threadHint() }, transfer); }
    catch (error) { fail(error instanceof Error ? error : new Error('Music analysis worker failed.')); }
  });
}

/** Preview the folder while capable hosts pipeline deeper checks through retained family workers. */
export function analyzeMusic(blob: Blob, name: string, options: Options = {}): Promise<MusicAnalysis> {
  const mode = options.mode ?? 'fast';
  const context = options.cacheContext ?? createMusicCacheContext();
  const injectedFusion = options.fusion;
  // Explicit local research build only; preserve installed persistent analysis namespace.
  const experimentalPaSST = !injectedFusion && import.meta.env.VITE_EXPERIMENTAL_PASST === '1';
  const initial = decoderQueue.schedule('preview', async () => {
    options.signal?.throwIfAborted();
    clearTimeout(idleTimer);
    options.signal?.throwIfAborted();
    const audioFingerprint = await context.fingerprint(blob);
    const key=await musicCacheKey(blob, mode, context);
    if(key&&!options.force&&!injectedFusion&&!experimentalPaSST){const cached=await readMusicCache(key, blob.type);if(cached){options.signal?.throwIfAborted();options.onProgress?.('Reusing saved audio analysis');parkWorker();
      // Analyses saved before version prints existed get one now: decoding only, no models.
      if(!cached.versionPrint&&cached.durationSeconds>=VERSION_PRINT_MIN_SECONDS)try{const decoder=await openMusicDecoder(blob, name, options.signal);try{await addVersionPrint(cached,(start,seconds)=>decoder.read(start,seconds,VERSION_PRINT_SAMPLE_RATE),options.signal);}finally{decoder.close();}
        if(cached.versionPrint)await writeMusicCache(key,cached,blob.type);}catch(error){if(options.signal?.aborted)throw error;}// optional: the saved analysis stands without a print
      return { cached };}}
    options.signal?.throwIfAborted();
    const fingerprint = key ? musicWorkerFingerprint(key) : undefined;
    options.onProgress?.('Preparing folder preview');
    const decoder = await openMusicDecoder(blob, name, options.signal);
    try {
      const preview = await previewDecodedMusic(decoder, (message, transfer) => request(message, transfer, options, 'preview', fingerprint), { ...options, mode });
      options.onProgress?.(preview ? 'Preview ready. Waiting for deeper checks' : 'Waiting for deeper checks; the initial estimate was unavailable');
      if (!options.signal?.aborted) decodedCache.remember(audioFingerprint, decoder.snapshot?.());
      return { preview, key, fingerprint, audioFingerprint, runtime: musicRuntimeIdentity() };
    } finally { decoder.close(); parkWorker(); }
  }, options.signal);
  return initial.then(first => {
    if (first.cached) return first.cached;
    return decoderQueue.schedule('analysis', async () => {
      options.signal?.throwIfAborted();
      options.onProgress?.('Decoding tempo and key excerpts');
      const snapshot = decodedCache.take(first.audioFingerprint!);
      const decoder = snapshot
        ? musicDecoderFromSnapshot(snapshot, () => openMusicDecoder(blob, name, options.signal), options.signal)
        : await openMusicDecoder(blob, name, options.signal);
      try {
        let fusion = injectedFusion, fusionFailed = false;
        if (!fusion && supportsFusionInput(decoder.durationSeconds, mode, blob.type)) {
          try { fusion = await loadBuiltInFusion(); }
          catch { fusionFailed = true; }
        }
        const prepared = experimentalPaSST && fusion
          ? (await import('./passtCandidate')).prepareExperimentalPaSST({ enabled: true, baseline: fusion, decoder }) : undefined;
        if (prepared) fusion = prepared.scorer;
        const fullMix = options.fullMix ?? (mode === 'full' ? await loadFullMixHeads() : undefined);
        // A pinned head file that failed to load: keep the result out of the persistent cache so a later run retries it.
        const fullMixFailed = mode === 'full' && FULL_MIX_PINNED && !fullMix;
        options.signal?.throwIfAborted();
        const result = await analyzeDecodedMusic(decoder, (message, transfer) => request(message, transfer, options, 'analysis', first.fingerprint),
          { ...options, fusion, fullMix, tagger: options.tagger ?? true, sourceMime: blob.type, mode, initialPreview: first.preview, audioFingerprint: first.audioFingerprint, cache, concurrentModels: concurrentModels() });
        if (prepared) {
          result.fusion = prepared.restore(result.fusion);
          result.notes.push(prepared.usedFallback() ? 'Experimental source model unavailable; installed detector retained.' : 'Experimental PaSST source diagnostics; calibration only, no validation receipt.');
          result.classifierConfiguration = JSON.stringify({ experiment: 'passt-openmic-pretrained-v7', identity: fusion!.identity, persistentCache: false });
        } else if (!injectedFusion && result.fusion && !fusionRuntimeSupported()) {
          // A mid-track fallback to single-thread WASM invalidates the 4-thread fusion qualification
          // and would otherwise prevent musicAnalysisCache from caching the completed analysis.
          delete result.fusion;
        }
        if (fusionFailed) result.notes.push('The trained source classifier is unavailable; native analysis is retained.');
        else if (!injectedFusion && (!prepared || prepared.usedFallback()) && !result.fusion?.counts.failed) result.classifierConfiguration = fusionConfiguration();
        // The key names the runtime; after a single-thread fallback, save under the key the next lookup will use.
        const key = first.key && first.runtime !== musicRuntimeIdentity() ? await musicCacheKey(blob, mode, context) : first.key;
        // A tagger that failed to run is retried by the next analysis, so its result is not saved.
        const taggerFailed = result.notes.includes(TAGGER_UNAVAILABLE);
        if (key && !injectedFusion && !fusionFailed && !fullMixFailed && !taggerFailed && !experimentalPaSST) await writeMusicCache(key, result, blob.type);
        options.signal?.throwIfAborted();
        return result;
      } finally { decoder.close(); parkWorker(); }
    }, options.signal);
  }).catch(error => { void initial.then(first => { if (first.audioFingerprint) decodedCache.forget(first.audioFingerprint); }).catch(() => {}); throw error; }).finally(parkWorker);
}
