import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DocNode, Edge } from '../model/types';
import { useGraphStore } from '../store/graphStore';
import { clearRuntimeStores, textStore } from '../store/runtimeStores';
import * as textHydration from '../store/textHydration';
import {
  audioAnalysisOwners,
  basename,
  bumpCorpusEpoch,
  computeCorpusHash,
  consumeIngestReuse,
  documentNodes,
  getCorpusEpoch,
  hydrateCorpusTexts,
  incrementIngestReused,
  makeSummary,
  ownsAudioAnalysis,
  parentDir,
  resetIngestReuse,
  setIngestReuseTotal,
  settleMutationProgress,
  toLinkInput,
} from './coordinatorState';

function docNode(id: string, kind: DocNode['kind'] = 'document'): DocNode {
  return {
    id,
    kind,
    title: id,
    fileType: 'md',
    summary: '',
    topics: [],
    entities: [],
    keywords: [],
    wordCount: 1,
    cluster: 0,
    degree: 0,
    status: 'ok',
  };
}

describe('coordinatorState', () => {
  beforeEach(() => {
    useGraphStore.getState().reset();
    clearRuntimeStores();
    audioAnalysisOwners.clear();
    resetIngestReuse();
  });

  describe('path and text helpers', () => {
    it('extracts basenames for POSIX, Windows, and bare paths', () => {
      expect(basename('folder/sub/note.md')).toBe('note.md');
      expect(basename('folder\\sub\\note.md')).toBe('note.md');
      expect(basename('note.md')).toBe('note.md');
      expect(basename('folder/')).toBe('');
    });

    it('extracts parent directories or undefined for top-level/missing paths', () => {
      expect(parentDir('a/b/c.md')).toBe('a/b');
      expect(parentDir('a\\b\\c.md')).toBe('a/b');
      expect(parentDir('c.md')).toBeUndefined();
      expect(parentDir('/c.md')).toBeUndefined();
      expect(parentDir(undefined)).toBeUndefined();
    });

    it('collapses whitespace and truncates long summaries at 200 chars', () => {
      expect(makeSummary('  hello \n\t  world  ')).toBe('hello world');
      const exact200 = 'a'.repeat(200);
      expect(makeSummary(exact200)).toBe(exact200);
      const longText = `${'word '.repeat(50)}`;
      const summary = makeSummary(longText);
      expect(summary.endsWith('…')).toBe(true);
      expect(summary.length).toBeLessThanOrEqual(201);
      expect(summary.endsWith(' …')).toBe(false);
    });

    it('maps edges to layout link inputs', () => {
      const edges: Edge[] = [
        { id: 'e1', source: 'a', target: 'b', kind: 'semantic', weight: 0.75, evidence: [] },
      ];
      expect(toLinkInput(edges)).toEqual([{ source: 'a', target: 'b', weight: 0.75 }]);
    });
  });

  describe('corpus hash and document filtering', () => {
    it('filters out topic nodes and produces an order-independent corpus hash', async () => {
      useGraphStore.getState().addNodes([
        docNode('doc-b'),
        docNode('topic-1', 'topic'),
        docNode('doc-a'),
      ]);
      expect(documentNodes().map((n) => n.id)).toEqual(['doc-b', 'doc-a']);
      const hash1 = await computeCorpusHash();

      useGraphStore.getState().reset();
      useGraphStore.getState().addNodes([docNode('doc-a'), docNode('doc-b')]);
      const hash2 = await computeCorpusHash();

      expect(hash1).toBe(hash2);
      expect(hash1).toMatch(/^[0-9a-f]{64}$/);
    });
  });

  describe('settleMutationProgress', () => {
    it('clears model progress and settles to idle when empty or ready when docs exist', () => {
      useGraphStore.getState().setPhase('embedding');
      useGraphStore.getState().setModelProgress({
        kind: 'embedding-model',
        loaded: 1,
        total: 2,
        note: 'loading',
      });
      settleMutationProgress();
      expect(useGraphStore.getState().modelProgress).toBeNull();
      expect(useGraphStore.getState().phase).toBe('idle');

      useGraphStore.getState().addNodes([docNode('doc-1')]);
      useGraphStore.getState().setPhase('linking');
      settleMutationProgress();
      expect(useGraphStore.getState().phase).toBe('ready');
    });
  });

  describe('hydrateCorpusTexts', () => {
    it('succeeds when all readable docs are present in textStore', async () => {
      const spy = vi.spyOn(textHydration, 'getDocTexts').mockResolvedValue(new Map());
      textStore.set('doc-1', 'body');
      await expect(hydrateCorpusTexts(['doc-1'])).resolves.toBeUndefined();
      spy.mockRestore();
    });

    it('throws when a persisted doc is still missing from textStore after hydration', async () => {
      const getSpy = vi.spyOn(textHydration, 'getDocTexts').mockResolvedValue(new Map());
      const syncSpy = vi.spyOn(textHydration, 'hasDocTextSync').mockReturnValue(true);

      await expect(hydrateCorpusTexts(['missing-1'])).rejects.toThrow(
        'Failed to rehydrate full text for 1 document.',
      );
      await expect(hydrateCorpusTexts(['missing-1', 'missing-2'])).rejects.toThrow(
        'Failed to rehydrate full text for 2 documents.',
      );

      getSpy.mockRestore();
      syncSpy.mockRestore();
    });
  });

  describe('audio analysis ownership and ingest reuse counters', () => {
    it('invalidates audio ownership on epoch bump or owner replacement', () => {
      const epoch = getCorpusEpoch();
      const owner1 = Symbol('owner1');
      audioAnalysisOwners.set('track-1', owner1);
      expect(ownsAudioAnalysis('track-1', owner1, epoch)).toBe(true);

      const owner2 = Symbol('owner2');
      audioAnalysisOwners.set('track-1', owner2);
      expect(ownsAudioAnalysis('track-1', owner1, epoch)).toBe(false);
      expect(ownsAudioAnalysis('track-1', owner2, epoch)).toBe(true);

      bumpCorpusEpoch();
      expect(ownsAudioAnalysis('track-1', owner2, epoch)).toBe(false);
    });

    it('tracks and consumes ingest reuse counts', () => {
      setIngestReuseTotal(3);
      incrementIngestReused();
      incrementIngestReused();
      expect(consumeIngestReuse()).toEqual({ reused: 2, total: 3 });
      expect(consumeIngestReuse()).toEqual({ reused: 0, total: 0 });
    });
  });
});
