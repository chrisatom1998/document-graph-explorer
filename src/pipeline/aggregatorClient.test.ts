import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AggRequest, AggResponse } from '../model/types';
import {
  AGG_BASE_TIMEOUT_MS,
  AGG_MAX_TIMEOUT_MS,
  AGG_PER_DOC_TIMEOUT_MS,
  abortError,
  aggRequest,
  aggTimeoutFor,
  discardAggregator,
  throwIfAborted,
} from './aggregatorClient';

class StubWorker {
  static instances: StubWorker[] = [];
  onmessage: ((ev: MessageEvent<AggResponse>) => void) | null = null;
  onerror: ((ev: ErrorEvent) => void) | null = null;
  onmessageerror: ((ev: MessageEvent) => void) | null = null;
  posted: { message: AggRequest; transfer?: Transferable[] }[] = [];
  terminated = false;
  throwOnPost: Error | null = null;

  constructor() {
    StubWorker.instances.push(this);
  }

  postMessage(message: unknown, transfer?: Transferable[]): void {
    if (this.throwOnPost) throw this.throwOnPost;
    this.posted.push({ message: message as AggRequest, transfer });
  }

  terminate(): void {
    this.terminated = true;
  }

  emitMessage(data: AggResponse): void {
    this.onmessage?.({ data } as MessageEvent<AggResponse>);
  }

  emitError(message = ''): void {
    this.onerror?.({ message } as ErrorEvent);
  }

  emitMessageError(): void {
    this.onmessageerror?.({} as MessageEvent);
  }
}

