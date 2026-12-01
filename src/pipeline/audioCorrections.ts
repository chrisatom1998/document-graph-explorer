/**
 * User-initiated audio tag corrections, scoped recognition reviews, and
 * listener tag fixes. All mutations run inside the shared FIFO run queue,
 * preserve machine evidence, refresh music edges when needed, and persist
 * via saveAudioGraph.
 */

import { mergedDjLabel, sanitizeConfirmedDjTags, type ConfirmedDjTags } from '../audio/djTags';
import { INSTRUMENT_LABELS } from '../audio/instrumentLabels';
import { sanitizeSoundReviews, type SoundReview } from '../audio/recognition';
import { canonicalReviewLabel, latestSoundReview } from '../audio/soundReviewIdentity';
import {
  sanitizeSoundTagFixes,
  SOUND_TAG_FIX_LIMIT,
  type SoundTagFix,
} from '../audio/soundTagFixes';
import { layoutReheat, layoutSetLinks } from '../layout/layoutBridge';
import { useGraphStore } from '../store/graphStore';
import { markDocsDirty } from '../store/runtimeStores';
import { refreshMusicEdges } from './audioPipeline';
import { documentNodes, toLinkInput } from './coordinatorState';
import { enqueueRun } from './runQueue';

/** Save explicit corrections separately from model evidence and immediately refresh links. */
export function setAudioInstruments(
  ids: string[],
  labels?: string[],
): Promise<{ saved: boolean; count: number }> {
  const confirmed =
    labels === undefined
      ? undefined
      : [...new Set(labels.filter((label) => INSTRUMENT_LABELS.includes(label)))];
  return enqueueRun(async () => {
    const { saveAudioGraph } = await import('../audio/saveAudioGraph');
    const { useCorpusStore } = await import('../store/corpusStore');
    const state = useGraphStore.getState();
    if (state.phase !== 'ready') throw new Error('Wait for file processing to finish, then try again.');
    const targets = documentNodes().filter(
      (node) => ids.includes(node.id) && node.fileType === 'audio' && node.audio,
    );
    if (targets.length === 0) throw new Error('No analyzed audio tracks are available to correct.');
    const patches = targets.map((node) => {
      const audio = node.audio!;
      const sourceLabels = [
        ...new Set(audio.soundReviews?.filter((r) => r.dimension === 'source').map((r) => r.labelId)),
      ];
      const reconciliations: SoundReview[] =
        confirmed === undefined
          ? []
          : sourceLabels.map((labelId) => ({
              labelId,
              dimension: 'source',
              scope: 'track',
              at: new Date().toISOString(),
              evidenceRunId: audio.recognition?.runId ?? 'unknown',
              decision: confirmed.includes(labelId) ? 'confirmed' : 'rejected',
            }));
      if ((audio.soundReviews?.length ?? 0) + reconciliations.length > 500) {
        throw new Error('Review history limit reached. Export this graph before adding more reviews.');
      }
      return [
        node.id,
        {
          audio: {
            ...audio,
            confirmedInstruments: confirmed,
            ...(confirmed !== undefined && audio.confirmedDjTags
              ? { confirmedDjTags: { ...audio.confirmedDjTags, source: confirmed } }
              : {}),
            ...(audio.soundReviews ? { soundReviews: [...audio.soundReviews, ...reconciliations] } : {}),
          },
        },
      ] as const;
    });
    state.patchNodes(new Map(patches));
    markDocsDirty(targets.map((node) => node.id));
    const edges = await refreshMusicEdges(documentNodes(), state.edges);
    useGraphStore.getState().setEdges(edges);
    layoutSetLinks(toLinkInput(edges));
    layoutReheat(0.5);
    const saved = useCorpusStore.getState().mode === 'local';
    try {
      await saveAudioGraph();
    } catch {
      throw new Error('Your correction is visible but could not be saved. Retry before closing.');
    }
    return { saved, count: targets.length };
  });
}

/** Record a scoped human decision without replacing machine evidence or review history. */
export function setAudioReview(
  id: string,
  labelId: string,
  dimension: SoundReview['dimension'],
  decision: SoundReview['decision'],
): Promise<void> {
  return enqueueRun(async () => {
    const state = useGraphStore.getState();
    if (state.phase !== 'ready') throw new Error('Wait for analysis to finish before reviewing.');
    const node = documentNodes().find((n) => n.id === id && n.fileType === 'audio');
    if (!node?.audio?.recognition) throw new Error('No recognition evidence is available.');
    const review: SoundReview = {
      labelId,
      dimension,
      decision,
      scope: 'track',
      at: new Date().toISOString(),
      evidenceRunId: node.audio.recognition.runId,
    };
    if (sanitizeSoundReviews([review]).length !== 1) throw new Error('Unsupported review label.');
    const history = node.audio.soundReviews ?? [];
    if (history.length >= 500) {
      throw new Error('Review history limit reached. Export this graph before adding more reviews.');
    }
    const soundReviews = [...history, review];
    const confirmedInstruments =
      node.audio.confirmedInstruments === undefined || review.dimension !== 'source'
        ? node.audio.confirmedInstruments
        : node.audio.confirmedInstruments.filter((label) => {
            const latest = soundReviews
              .filter((r) => r.dimension === 'source' && r.labelId === label)
              .at(-1);
            return !latest || latest.decision === 'confirmed';
          });
    state.patchNodes(new Map([[id, { audio: { ...node.audio, soundReviews, confirmedInstruments } }]]));
    markDocsDirty([id]);
    const edges = await refreshMusicEdges(documentNodes(), state.edges);
    useGraphStore.getState().setEdges(edges);
    layoutSetLinks(toLinkInput(edges));
    layoutReheat(0.5);
    const { saveAudioGraph } = await import('../audio/saveAudioGraph');
    await saveAudioGraph();
  });
}

