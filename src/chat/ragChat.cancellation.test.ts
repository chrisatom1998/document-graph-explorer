import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DocNode } from '../model/types';

const coordinator = vi.hoisted(() => ({
  embedQuery: vi.fn<(query: string, signal?: AbortSignal) => Promise<Float32Array>>(),
}));

vi.mock('../pipeline/coordinator', () => coordinator);

import {
  cancelChat,
  clearActiveChatAbort,
  isActiveChatAbort,
  setActiveChatAbort,
} from './chatCancellation';
import { sendChatMessage } from './ragChat';
import { retrieveCorpus } from '../search/retrieval';
import { useChatStore } from '../store/chatStore';
import { useGraphStore } from '../store/graphStore';
import { chunkStore, docVectorStore, textStore } from '../store/runtimeStores';
import { useSettingsStore } from '../store/settingsStore';

function doc(id: string, title: string): DocNode {
  return {
    id,
    kind: 'document',
    title,
    fileType: 'txt',
    summary: '',
    topics: [],
    entities: [],
    keywords: [],
    wordCount: 10,
    cluster: 0,
    degree: 0,
    status: 'ok',
  };
}

describe('chatCancellation helpers', () => {
  it('aborts any prior active controller before replacing it and tracks active ownership', () => {
    const first = new AbortController();
    const second = new AbortController();

    setActiveChatAbort(first);
    expect(isActiveChatAbort(first)).toBe(true);
    expect(first.signal.aborted).toBe(false);

    setActiveChatAbort(second);
    expect(first.signal.aborted).toBe(true);
    expect(isActiveChatAbort(first)).toBe(false);
    expect(isActiveChatAbort(second)).toBe(true);

    // Clearing the superseded controller must not disturb the current one.
    clearActiveChatAbort(first);
    expect(isActiveChatAbort(second)).toBe(true);

    clearActiveChatAbort(second);
    expect(isActiveChatAbort(second)).toBe(false);
  });
});

