import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DocNode } from '../model/types';
import { useUiStore } from '../store/uiStore';

const dbMock = vi.hoisted(() => ({
  getDb: vi.fn(),
}));

vi.mock('./db', () => ({ getDb: dbMock.getDb }));

import {
  _resetPersistenceHealthForTests,
  clearAllCaches,
  clearEmbeddingsCache,
  clearOriginalsCache,
  isPersistenceHealthy,
  reportPersistenceUnavailable,
  saveDocsToCache,
  type CachedDoc,
} from './cache';
import type { DocumentRecord } from './db';

function mkNode(id: string): DocNode {
  return {
    id,
    kind: 'document',
    title: id,
    fileType: 'md',
    topics: [],
    entities: [],
    keywords: [],
    wordCount: 10,
    cluster: 0,
    degree: 0,
    status: 'ok',
  };
}

function docInput(id: string, text = 'body'): CachedDoc {
  return {
    node: mkNode(id),
    text,
    chunkTexts: [text],
    chunkVectors: null,
    docVector: null,
    mdLinkTargets: [],
    docLinks: [],
  };
}

const documents = new Map<string, DocumentRecord>();

function fakeDb() {
  return {
    clear: vi.fn().mockResolvedValue(undefined),
    transaction: () => ({
      objectStore: (name: string) => ({
        get: async (key: string) => (name === 'documents' ? documents.get(key) : undefined),
        put: async (rec: DocumentRecord) => {
          if (name === 'documents') documents.set(rec.hash, rec);
          return rec.hash;
        },
        clear: vi.fn().mockResolvedValue(undefined),
      }),
      done: Promise.resolve(),
    }),
  };
}

beforeEach(() => {
  documents.clear();
  _resetPersistenceHealthForTests();
  useUiStore.setState({ toasts: [] });
  dbMock.getDb.mockResolvedValue(fakeDb());
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('persistence health recovery (decoupled from warnedOnce)', () => {
  it('recovers isPersistenceHealthy() after clearAllCaches(), clearOriginalsCache(), clearEmbeddingsCache(), and saveDocsToCache()', async () => {
    expect(isPersistenceHealthy()).toBe(true);

    // 1. Degrade on error and recover via clearAllCaches()
    reportPersistenceUnavailable(new DOMException('full', 'QuotaExceededError'));
    expect(isPersistenceHealthy()).toBe(false);
    expect(useUiStore.getState().toasts).toHaveLength(1);

    await expect(clearAllCaches()).resolves.toBe(true);
    expect(isPersistenceHealthy()).toBe(true);

    // 2. Degrade again: health flips false again, while one-time toast stays throttled
    reportPersistenceUnavailable(new DOMException('full again', 'QuotaExceededError'));
    expect(isPersistenceHealthy()).toBe(false);
    expect(useUiStore.getState().toasts).toHaveLength(1);

    await expect(clearOriginalsCache()).resolves.toBe(true);
    expect(isPersistenceHealthy()).toBe(true);

    // 3. Degrade and recover via clearEmbeddingsCache()
    reportPersistenceUnavailable(new Error('transient'));
    expect(isPersistenceHealthy()).toBe(false);

    await expect(clearEmbeddingsCache()).resolves.toBe(true);
    expect(isPersistenceHealthy()).toBe(true);

    // 4. Degrade via failed saveDocsToCache and recover via successful saveDocsToCache
    dbMock.getDb.mockRejectedValueOnce(new DOMException('full', 'QuotaExceededError'));
    await expect(saveDocsToCache([docInput('a')])).resolves.toBe(false);
    expect(isPersistenceHealthy()).toBe(false);

    // Empty write does not touch IndexedDB and must not claim recovery
    await expect(saveDocsToCache([])).resolves.toBe(true);
    expect(isPersistenceHealthy()).toBe(false);

    // Non-empty committed write restores persistence health
    await expect(saveDocsToCache([docInput('a')])).resolves.toBe(true);
    expect(isPersistenceHealthy()).toBe(true);
  });
});

describe('saveDocsToCache AbortSignal & onChunkSaved', () => {
  it('aborts immediately when signal is already aborted without degrading health', async () => {
    const controller = new AbortController();
    controller.abort();
    const onChunkSaved = vi.fn();

    await expect(
      saveDocsToCache([docInput('a')], { signal: controller.signal, onChunkSaved }),
    ).resolves.toBe(false);

    expect(documents.size).toBe(0);
    expect(onChunkSaved).not.toHaveBeenCalled();
    expect(isPersistenceHealthy()).toBe(true);
  });

  it('aborts cleanly between 100-doc chunks, reports saved chunks, and keeps persistence healthy', async () => {
    const docs = Array.from({ length: 250 }, (_, i) => docInput(`doc-${i}`));
    const controller = new AbortController();
    const savedChunks: string[][] = [];

    const result = await saveDocsToCache(docs, {
      signal: controller.signal,
      onChunkSaved: (ids) => {
        savedChunks.push(ids);
        // Abort right after chunk 1 commits
        if (savedChunks.length === 1) controller.abort();
      },
    });

    expect(result).toBe(false);
    expect(savedChunks).toHaveLength(1);
    expect(savedChunks[0]).toHaveLength(100);
    expect(documents.size).toBe(100);
    expect(documents.has('doc-0')).toBe(true);
    expect(documents.has('doc-100')).toBe(false);
    expect(isPersistenceHealthy()).toBe(true);
  });

  it('reports every chunk via onChunkSaved and returns true when completing normally', async () => {
    const docs = Array.from({ length: 120 }, (_, i) => docInput(`doc-${i}`));
    const savedChunks: string[][] = [];

    const result = await saveDocsToCache(docs, {
      onChunkSaved: (ids) => savedChunks.push(ids),
    });

    expect(result).toBe(true);
    expect(savedChunks.map((c) => c.length)).toEqual([100, 20]);
    expect(documents.size).toBe(120);
  });

  it('wakes immediately when aborted while waiting for requestIdleCallback between chunks', async () => {
    const cancelIdle = vi.fn();
    let idleCalls = 0;
    const requestIdle = vi.fn((cb: () => void) => {
      idleCalls += 1;
      // Let chunk 1 run, then hang chunk 2's idle wait until aborted.
      if (idleCalls === 1) queueMicrotask(cb);
      return idleCalls;
    });
    vi.stubGlobal('requestIdleCallback', requestIdle);
    vi.stubGlobal('cancelIdleCallback', cancelIdle);

    try {
      const docs = Array.from({ length: 150 }, (_, i) => docInput(`doc-${i}`));
      const controller = new AbortController();
      const savedChunks: string[][] = [];

      const pending = saveDocsToCache(docs, {
        signal: controller.signal,
        onChunkSaved: (ids) => {
          savedChunks.push(ids);
          // Let chunk 2 enter requestIdleCallback, then abort.
          queueMicrotask(() => controller.abort());
        },
      });

      await expect(pending).resolves.toBe(false);
      expect(savedChunks).toHaveLength(1);
      expect(cancelIdle).toHaveBeenCalledWith(2);
      expect(documents.size).toBe(100);
      expect(isPersistenceHealthy()).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
