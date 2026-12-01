import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GraphExport } from '../model/types';
import { useChatStore, type ChatMessage } from '../store/chatStore';
import { useCorpusStore } from '../store/corpusStore';
import { useGraphStore } from '../store/graphStore';
import { clearRuntimeStores } from '../store/runtimeStores';
import { enqueueRun } from '../pipeline/runQueue';

const storage = vi.hoisted(() => new Map<string, Map<string, unknown>>());
const hydrateHook = vi.hoisted(() => ({
  delayMs: 0,
}));

vi.mock('./db', () => {
  const table = (name: string) => {
    if (!storage.has(name)) storage.set(name, new Map());
    return storage.get(name)!;
  };
  const get = async (name: string, key: string) => structuredClone(table(name).get(key));
  const put = async (name: string, value: unknown, key?: string) => {
    const record = value as Record<string, unknown>;
    table(name).set(key ?? String(record.id ?? record.hash ?? record.corpusHash), structuredClone(value));
  };
  const getAll = async (name: string) => structuredClone([...table(name).values()]);
  const remove = async (name: string, key: string) => {
    table(name).delete(key);
  };
  return {
    getDb: async () => ({
      get,
      put,
      getAll,
      delete: remove,
      transaction: () => ({
        done: Promise.resolve(),
        objectStore: (name: string) => ({
          get: (key: string) => get(name, key),
          put: (value: unknown, key?: string) => put(name, value, key),
          getAll: () => getAll(name),
          delete: (key: string) => remove(name, key),
        }),
      }),
    }),
  };
});

vi.mock('../ingest/folderWatcher', () => ({
  suspendFolderWatcher: vi.fn().mockResolvedValue(undefined),
  bindFolderWatcherToActiveCorpus: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../pipeline/coordinatorLazy', () => ({
  resetCorpus: () => {
    useGraphStore.getState().reset();
    clearRuntimeStores();
    useChatStore.getState().clearMessages();
  },
}));

vi.mock('./session', () => ({
  hydrateFromRecord: vi.fn(async (exportData: GraphExport, _positions: unknown, corpusHash: string | null) => {
    if (hydrateHook.delayMs > 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, hydrateHook.delayMs));
    }
    const g = useGraphStore.getState();
    g.addNodes(exportData.nodes);
    g.setEdges(exportData.edges);
    if (corpusHash) g.setCorpusHash(corpusHash);
    g.setPhase('ready');
    return true;
  }),
}));

import { deleteCorpusById } from './corpusActions';
import { loadChatHistory, saveChatHistory } from './chatHistory';
import { _resetChatHistorySyncForTests, initChatHistorySync } from './chatHistorySync';

function makeGraph(title: string): GraphExport {
  return {
    version: 1,
    createdAt: '2026-10-07T12:00:00.000Z',
    generator: 'knowledge-nebula',
    includeEmbeddings: false,
    nodes: [
      {
        id: title,
        title,
        kind: 'document',
        fileType: 'txt',
        topics: [],
        entities: [],
        keywords: [],
        wordCount: 1,
        cluster: 0,
        degree: 0,
        status: 'ok',
      },
    ],
    edges: [],
    clusterNames: {},
  };
}

function seedTwoCorpora(options: { bExportData: GraphExport | null }) {
  const graphA = makeGraph('Doc A');
  storage.set(
    'corpora',
    new Map([
      [
        'corpus-a',
        {
          id: 'corpus-a',
          name: 'Corpus A',
          createdAt: 1,
          updatedAt: 20,
          corpusHash: 'hash-a',
          docHashes: ['Doc A'],
          exportData: graphA,
          positions: {},
        },
      ],
      [
        'corpus-b',
        {
          id: 'corpus-b',
          name: 'Corpus B',
          createdAt: 1,
          updatedAt: 10,
          corpusHash: options.bExportData ? 'hash-b' : null,
          docHashes: options.bExportData ? ['Doc B'] : [],
          exportData: options.bExportData,
          positions: {},
        },
      ],
    ]),
  );
  storage.set('settings', new Map([['lastCorpusId', 'corpus-a']]));
  useCorpusStore.getState().setLocalState(
    [
      { id: 'corpus-a', name: 'Corpus A', updatedAt: 20, documentCount: 1, watching: false },
      {
        id: 'corpus-b',
        name: 'Corpus B',
        updatedAt: 10,
        documentCount: options.bExportData ? 1 : 0,
        watching: false,
      },
    ],
    'corpus-a',
  );
  useGraphStore.getState().addNodes(graphA.nodes);
  useGraphStore.getState().setCorpusHash('hash-a');
  useGraphStore.getState().setPhase('ready');
}