describe('RAG chat cancellation during retrieval and overlapping streams', () => {
  beforeEach(() => {
    useChatStore.getState().clearMessages();
    useChatStore.getState().setIsStreaming(false);
    textStore.clear();
    chunkStore.clear();
    docVectorStore.clear();
    useSettingsStore.getState().setOfflineMode(false);
    useSettingsStore.getState().setChatProvider('local');
    useSettingsStore.getState().setOpenRouterKey('');
    useGraphStore.setState({ nodes: [doc('doc-a', 'Rate Limits')] });
    textStore.set('doc-a', 'API rate limits cap requests at 100 per minute.');
    docVectorStore.set('doc-a', new Float32Array([1, 0, 0, 0]));
    coordinator.embedQuery.mockReset();
  });

  afterEach(() => {
    cancelChat();
    vi.restoreAllMocks();
    useChatStore.getState().setIsStreaming(false);
    useSettingsStore.getState().setChatProvider('local');
    useSettingsStore.getState().setOpenRouterKey('');
  });

  it('bails out without writing a local answer when Stop is pressed during retrieval', async () => {
    let resolveEmbed!: (v: Float32Array) => void;
    coordinator.embedQuery.mockImplementationOnce(
      () => new Promise<Float32Array>((resolve) => { resolveEmbed = resolve; }),
    );

    const sending = sendChatMessage('What are the API rate limits?');
    await vi.waitFor(() => expect(coordinator.embedQuery).toHaveBeenCalledOnce());
    expect(useChatStore.getState().isStreaming).toBe(true);

    cancelChat();
    await sending;

    // Resolving the orphaned embedQuery afterwards must have no effect.
    resolveEmbed(new Float32Array([1, 0, 0, 0]));
    await Promise.resolve();

    const answer = useChatStore.getState().messages.at(-1);
    expect(answer?.role).toBe('assistant');
    expect(answer?.text).toBe('Stopped.');
    expect(answer?.sources).toBeUndefined();
    expect(useChatStore.getState().isStreaming).toBe(false);
  });

  it('bails out without writing an empty-hits answer when Stop is pressed during cloud retrieval', async () => {
    useSettingsStore.getState().setChatProvider('openrouter');
    useSettingsStore.getState().setOpenRouterKey('test-key');
    coordinator.embedQuery.mockImplementationOnce(() => new Promise<Float32Array>(() => {}));
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    const sending = sendChatMessage('Completely unrelated query?');
    await vi.waitFor(() => expect(coordinator.embedQuery).toHaveBeenCalledOnce());

    cancelChat();
    await sending;

    const answer = useChatStore.getState().messages.at(-1);
    expect(answer?.text).toBe('Stopped.');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(useChatStore.getState().isStreaming).toBe(false);
  });

  it('does not let a cancelled prior stream clear isStreaming for a newer corpus-switch stream', async () => {
    let resolveFirstEmbed!: (v: Float32Array) => void;
    let resolveSecondEmbed!: (v: Float32Array) => void;
    coordinator.embedQuery
      .mockImplementationOnce(() => new Promise<Float32Array>((resolve) => { resolveFirstEmbed = resolve; }))
      .mockImplementationOnce(() => new Promise<Float32Array>((resolve) => { resolveSecondEmbed = resolve; }));

    // Start Stream A in Corpus A (blocked on embedQuery)
    const streamA = sendChatMessage('Corpus A rate limits');
    await vi.waitFor(() => expect(coordinator.embedQuery).toHaveBeenCalledTimes(1));
    expect(useChatStore.getState().isStreaming).toBe(true);

    // Simulate corpus switch: cancelChat + clearMessages + swap graph, then start Stream B
    cancelChat();
    useChatStore.getState().clearMessages();
    useGraphStore.setState({ nodes: [doc('doc-b', 'Deployment Guide')] });
    textStore.set('doc-b', 'Deployments roll out in canary stages.');
    docVectorStore.set('doc-b', new Float32Array([0, 1, 0, 0]));

    const streamB = sendChatMessage('How do deployments roll out?');
    await vi.waitFor(() => expect(coordinator.embedQuery).toHaveBeenCalledTimes(2));

    // Wait for Stream A to finish unwinding; Stream B must remain streaming!
    await streamA;
    resolveFirstEmbed(new Float32Array([1, 0, 0, 0]));
    await Promise.resolve();
    expect(useChatStore.getState().isStreaming).toBe(true);

    // Now let Stream B complete cleanly.
    resolveSecondEmbed(new Float32Array([0, 1, 0, 0]));
    await streamB;
    expect(useChatStore.getState().isStreaming).toBe(false);
    const answerB = useChatStore.getState().messages.at(-1);
    expect(answerB?.text).toContain('canary stages');
  });

  it('aborts an overlapping request in the same corpus without clearing the newer stream', async () => {
    let resolveSecondEmbed!: (v: Float32Array) => void;
    coordinator.embedQuery
      .mockImplementationOnce(() => new Promise<Float32Array>(() => {}))
      .mockImplementationOnce(() => new Promise<Float32Array>((resolve) => { resolveSecondEmbed = resolve; }));

    const first = sendChatMessage('First question about rate limits');
    await vi.waitFor(() => expect(coordinator.embedQuery).toHaveBeenCalledTimes(1));

    // Starting a second request without calling cancelChat manually must abort the first.
    const second = sendChatMessage('Second question about rate limits');
    await vi.waitFor(() => expect(coordinator.embedQuery).toHaveBeenCalledTimes(2));

    await first;
    expect(useChatStore.getState().isStreaming).toBe(true);

    resolveSecondEmbed(new Float32Array([1, 0, 0, 0]));
    await second;
    expect(useChatStore.getState().isStreaming).toBe(false);
  });

  it('propagates AbortError from retrieveCorpus instead of degrading to lexical results', async () => {
    const controller = new AbortController();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const embed = vi.fn(() => new Promise<Float32Array>(() => {}));

    const pending = retrieveCorpus(
      'rate limits',
      { signal: controller.signal },
      {
        nodes: [doc('doc-a', 'Rate Limits')],
        chunks: new Map(),
        docVectors: new Map([['doc-a', new Float32Array([1, 0, 0, 0])]]),
        texts: new Map([['doc-a', 'API rate limits cap requests at 100 per minute.']]),
        embedQuery: embed,
      },
    );

    await vi.waitFor(() => expect(embed).toHaveBeenCalledOnce());
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(warnSpy).not.toHaveBeenCalled();
  });
});