/** Save a listener's fix for one shown sound tag ("Not sure? Fix it"). Display only: no scores, links or reviews change. */
export function setAudioTagFix(id: string, fix: Omit<SoundTagFix, 'at'>): Promise<string> {
  return enqueueRun(async () => {
    if (useGraphStore.getState().phase !== 'ready') {
      throw new Error('Wait for file processing to finish.');
    }
    const node = documentNodes().find((n) => n.id === id && n.fileType === 'audio' && n.audio);
    if (!node) throw new Error('No analyzed audio track is available to correct.');
    const saved = sanitizeSoundTagFixes([{ ...fix, at: new Date().toISOString() }]);
    if (saved?.length !== 1) throw new Error('Unsupported sound tag.');
    const history = node.audio!.soundTagFixes ?? [];
    if (history.length >= SOUND_TAG_FIX_LIMIT) {
      throw new Error('Fix history limit reached. Export this graph before adding more fixes.');
    }
    useGraphStore
      .getState()
      .patchNodes(new Map([[id, { audio: { ...node.audio!, soundTagFixes: [...history, saved[0]] } }]]));
    markDocsDirty([id]);
    const { saveAudioGraph } = await import('../audio/saveAudioGraph');
    return saveAudioGraph();
  });
}

/** Reviewed DJ labels are independent of automatic estimates and survive reanalysis. */
export function setAudioDjTags(id: string, labels?: ConfirmedDjTags): Promise<boolean> {
  return enqueueRun(async () => {
    const { saveAudioGraph } = await import('../audio/saveAudioGraph');
    const { useCorpusStore } = await import('../store/corpusStore');
    if (useGraphStore.getState().phase !== 'ready') {
      throw new Error('Wait for file processing to finish.');
    }
    const node = documentNodes().find((n) => n.id === id && n.fileType === 'audio' && n.audio);
    if (!node) throw new Error('No analyzed audio track is available to correct.');
    const audio = node.audio!;
    const confirmedDjTags = labels === undefined ? undefined : sanitizeConfirmedDjTags(labels);
    if (labels !== undefined && !confirmedDjTags) throw new Error('Invalid DJ corrections.');
    // A newly saved snapshot supersedes earlier reviews, including labels merged across dimensions.
    // Append canonical decisions instead of clearing history, so a later individual review can still override it.
    const reviewedLabels = new Map<
      string,
      { labelId: string; dimension: 'source' | 'effect' | 'character' }
    >();
    for (const review of audio.soundReviews ?? []) {
      let dimension = review.dimension;
      let labelId = canonicalReviewLabel(dimension, review.labelId);
      if (dimension === 'effect' || dimension === 'source') {
        // Keep historical source-to-effect identities governed by the surviving production snapshot.
        const merged = mergedDjLabel(dimension === 'effect' ? 'production' : 'source', labelId);
        if (dimension === 'effect' && merged.group === 'production') continue;
        dimension = merged.group === 'production' ? 'effect' : merged.group;
        labelId = merged.label;
      }
      if (dimension !== 'source' && dimension !== 'character' && dimension !== 'effect') continue;
      reviewedLabels.set(`${dimension}:${labelId}`, { labelId, dimension });
    }
    const reconciliations: SoundReview[] =
      confirmedDjTags === undefined
        ? []
        : [...reviewedLabels.values()]
            .map<SoundReview>(({ labelId, dimension }) => ({
              labelId,
              dimension,
              scope: 'track',
              at: new Date().toISOString(),
              evidenceRunId: audio.recognition?.runId ?? 'unknown',
              decision: confirmedDjTags[dimension === 'effect' ? 'production' : dimension].includes(
                labelId,
              )
                ? 'confirmed'
                : 'rejected',
            }))
            .filter(
              (review) =>
                latestSoundReview(audio.soundReviews, review.dimension, review.labelId)?.decision !==
                review.decision,
            );
    if ((audio.soundReviews?.length ?? 0) + reconciliations.length > 500) {
      throw new Error('Review history limit reached. Export this graph before adding more reviews.');
    }
    useGraphStore.getState().patchNodes(
      new Map([
        [
          id,
          {
            audio: {
              ...audio,
              confirmedDjTags,
              ...(confirmedDjTags ? { confirmedInstruments: [...confirmedDjTags.source] } : {}),
              ...(audio.soundReviews
                ? { soundReviews: [...audio.soundReviews, ...reconciliations] }
                : {}),
            },
          },
        ],
      ]),
    );
    markDocsDirty([id]);
    const state = useGraphStore.getState();
    const edges = await refreshMusicEdges(documentNodes(), state.edges);
    state.setEdges(edges);
    layoutSetLinks(toLinkInput(edges));
    layoutReheat(0.5);
    await saveAudioGraph();
    return useCorpusStore.getState().mode === 'local';
  });
}
