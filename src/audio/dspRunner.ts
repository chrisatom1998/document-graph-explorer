import { StructureFeatures, detectStructure, type TrackStructure } from './structure';
import { versionPrintFrames } from './versionPrint';
import { onsetCandidates, type OnsetCandidate } from './eventWindows';
import { TimbreFeatures, type TimbreSummary } from './timbre';
import type { DspWorkerResponse } from './dsp.worker';

let worker: Worker | undefined;
let workerFailed = false;
let workerGeneration = 0;
let nextId = 0;
let nextSessionId = 0;
let idleTimer: ReturnType<typeof setTimeout> | undefined;
const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
const openStructureSessions = new Set<number>();

function releaseDspWorker(error?: Error) {
  clearTimeout(idleTimer);
  idleTimer = undefined;
  if (worker || openStructureSessions.size > 0) workerGeneration++;
  openStructureSessions.clear();
  if (worker) {
    worker.onmessage = null;
    worker.onerror = null;
    worker.terminate();
    worker = undefined;
  }
  if (error) {
    for (const [, entry] of pending) entry.reject(error);
    pending.clear();
  }
}

function parkDspWorker() {
  clearTimeout(idleTimer);
  idleTimer = undefined;
  if (pending.size === 0 && openStructureSessions.size === 0 && worker) {
    idleTimer = setTimeout(() => {
      if (pending.size === 0 && openStructureSessions.size === 0) releaseDspWorker();
    }, 60_000);
  }
}

/** Browser environments offload multi-thousand-FFT DSP passes off the main UI thread;
 * Node/SSR tests fall back synchronously without spawning a worker. */
function canUseWorker(): boolean {
  return !workerFailed && typeof Worker !== 'undefined' && typeof window !== 'undefined';
}

function getWorker(): Worker | undefined {
  if (!canUseWorker()) return undefined;
  if (!worker) {
    try {
      worker = new Worker(new URL('./dsp.worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = ({ data }: MessageEvent<DspWorkerResponse>) => {
        const entry = pending.get(data.id);
        if (!entry) return;
        pending.delete(data.id);
        parkDspWorker();
        if ('error' in data) entry.reject(new Error(data.error));
        else entry.resolve(data.result);
      };
      worker.onerror = event => {
        workerFailed = true;
        releaseDspWorker(new Error(event.message || 'Audio DSP worker failed.'));
      };
    } catch {
      workerFailed = true;
      return undefined;
    }
  }
  clearTimeout(idleTimer);
  return worker;
}

function sendDsp<T>(message: Record<string, unknown>, transfer: Transferable[], signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted();
  const current = getWorker();
  if (!current) return Promise.reject(new Error('DSP worker unavailable'));
  const id = ++nextId;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      pending.delete(id);
      parkDspWorker();
      reject(new DOMException('Audio DSP cancelled.', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    pending.set(id, {
      resolve: value => { signal?.removeEventListener('abort', onAbort); resolve(value as T); },
      reject: error => { signal?.removeEventListener('abort', onAbort); reject(error); },
    });
    try {
      current.postMessage({ ...message, id }, transfer);
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      pending.delete(id);
      signal?.removeEventListener('abort', onAbort);
      workerFailed = true;
      releaseDspWorker(err);
      reject(err);
    }
  });
}

export interface DspStructureSession {
  add(samples: Float32Array, signal?: AbortSignal): Promise<void>;
  finish(signal?: AbortSignal): Promise<TrackStructure | undefined>;
  abort(): void;
}

export function createDspStructureSession(): DspStructureSession {
  if (!canUseWorker()) {
    const features = new StructureFeatures();
    return {
      async add(samples, signal) { signal?.throwIfAborted(); features.add(samples); },
      async finish(signal) { signal?.throwIfAborted(); return detectStructure(features.blocks); },
      abort() { /* GC collects local instance */ },
    };
  }
  const sessionId = ++nextSessionId;
  const sessionGeneration = workerGeneration;
  openStructureSessions.add(sessionId);
  clearTimeout(idleTimer);
  idleTimer = undefined;
  let closed = false;
  const ensureSessionAlive = () => {
    if (closed) throw new Error('DSP structure session is already closed.');
    if (sessionGeneration !== workerGeneration) throw new Error('DSP structure session was reset after worker termination.');
  };
  return {
    async add(samples, signal) {
      ensureSessionAlive();
      const owned = samples.buffer.byteLength === samples.byteLength && samples.byteOffset === 0 ? samples : samples.slice();
      await sendDsp<true>({ kind: 'structure-add', sessionId, samples: owned }, [owned.buffer], signal);
    },
    async finish(signal) {
      ensureSessionAlive();
      closed = true;
      openStructureSessions.delete(sessionId);
      if (signal?.aborted) {
        if (worker && sessionGeneration === workerGeneration) {
          void sendDsp<true>({ kind: 'structure-abort', sessionId }, []).catch(() => {});
        } else {
          parkDspWorker();
        }
        signal.throwIfAborted();
      }
      try {
        return await sendDsp<TrackStructure | undefined>({ kind: 'structure-finish', sessionId }, [], signal);
      } catch (error) {
        if (signal?.aborted && worker && sessionGeneration === workerGeneration) {
          void sendDsp<true>({ kind: 'structure-abort', sessionId }, []).catch(() => {});
        }
        throw error;
      } finally {
        parkDspWorker();
      }
    },
    abort() {
      if (closed) return;
      closed = true;
      openStructureSessions.delete(sessionId);
      if (worker && sessionGeneration === workerGeneration) void sendDsp<true>({ kind: 'structure-abort', sessionId }, []).catch(() => {});
      else parkDspWorker();
    },
  };
}

export async function runVersionPrintFrames(samples: Float32Array, frames: number, signal?: AbortSignal): Promise<Uint8Array> {
  signal?.throwIfAborted();
  if (!canUseWorker()) return versionPrintFrames(samples, frames);
  const copy = samples.buffer.byteLength === samples.byteLength && samples.byteOffset === 0 ? samples : samples.slice();
  return sendDsp<Uint8Array>({ kind: 'version-print-frames', samples: copy, frames }, [copy.buffer], signal);
}

export async function runOnsetCandidates(samples: Float32Array, offset: number, signal?: AbortSignal): Promise<OnsetCandidate[]> {
  signal?.throwIfAborted();
  if (!canUseWorker()) return onsetCandidates(samples, offset);
  const copy = samples.buffer.byteLength === samples.byteLength && samples.byteOffset === 0 ? samples : samples.slice();
  return sendDsp<OnsetCandidate[]>({ kind: 'onset-candidates', samples: copy, offset }, [copy.buffer], signal);
}

export async function runTimbreExcerpts(excerpts: Float32Array[], signal?: AbortSignal): Promise<TimbreSummary | undefined> {
  signal?.throwIfAborted();
  if (!canUseWorker()) {
    const features = new TimbreFeatures();
    for (const excerpt of excerpts) features.add(excerpt);
    return features.summary();
  }
  const owned = excerpts.map(e => (e.buffer.byteLength === e.byteLength && e.byteOffset === 0 ? e : e.slice()));
  return sendDsp<TimbreSummary | undefined>({ kind: 'timbre', excerpts: owned }, owned.map(e => e.buffer), signal);
}

export function disposeDspWorker(): void {
  releaseDspWorker();
}