const corpusBTranscript: ChatMessage[] = [
  { id: 'chat-1', role: 'user', text: 'Important question in B', timestamp: 100 },
  { id: 'chat-2', role: 'assistant', text: 'Important answer in B', timestamp: 101 },
];

beforeEach(() => {
  vi.useFakeTimers();
  storage.clear();
  hydrateHook.delayMs = 0;
  useCorpusStore.getState().reset();
  useGraphStore.getState().reset();
  useChatStore.setState({ messages: [], isStreaming: false });
  clearRuntimeStores();
});

afterEach(async () => {
  _resetChatHistorySyncForTests();
  await enqueueRun(async () => undefined);
  useCorpusStore.getState().reset();
  useGraphStore.getState().reset();
  useChatStore.setState({ messages: [], isStreaming: false });
  clearRuntimeStores();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('deleteCorpusById chat transcript safety', () => {
  it('preserves surviving Corpus B chat transcript when deleting active Corpus A even if hydration is slow (>350ms)', async () => {
    seedTwoCorpora({ bExportData: makeGraph('Doc B') });
    await saveChatHistory('corpus-a', [
      { id: 'chat-10', role: 'user', text: 'Corpus A turn', timestamp: 50 },
    ]);
    await saveChatHistory('corpus-b', corpusBTranscript);
    hydrateHook.delayMs = 600; // slower than chatHistorySync's 350ms debounce

    initChatHistorySync();
    await vi.advanceTimersByTimeAsync(0);

    // Queue a fresh debounced save on A right before deleting A.
    useChatStore.getState().addMessage({ role: 'user', text: 'Pending turn on A' });

    const deleting = deleteCorpusById('corpus-a');
    // Advance past the 350ms debounce while hydrateFromRecord is still pending,
    // then let hydration finish and settle.
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(deleting).resolves.toBe(true);
    await vi.advanceTimersByTimeAsync(500);

    expect(useCorpusStore.getState().activeCorpusId).toBe('corpus-b');
    expect(useCorpusStore.getState().switching).toBe(false);
    // Corpus B's saved chat must still be intact in IndexedDB AND hydrated into the store.
    expect(await loadChatHistory('corpus-b')).toEqual(corpusBTranscript);
    expect(useChatStore.getState().messages).toEqual(corpusBTranscript);
    // Corpus A's chat must stay deleted (never resurrected by its pending debounce timer).
    expect(await loadChatHistory('corpus-a')).toEqual([]);
    expect(storage.get('chats')?.has('corpus-a')).toBe(false);
  });

  it('preserves surviving empty Corpus B chat transcript when deleting active Corpus A', async () => {
    seedTwoCorpora({ bExportData: null });
    await saveChatHistory('corpus-b', corpusBTranscript);

    initChatHistorySync();
    await vi.advanceTimersByTimeAsync(0);

    useChatStore.getState().addMessage({ role: 'user', text: 'Pending turn on A' });

    const deleting = deleteCorpusById('corpus-a');
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(deleting).resolves.toBe(true);

    expect(useCorpusStore.getState().activeCorpusId).toBe('corpus-b');
    expect(useCorpusStore.getState().switching).toBe(false);
    expect(await loadChatHistory('corpus-b')).toEqual(corpusBTranscript);
    expect(storage.get('chats')?.has('corpus-a')).toBe(false);
  });

  it('does not cancel active Corpus A pending chat save when deleting inactive Corpus B', async () => {
    seedTwoCorpora({ bExportData: makeGraph('Doc B') });
    await saveChatHistory('corpus-b', corpusBTranscript);

    initChatHistorySync();
    await vi.advanceTimersByTimeAsync(0);

    useChatStore.getState().addMessage({ role: 'user', text: 'Keep this message in A' });

    await expect(deleteCorpusById('corpus-b')).resolves.toBe(true);
    await vi.advanceTimersByTimeAsync(500);

    expect(await loadChatHistory('corpus-b')).toEqual([]);
    expect(await loadChatHistory('corpus-a')).toEqual([
      expect.objectContaining({ role: 'user', text: 'Keep this message in A' }),
    ]);
  });
});
