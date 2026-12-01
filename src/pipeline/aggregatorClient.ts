/**
 * Dedicated aggregator worker client (lexical, semantic, cluster, and music
 * graph passes). Manages lazy worker startup, corpus-scaled timeouts, abort
 * handling, and crash/decode-error respawn.
 */

import type { AggRequest, AggResponse } from '../model/types';

// Corpus-wide lexical/semantic passes are CPU-bound and bounded by MAX_NODES
// (no model-load step, unlike the embed pool) — generous relative to any
// realistic corpus size, but finite so a wedged worker can't hang the
// serialized run queue forever. Sits between pool.ts's PARSE_REQUEST_TIMEOUT_MS
// (30s, comparably cheap per-file work) and EMBED_REQUEST_TIMEOUT_MS (180s,
// which pays for model load) for a similar-order-of-magnitude, corpus-wide pass.
// Scaled by corpus size: the corpus-wide passes grow with document count, so a
// flat budget that is generous at 200 docs is a false alarm at 2000. The base
// covers fixed costs; the per-doc term tracks the work itself; the ceiling
// keeps a genuinely wedged worker from hanging the run queue indefinitely.
export const AGG_BASE_TIMEOUT_MS = 60_000;
export const AGG_PER_DOC_TIMEOUT_MS = 30;
export const AGG_MAX_TIMEOUT_MS = 300_000;

export function aggTimeoutFor(msg: AggRequest): number {
  const count =
    msg.type === 'lexical' ? msg.docs.length : msg.type === 'music' ? msg.nodes.length : msg.ids.length;
  return Math.min(AGG_MAX_TIMEOUT_MS, AGG_BASE_TIMEOUT_MS + AGG_PER_DOC_TIMEOUT_MS * count);
}

let aggWorker: Worker | null = null;
let aggNextRequestId = 1;
const aggPending = new Map<
  number,
  {
    resolve: (response: AggResponse) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
    onProgress?: (msg: Extract<AggResponse, { type: 'semantic:progress' }>) => void;
  }
>();

function failAllPending(error: Error): void {
  for (const [id, entry] of [...aggPending]) {
    aggPending.delete(id);
    clearTimeout(entry.timer);
    entry.reject(error);
  }
}

/**
 * Reject everything in flight and drop the worker so the next request respawns
 * a clean one. Used for crashes, undecodable messages, and timeouts alike —
 * in every case the worker's state can no longer be trusted.
 */
export function discardAggregator(error: Error): void {
  failAllPending(error);
  aggWorker?.terminate();
  aggWorker = null;
}

function ensureAggregator(): Worker {
  if (aggWorker) return aggWorker;
  aggWorker = new Worker(new URL('../workers/aggregator.worker.ts', import.meta.url), {
    type: 'module',
  });
  aggWorker.onmessage = (ev: MessageEvent<AggResponse>) => {
    const msg = ev.data;
    const entry = aggPending.get(msg.requestId);
    if (!entry) return;

    if (msg.type === 'semantic:progress') {
      entry.onProgress?.(msg);
      return;
    }

    aggPending.delete(msg.requestId);
    clearTimeout(entry.timer);
    if (msg.type === 'error') entry.reject(new Error(msg.message));
    else entry.resolve(msg);
  };
  aggWorker.onerror = (ev: ErrorEvent) => {
    discardAggregator(new Error(ev.message || 'aggregator worker crashed'));
  };
  aggWorker.onmessageerror = () => {
    // A message that couldn't be structured-cloned/decoded leaves whatever
    // request it was replying to (and every OTHER pending request on this
    // worker — we can no longer trust its state) hanging forever without
    // this: reject everything in flight and respawn, same as a crash.
    discardAggregator(new Error('aggregator worker message could not be decoded'));
  };
  return aggWorker;
}

export function abortError(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  return reason instanceof Error
    ? reason
    : new DOMException('The operation was aborted.', 'AbortError');
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError(signal);
}

export function aggRequest<T extends AggResponse>(
  msg: AggRequest,
  transfer?: Transferable[],
  options?: {
    signal?: AbortSignal;
    onProgress?: (msg: Extract<AggResponse, { type: 'semantic:progress' }>) => void;
  },
): Promise<T> {
  const signal = options?.signal;
  if (signal?.aborted) return Promise.reject(abortError(signal));
  const worker = ensureAggregator();
  const requestId = aggNextRequestId;
  aggNextRequestId += 1;
  const payload = { ...msg, requestId } as AggRequest;
  const timeoutMs = aggTimeoutFor(msg);
  return new Promise<T>((resolve, reject) => {
    // A timeout means this worker is wedged, so tear it down rather than just
    // rejecting the request. The worker is single-threaded: leaving it running
    // starves every later lexical/semantic/cluster pass behind the stuck one,
    // so a single timeout used to cascade into permanent failure that only a
    // reload cleared. Runs are serialized by the queue, so there is at most one
    // request in flight and effectively nothing else to take down with it.
    const timer = setTimeout(() => {
      if (!aggPending.has(requestId)) return;
      discardAggregator(
        new Error(`aggregator worker request timed out after ${timeoutMs}ms`),
      );
    }, timeoutMs);
    const onAbort = signal
      ? () => {
          if (!aggPending.has(requestId)) return;
          // A cancelled corpus-wide pass is pure CPU burn with no model state
          // to protect (unlike the embed pool) — discard the worker outright
          // rather than letting it run to completion under the next ingest.
          discardAggregator(abortError(signal));
        }
      : null;
    // Detach the abort listener however the request settles, so a shared
    // per-run signal doesn't accumulate dead listeners.
    const settled =
      <A,>(fn: (arg: A) => void) =>
      (arg: A): void => {
        if (signal && onAbort) signal.removeEventListener('abort', onAbort);
        fn(arg);
      };
    if (signal && onAbort) signal.addEventListener('abort', onAbort);
    aggPending.set(requestId, {
      // correlated by requestId at runtime; caller asserts the subtype
      resolve: settled(resolve) as unknown as (response: AggResponse) => void,
      reject: settled(reject),
      timer,
      onProgress: options?.onProgress,
    });
    try {
      if (transfer && transfer.length > 0) worker.postMessage(payload, transfer);
      else worker.postMessage(payload);
    } catch (error) {
      const entry = aggPending.get(requestId);
      aggPending.delete(requestId);
      clearTimeout(timer);
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
      const err = error instanceof Error ? error : new Error(String(error));
      if (entry) entry.reject(err);
      else reject(err);
    }
  });
}