describe('aggregatorClient', () => {
  beforeEach(() => {
    StubWorker.instances = [];
    vi.stubGlobal('Worker', StubWorker as unknown as typeof Worker);
  });

  afterEach(() => {
    discardAggregator(new Error('test cleanup'));
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  describe('aggTimeoutFor', () => {
    it('scales timeout by corpus size for lexical, music, and cluster requests', () => {
      const lexicalReq: AggRequest = {
        requestId: 0,
        type: 'lexical',
        docs: Array.from({ length: 10 }, () => ({}) as never),
        params: {} as never,
      };
      expect(aggTimeoutFor(lexicalReq)).toBe(AGG_BASE_TIMEOUT_MS + 10 * AGG_PER_DOC_TIMEOUT_MS);

      const musicReq: AggRequest = {
        requestId: 0,
        type: 'music',
        nodes: Array.from({ length: 20 }, () => ({}) as never),
        edges: [],
      };
      expect(aggTimeoutFor(musicReq)).toBe(AGG_BASE_TIMEOUT_MS + 20 * AGG_PER_DOC_TIMEOUT_MS);

      const clusterReq: AggRequest = {
        requestId: 0,
        type: 'cluster',
        ids: ['a', 'b', 'c'],
        edges: [],
      };
      expect(aggTimeoutFor(clusterReq)).toBe(AGG_BASE_TIMEOUT_MS + 3 * AGG_PER_DOC_TIMEOUT_MS);
    });

    it('caps timeout at AGG_MAX_TIMEOUT_MS for very large corpora', () => {
      const hugeReq: AggRequest = {
        requestId: 0,
        type: 'cluster',
        ids: Array.from({ length: 50_000 }, (_, i) => `d${i}`),
        edges: [],
      };
      expect(aggTimeoutFor(hugeReq)).toBe(AGG_MAX_TIMEOUT_MS);
    });
  });

  describe('abortError and throwIfAborted', () => {
    it('preserves Error reasons and wraps non-Error reasons as AbortError', () => {
      const custom = new Error('custom stop');
      const c1 = new AbortController();
      c1.abort(custom);
      expect(abortError(c1.signal)).toBe(custom);
      expect(() => throwIfAborted(c1.signal)).toThrow(custom);

      const c2 = new AbortController();
      c2.abort('plain-string');
      const err = abortError(c2.signal);
      expect(err.name).toBe('AbortError');
      expect(() => throwIfAborted(c2.signal)).toThrow('The operation was aborted.');
    });

    it('does nothing when signal is absent or not aborted', () => {
      expect(() => throwIfAborted(undefined)).not.toThrow();
      const c = new AbortController();
      expect(() => throwIfAborted(c.signal)).not.toThrow();
    });
  });

  describe('aggRequest', () => {
    it('rejects immediately if signal is already aborted without spawning a worker', async () => {
      const controller = new AbortController();
      controller.abort();

      await expect(
        aggRequest({ requestId: 0, type: 'cluster', ids: ['a'], edges: [] }, undefined, {
          signal: controller.signal,
        }),
      ).rejects.toMatchObject({ name: 'AbortError' });
      expect(StubWorker.instances).toHaveLength(0);
    });

    it('forwards semantic:progress messages and resolves on final response', async () => {
      const progress = vi.fn();
      const promise = aggRequest<Extract<AggResponse, { type: 'cluster:done' }>>(
        { requestId: 0, type: 'cluster', ids: ['a'], edges: [] },
        undefined,
        { onProgress: progress },
      );

      const worker = StubWorker.instances[0];
      const reqId = worker.posted[0].message.requestId;

      worker.emitMessage({
        type: 'semantic:progress',
        requestId: reqId,
        processed: 1,
        total: 2,
        note: 'comparing',
      });
      expect(progress).toHaveBeenCalledWith({
        type: 'semantic:progress',
        requestId: reqId,
        processed: 1,
        total: 2,
        note: 'comparing',
      });

      worker.emitMessage({ type: 'cluster:done', requestId: reqId, clusters: { a: 0 } });
      await expect(promise).resolves.toEqual({
        type: 'cluster:done',
        requestId: reqId,
        clusters: { a: 0 },
      });
    });

    it('rejects when the worker returns an error response', async () => {
      const promise = aggRequest({ requestId: 0, type: 'cluster', ids: ['a'], edges: [] });
      const worker = StubWorker.instances[0];
      const reqId = worker.posted[0].message.requestId;

      worker.emitMessage({ type: 'error', requestId: reqId, message: 'boom' });
      await expect(promise).rejects.toThrow('boom');
    });

    it('discards the worker on crash and messageerror, then respawns on next request', async () => {
      const p1 = aggRequest({ requestId: 0, type: 'cluster', ids: ['a'], edges: [] });
      const w1 = StubWorker.instances[0];
      w1.emitError('worker died');
      await expect(p1).rejects.toThrow('worker died');
      expect(w1.terminated).toBe(true);

      const p2 = aggRequest({ requestId: 0, type: 'cluster', ids: ['b'], edges: [] });
      const w2 = StubWorker.instances[1];
      expect(w2).toBeDefined();
      w2.emitMessageError();
      await expect(p2).rejects.toThrow('aggregator worker message could not be decoded');
      expect(w2.terminated).toBe(true);

      const p3 = aggRequest({ requestId: 0, type: 'cluster', ids: ['c'], edges: [] });
      const w3 = StubWorker.instances[2];
      const reqId = w3.posted[0].message.requestId;
      w3.emitMessage({ type: 'cluster:done', requestId: reqId, clusters: { c: 0 } });
      await expect(p3).resolves.toMatchObject({ clusters: { c: 0 } });
    });

    it('discards the worker when a request times out', async () => {
      vi.useFakeTimers();
      const promise = aggRequest({ requestId: 0, type: 'cluster', ids: ['a'], edges: [] });
      const worker = StubWorker.instances[0];

      vi.advanceTimersByTime(AGG_BASE_TIMEOUT_MS + AGG_PER_DOC_TIMEOUT_MS + 1);
      await expect(promise).rejects.toThrow(/timed out/);
      expect(worker.terminated).toBe(true);
    });

    it('discards the worker when aborted mid-flight', async () => {
      const controller = new AbortController();
      const promise = aggRequest(
        { requestId: 0, type: 'cluster', ids: ['a'], edges: [] },
        undefined,
        { signal: controller.signal },
      );
      const worker = StubWorker.instances[0];
      controller.abort();

      await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
      expect(worker.terminated).toBe(true);
    });

    it('cleans up and rejects if postMessage throws synchronously', async () => {
      // Prime a worker instance first so we can configure throwOnPost on it
      const warmup = aggRequest({ requestId: 0, type: 'cluster', ids: ['a'], edges: [] });
      const worker = StubWorker.instances[0];
      worker.emitMessage({
        type: 'cluster:done',
        requestId: worker.posted[0].message.requestId,
        clusters: { a: 0 },
      });
      await warmup;

      worker.throwOnPost = new Error('clone failed');
      const controller = new AbortController();
      await expect(
        aggRequest({ requestId: 0, type: 'cluster', ids: ['b'], edges: [] }, undefined, {
          signal: controller.signal,
        }),
      ).rejects.toThrow('clone failed');
    });
  });
});
