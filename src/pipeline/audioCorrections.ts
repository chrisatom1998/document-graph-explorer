/**
 * User-initiated audio tag corrections, scoped recognition reviews, and
 * listener tag fixes. All mutations run inside the shared FIFO run queue,
 * preserve machine evidence, refresh music edges when needed, and persist
 * via saveAudioGraph.
 */

import { DJ_LABELS, mergedDjLabel, sanitizeConfirmedDjTags, type ConfirmedDjTags } from '../audio/djTags';
import { confirmedInstrumentList, djTagForInstrument, sourceReviewAllows } from '../audio/instrumentEvidence';
import { INSTRUMENT_LABELS } from '../audio/instrumentLabels';
import type { MusicAnalysis } from '../audio/musicTypes';
import { sanitizeSoundReviews, sourceLabels, type SoundReview } from '../audio/recognition';
import { canonicalReviewLabel, latestSoundReview, soundReviewKey } from '../audio/soundReviewIdentity';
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

/** The instrument picker stores the native detector's spelling of these two tagger labels. */
const instrumentLabel = (label: string) => label === 'violin' ? 'violin / fiddle' : label === 'cymbals' ? 'cymbal' : label;

/** Save explicit corrections separately from model evidence and immediately refresh links. */
export function setAudioInstruments(
  ids: string[],
  labels?: string[],
): Promise<{ saved: boolean; count: number }> {
  const confirmed =
    labels === undefined
      ? undefined
      : [...new Set(labels.map(instrumentLabel).filter((label) => INSTRUMENT_LABELS.includes(label)))];
  const picked = new Map(confirmed?.map(label => [soundReviewKey('source', label), label]));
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
      // Resolve aliases before checking the category. A newer production correction
      // supersedes an old instrument review unless the user explicitly picks it here.
      const latest = new Map<string, SoundReview>();
      for (const review of audio.soundReviews ?? []) {
        latest.set(soundReviewKey(review.dimension, review.labelId), review);
      }
      const reconciliations: SoundReview[] = [];
      if (confirmed !== undefined) for (const [key, previous] of latest) {
        const chosen = picked.get(key);
        if (previous.dimension !== 'source' && !chosen) continue;
        const labelId = chosen ?? previous.labelId;
        const decision = chosen ? 'confirmed' : 'rejected';
        if (previous.dimension === 'source' && previous.labelId === labelId && previous.decision === decision) continue;
        reconciliations.push({
          labelId,
          dimension: 'source',
          scope: 'track',
          at: new Date().toISOString(),
          evidenceRunId: audio.recognition?.runId ?? 'unknown',
          decision,
        });
      }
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
              ? {
                  confirmedDjTags: {
                    ...audio.confirmedDjTags,
                    source: confirmed.filter(label => DJ_LABELS.source.includes(label)),
                    // Move a picked alias out of production even if it has no individual review.
                    production: audio.confirmedDjTags.production.filter(label => !picked.has(soundReviewKey('effect', label))),
                  },
                }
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
    const confirmedInstruments = node.audio.confirmedInstruments?.filter(label => {
      const latest = latestSoundReview(soundReviews, 'source', label);
      return !latest || (latest.decision === 'confirmed' && latest.dimension === 'source');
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

/** DJ saves mirror their sources in the instrument list, including an empty list.
 * Later reviews can remove entries from this copy. Keep any distinct instrument override. */
function instrumentsAfterDjReset(audio: MusicAnalysis): string[] | undefined {
  const confirmedDjTags = sanitizeConfirmedDjTags(audio.confirmedDjTags);
  const { confirmedInstruments } = audio;
  if (!confirmedDjTags || !confirmedInstruments) return confirmedInstruments;
  const instruments = new Set(confirmedInstruments.filter(djTagForInstrument).map(label => soundReviewKey('source', label)));
  const matches = (sources: string[]) => sources.length === instruments.size &&
    sources.every(label => instruments.has(soundReviewKey('source', label)));
  if (!matches(confirmedDjTags.source) && !matches(confirmedDjTags.source.filter(label => sourceReviewAllows(audio, label)))) {
    return confirmedInstruments;
  }
  const other = confirmedInstruments.filter(label => !djTagForInstrument(label) && sourceReviewAllows(audio, label));
  return other.length ? other : undefined;
}

/** Reviewed DJ labels are independent of automatic estimates and survive reanalysis. */
export function setAudioDjTags(id: string, labels?: ConfirmedDjTags, removeInstruments: readonly string[] = []): Promise<boolean> {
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
    // A DJ snapshot only covers its own picker. Keep other confirmed instruments
    // separate and use the live review history, never a stale or supplied name.
    const other = (confirmedInstrumentList(audio) ?? []).filter(label => sourceLabels.includes(label) && !djTagForInstrument(label));
    const remove = new Set(other.filter(label => removeInstruments.includes(label)));
    // A newly saved snapshot supersedes earlier reviews, including labels merged across dimensions.
    // Append canonical decisions instead of clearing history, so a later individual review can still override it.
    type SnapshotLabel = { labelId: string; dimension: 'source' | 'effect' | 'character' };
    const picked = new Map<string, SnapshotLabel>();
    for (const group of ['source', 'production', 'character'] as const) {
      const dimension = group === 'production' ? 'effect' : group;
      for (const labelId of confirmedDjTags?.[group] ?? []) {
        picked.set(soundReviewKey(dimension, labelId), { dimension, labelId });
      }
    }
    const reviewedLabels = new Map<string, SnapshotLabel>();
    for (const review of audio.soundReviews ?? []) {
      let dimension = review.dimension;
      let labelId = canonicalReviewLabel(dimension, review.labelId);
      if (dimension === 'source' && !djTagForInstrument(labelId) && !remove.has(labelId)) continue;
      if (dimension === 'effect' || dimension === 'source') {
        // Keep historical source-to-effect identities governed by the surviving production snapshot.
        const merged = mergedDjLabel(dimension === 'effect' ? 'production' : 'source', labelId);
        // Ordinary effect reviews remain independent. A source-equivalent such as
        // cymbal is covered by the snapshot regardless of the old review's dimension.
        if (dimension === 'effect' && merged.group === 'production' &&
          soundReviewKey('effect', labelId) !== soundReviewKey('source', labelId)) continue;
        dimension = merged.group === 'production' ? 'effect' : merged.group;
        labelId = merged.label;
      }
      if (dimension !== 'source' && dimension !== 'character' && dimension !== 'effect') continue;
      const key = soundReviewKey(dimension, labelId);
      reviewedLabels.set(key, { labelId, dimension });
    }
    const reconciliations: SoundReview[] =
      confirmedDjTags === undefined
        ? []
        : [...reviewedLabels].flatMap<SoundReview>(([key, previous]) => {
            const chosen = picked.get(key);
            const target = chosen ?? previous;
            const decision = chosen ? 'confirmed' : 'rejected';
            const latest = latestSoundReview(audio.soundReviews, target.dimension, target.labelId);
            // Changing the saved spelling or dimension also changes which label appears.
            // Compare after permanent merges so an old turntable → vinyl scratch needs no new review.
            if (latest?.decision === decision && previous.dimension === target.dimension && previous.labelId === target.labelId) return [];
            return [{
              ...target,
              scope: 'track',
              at: new Date().toISOString(),
              evidenceRunId: audio.recognition?.runId ?? 'unknown',
              decision,
            }];
          });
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
              confirmedInstruments: confirmedDjTags
                ? [...confirmedDjTags.source, ...other.filter(label => !remove.has(label))]
                : instrumentsAfterDjReset(audio),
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
