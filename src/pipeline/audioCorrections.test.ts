import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createRecognition } from '../audio/recognition';
import { SOUND_TAG_FIX_LIMIT } from '../audio/soundTagFixes';
import type { DocNode } from '../model/types';
import { useCorpusStore } from '../store/corpusStore';
import { useGraphStore } from '../store/graphStore';
import { clearRuntimeStores, dirtyDocIds } from '../store/runtimeStores';
import {
  setAudioDjTags,
  setAudioInstruments,
  setAudioReview,
  setAudioTagFix,
} from './audioCorrections';

const saveMock = vi.hoisted(() => ({
  saveAudioGraph: vi.fn(async () => 'saved-ok'),
}));

const audioPipelineMock = vi.hoisted(() => ({
  refreshMusicEdges: vi.fn(async (_nodes: unknown, edges: unknown) => edges),
}));

const layoutMock = vi.hoisted(() => ({
  layoutSetLinks: vi.fn(),
  layoutReheat: vi.fn(),
}));

vi.mock('../audio/saveAudioGraph', () => saveMock);
vi.mock('./audioPipeline', () => audioPipelineMock);
vi.mock('../layout/layoutBridge', () => layoutMock);

function makeAudioNode(id: string, overrides?: Partial<DocNode['audio']>): DocNode {
  return {
    id,
    kind: 'document',
    title: 'Loop',
    fileType: 'audio',
    summary: '',
    topics: [],
    entities: [],
    keywords: [],
    wordCount: 0,
    cluster: 0,
    degree: 0,
    status: 'ok',
    audio: {
      version: 2,
      analyzedSeconds: 12,
      durationSeconds: 12,
      instruments: [],
      notes: [],
      recognition: createRecognition(12, 'full'),
      ...overrides,
    },
  };
}

describe('audioCorrections', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useGraphStore.getState().reset();
    useGraphStore.getState().setPhase('ready');
    clearRuntimeStores();
    useCorpusStore.setState({ mode: 'local' });
  });

  describe('setAudioTagFix', () => {
    it('rejects when graph phase is not ready', async () => {
      useGraphStore.getState().setPhase('parsing');
      await expect(
        setAudioTagFix('a1', { dimension: 'source', label: 'drums', action: 'remove' }),
      ).rejects.toThrow('Wait for file processing to finish.');
    });

    it('rejects when the target track is missing or not an analyzed audio node', async () => {
      await expect(
        setAudioTagFix('missing', { dimension: 'source', label: 'drums', action: 'remove' }),
      ).rejects.toThrow('No analyzed audio track is available to correct.');
    });

    it('rejects invalid sound tag fix payloads', async () => {
      useGraphStore.getState().addNodes([makeAudioNode('a1')]);
      await expect(
        setAudioTagFix('a1', { dimension: 'source', label: 'not-a-real-tag', action: 'remove' }),
      ).rejects.toThrow('Unsupported sound tag.');
    });

    it('enforces SOUND_TAG_FIX_LIMIT on fix history', async () => {
      const fullHistory = Array.from({ length: SOUND_TAG_FIX_LIMIT }, () => ({
        dimension: 'source' as const,
        label: 'drums',
        action: 'keep' as const,
        at: '2026-01-01T00:00:00.000Z',
      }));
      useGraphStore.getState().addNodes([makeAudioNode('a1', { soundTagFixes: fullHistory })]);
      await expect(
        setAudioTagFix('a1', { dimension: 'source', label: 'drums', action: 'remove' }),
      ).rejects.toThrow('Fix history limit reached');
    });

    it('appends a display-only tag fix, marks doc dirty, saves, and skips music edge refresh', async () => {
      useGraphStore.getState().addNodes([makeAudioNode('a1')]);
      const result = await setAudioTagFix('a1', {
        dimension: 'source',
        label: 'drums',
        action: 'replace',
        to: { dimension: 'source', label: 'bass' },
      });

      expect(result).toBe('saved-ok');
      const updated = useGraphStore.getState().nodes[0].audio?.soundTagFixes;
      expect(updated).toHaveLength(1);
      expect(updated?.[0]).toMatchObject({
        dimension: 'source',
        label: 'drums',
        action: 'replace',
        to: { dimension: 'source', label: 'bass' },
      });
      expect(dirtyDocIds.has('a1')).toBe(true);
      expect(saveMock.saveAudioGraph).toHaveBeenCalledTimes(1);
      expect(audioPipelineMock.refreshMusicEdges).not.toHaveBeenCalled();
    });
  });

  describe('setAudioInstruments guards', () => {
    it('rejects when not ready or when no analyzed audio tracks match', async () => {
      useGraphStore.getState().setPhase('linking');
      await expect(setAudioInstruments(['a1'], ['drums'])).rejects.toThrow(
        'Wait for file processing to finish, then try again.',
      );

      useGraphStore.getState().setPhase('ready');
      await expect(setAudioInstruments(['missing'], ['drums'])).rejects.toThrow(
        'No analyzed audio tracks are available to correct.',
      );
    });

    it('surfaces a friendly error if saveAudioGraph throws', async () => {
      useGraphStore.getState().addNodes([makeAudioNode('a1')]);
      saveMock.saveAudioGraph.mockRejectedValueOnce(new Error('disk full'));
      await expect(setAudioInstruments(['a1'], ['drums'])).rejects.toThrow(
        'Your correction is visible but could not be saved. Retry before closing.',
      );
    });
  });

  describe('setAudioReview guards', () => {
    it('rejects when not ready, missing recognition, unsupported label, or over 500 reviews', async () => {
      useGraphStore.getState().setPhase('parsing');
      await expect(setAudioReview('a1', 'drums', 'source', 'confirmed')).rejects.toThrow(
        'Wait for analysis to finish before reviewing.',
      );

      useGraphStore.getState().setPhase('ready');
      useGraphStore.getState().addNodes([makeAudioNode('a1', { recognition: undefined })]);
      await expect(setAudioReview('a1', 'drums', 'source', 'confirmed')).rejects.toThrow(
        'No recognition evidence is available.',
      );

      useGraphStore.getState().reset();
      useGraphStore.getState().setPhase('ready');
      useGraphStore.getState().addNodes([makeAudioNode('a2')]);
      await expect(setAudioReview('a2', 'not-a-real-label', 'source', 'confirmed')).rejects.toThrow(
        'Unsupported review label.',
      );

      const maxReviews = Array.from({ length: 500 }, () => ({
        labelId: 'drums',
        dimension: 'source' as const,
        decision: 'confirmed' as const,
        scope: 'track' as const,
        at: '2026-01-01T00:00:00.000Z',
        evidenceRunId: 'run-1',
      }));
      useGraphStore.getState().reset();
      useGraphStore.getState().setPhase('ready');
      useGraphStore.getState().addNodes([makeAudioNode('a3', { soundReviews: maxReviews })]);
      await expect(setAudioReview('a3', 'drums', 'source', 'confirmed')).rejects.toThrow(
        'Review history limit reached',
      );
    });
  });

  describe('setAudioDjTags guards', () => {
    it('rejects when not ready or when DJ corrections payload is invalid', async () => {
      useGraphStore.getState().setPhase('embedding');
      await expect(setAudioDjTags('a1', { source: [], production: [], character: [] })).rejects.toThrow(
        'Wait for file processing to finish.',
      );

      useGraphStore.getState().setPhase('ready');
      useGraphStore.getState().addNodes([makeAudioNode('a1')]);
      await expect(setAudioDjTags('a1', null as never)).rejects.toThrow('Invalid DJ corrections.');
    });
  });
});
