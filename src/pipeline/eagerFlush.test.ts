import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DocNode } from '../model/types';
import { useGraphStore } from '../store/graphStore';
import { clearRuntimeStores, dirtyDocIds, markDocsDirty, textStore } from '../store/runtimeStores';
import { bumpCorpusEpoch } from './coordinatorState';
import {
  abortEagerFlush,
  cancelAndAwaitEagerFlush,
  cleanUnchangedEagerFlushedDocs,
  startEagerFlush,
} from './eagerFlush';

const cacheMock = vi.hoisted(() => ({
  saveDocsToCache: vi.fn(),
}));

vi.mock('../persistence/cache', () => ({
  saveDocsToCache: cacheMock.saveDocsToCache,
}));

function makeDoc(id: string, cluster = -1): DocNode {
  return {
    id,
    kind: 'document',
    title: id,
    fileType: 'md',
    summary: '',
    topics: [],
    entities: [],
    keywords: [],
    wordCount: 5,
    cluster,
    degree: 0,
    status: 'ok',
  };
}

describe('eagerFlush', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useGraphStore.getState().reset();
    clearRuntimeStores();
  });

  afterEach(async () => {
    await cancelAndAwaitEagerFlush();
  });

  it('is a no-op when docIds is empty or no ids exist in the store', async () => {
    await startEagerFlush([]);
    await startEagerFlush(['non-existent']);
    expect(cacheMock.saveDocsToCache).not.toHaveBeenCalled();
  });

  it('cleans unchanged committed docs while keeping patched docs dirty', async () => {
    const docA = makeDoc('doc-a');
    const docB = makeDoc('doc-b');
    useGraphStore.getState().addNodes([docA, docB]);
    textStore.set('doc-a', 'alpha');
    textStore.set('doc-b', 'beta');
    markDocsDirty(['doc-a', 'doc-b']);

    cacheMock.saveDocsToCache.mockImplementationOnce(
      async (_docs: unknown, opts?: { onChunkSaved?: (ids: string[]) => void }) => {
        opts?.onChunkSaved?.(['doc-a', 'doc-b']);
        return true;
      },
    );

    await startEagerFlush(['doc-a', 'doc-b']);
    await cancelAndAwaitEagerFlush(true);

    // Mutate doc-b in the store (as clustering does) so its node reference changes.
    useGraphStore.getState().patchNodes(new Map([['doc-b', { cluster: 2 }]]));

    cleanUnchangedEagerFlushedDocs();

    // doc-a was untouched since flush -> cleaned; doc-b changed -> stays dirty.
    expect(dirtyDocIds.has('doc-a')).toBe(false);
    expect(dirtyDocIds.has('doc-b')).toBe(true);
  });

  it('aborts an in-flight flush and drops cleanup when abortEagerFlush is called', async () => {
    const doc = makeDoc('doc-abort');
    useGraphStore.getState().addNodes([doc]);
    markDocsDirty(['doc-abort']);

    let capturedSignal: AbortSignal | undefined;
    let resolveSave!: (saved: boolean) => void;
    cacheMock.saveDocsToCache.mockImplementationOnce(
      (_docs: unknown, opts?: { signal?: AbortSignal; onChunkSaved?: (ids: string[]) => void }) => {
        capturedSignal = opts?.signal;
        return new Promise<boolean>((resolve) => {
          resolveSave = resolve;
        });
      },
    );

    await startEagerFlush(['doc-abort']);
    expect(capturedSignal?.aborted).toBe(false);

    abortEagerFlush();
    expect(capturedSignal?.aborted).toBe(true);

    resolveSave(false);
    await cancelAndAwaitEagerFlush();
    cleanUnchangedEagerFlushedDocs();
    expect(dirtyDocIds.has('doc-abort')).toBe(true);
  });

  it('ignores stale commits after corpus epoch advances', async () => {
    const doc = makeDoc('doc-epoch');
    useGraphStore.getState().addNodes([doc]);
    markDocsDirty(['doc-epoch']);

    let onChunkSaved: ((ids: string[]) => void) | undefined;
    cacheMock.saveDocsToCache.mockImplementationOnce(
      async (_docs: unknown, opts?: { onChunkSaved?: (ids: string[]) => void }) => {
        onChunkSaved = opts?.onChunkSaved;
        return true;
      },
    );

    await startEagerFlush(['doc-epoch']);
    bumpCorpusEpoch();
    onChunkSaved?.(['doc-epoch']);
    await cancelAndAwaitEagerFlush(true);
    cleanUnchangedEagerFlushedDocs();

    expect(dirtyDocIds.has('doc-epoch')).toBe(true);
  });
});
