/**
 * Audio analysis orchestration, music-edge rebuilds, version catch-up
 * scheduling, and audio graph clustering.
 */

import { createMusicCacheContext } from '../audio/musicAnalysisCache';
import { fusionPresentation } from '../audio/fusionPresentation';
import { fusionConfiguration, installedFusionIdentity } from '../audio/fusionRelease';
import { MUSIC_EDGE_KINDS } from '../audio/musicEdgeKinds';
import {
  INSTRUMENT_ANALYSIS_REVISION,
  KEY_ANALYSIS_REVISION,
  TEMPO_ANALYSIS_REVISION,
  type MusicAnalysis,
} from '../audio/musicTypes';
import { quickMusic } from '../audio/quickMusic';
import { recognitionConfiguration } from '../audio/recognition';
import { computeLocalClusterNames } from '../graph/clusterNaming';
import { layoutReheat, layoutSetClusters, layoutSetLinks } from '../layout/layoutBridge';
import type { AggResponse, DocNode, Edge } from '../model/types';
import { getOriginal, holdOriginalForPlayback } from '../persistence/originals';
import { saveSession } from '../persistence/sessionSave';
import { useGraphStore } from '../store/graphStore';
import {
  beginMusicJob,
  cancelMusicJob,
  finishMusicJob,
  isCurrentMusicJob,
  setPendingAudioTags,
  updateMusicJob,
  useMusicJobs,
} from '../store/musicJobs';
import { markDocsDirty } from '../store/runtimeStores';
import { useSettingsStore } from '../store/settingsStore';
import { useUiStore } from '../store/uiStore';
import { mimeForFilename } from '../util/fileMime';
import { aggRequest, throwIfAborted } from './aggregatorClient';
import {
  audioAnalysisOwners,
  documentNodes,
  fileIdOfDoc,
  getCorpusEpoch,
  nameOfDoc,
  ownsAudioAnalysis,
  toLinkInput,
} from './coordinatorState';
import { cancelAndAwaitEagerFlush } from './eagerFlush';
import { enqueueRun } from './runQueue';

type ClusterDone = Extract<AggResponse, { type: 'cluster:done' }>;

/**
 * A preview must not overwrite a finished analysis. A cancelled run is not
 * finished: it carries no new evidence, so the next run's preview replaces it
 * instead of leaving "Analysis: cancelled" up while that run is in progress.
 */
export function previewMayReplace(audio: DocNode['audio']): boolean {
  return !audio || audio.stage === 'preview' || audio.recognition?.status === 'cancelled';
}

/** Every preview, completion, or cancelled pass keeps the edits made while
 * the models were running. Keep user choices out of reusable model results. */
function applyAudioResult(current: DocNode, result: MusicAnalysis, patch: Partial<DocNode> = { warning: undefined }) {
  const audio: MusicAnalysis = {
    ...result,
    confirmedInstruments: current.audio?.confirmedInstruments,
    soundReviews: current.audio?.soundReviews,
    confirmedDjTags: current.audio?.confirmedDjTags,
    copilotProperties: current.audio?.copilotProperties,
    soundTagFixes: current.audio?.soundTagFixes,
  };
  useGraphStore.getState().patchNodes(new Map([[current.id, { ...patch, audio }]]));
  markDocsDirty([current.id]);
}

export function preloadAudioModels(): void {
  const mode = useSettingsStore.getState().musicAnalysisMode;
  // Generated sample packs can be played even in a build without the models.
  // Avoid starting workers and requesting missing weights in those builds.
  void (async () => {
    if (typeof document !== 'undefined') {
      const { audioModelPackInstalled } = await import('../audio/modelPack');
      if (!await audioModelPackInstalled()) return;
    }
    const { preloadMusicModels } = await import('../audio/analyzeMusic');
    await preloadMusicModels(mode);
  })().catch(() => {
    /* Analysis loads the models itself if preloading fails. */
  });
}

/** No finished whole-track analysis yet: never analyzed, still a preview, or a scan that stopped early. */
export function audioUnfinished(n: DocNode): boolean {
  const audio = n.audio;
  if (!audio || audio.stage === 'preview' || audio.instrumentScan?.mode === 'fast') return true;
  // Completed v1 results predate scan metadata; an explicit incomplete scan still needs finishing.
  return audio.instrumentScan ? !audio.instrumentScan.complete : audio.version !== 1;
}

/** A finished analysis made by an older analysis version or detector release. */
export function audioOutdated(
  n: DocNode,
  mode = useSettingsStore.getState().musicAnalysisMode,
): boolean {
  const audio = n.audio;
  if (!audio) return false;
  return (
    audio.version !== 2 ||
    audio.tempoRevision !== TEMPO_ANALYSIS_REVISION ||
    audio.keyRevision !== KEY_ANALYSIS_REVISION ||
    audio.instrumentScan?.revision !== INSTRUMENT_ANALYSIS_REVISION ||
    (!!audio.recognition &&
      audio.recognition.configurationHash !==
        recognitionConfiguration(audio.recognition.mode, audio.durationSeconds)) ||
    (!!installedFusionIdentity() &&
      (audio.classifierConfiguration !== fusionConfiguration() ||
        (!!audio.fusion &&
          !fusionPresentation(audio.fusion, audio.durationSeconds, audio.recognition?.mode ?? mode)
            ?.qualified)))
  );
}

/** Finished tracks whose saved results predate the current detectors; Settings > Data offers to update them. */
export function outdatedAudioIds(): string[] {
  return documentNodes()
    .filter((n) => n.fileType === 'audio' && !audioUnfinished(n) && audioOutdated(n))
    .map((n) => n.id);
}

/**
 * Music edges for the current tracks. Version matching works to a time budget per rebuild, so a large library
 * gets its remaining duplicate and remix checks from follow-up rebuilds, queued behind other graph work.
 */
let musicVersionWorkPending = false;
let versionCatchUp: ReturnType<typeof setTimeout> | undefined;

export function clearVersionCatchUp(): void {
  clearTimeout(versionCatchUp);
  versionCatchUp = undefined;
  musicVersionWorkPending = false;
}

export async function refreshMusicEdges(nodes: DocNode[], edges: Edge[]): Promise<Edge[]> {
  const epoch = getCorpusEpoch();
  const audio = nodes.filter((n) => n.fileType === 'audio' && n.audio);
  if (!audio.length) {
    musicVersionWorkPending = false;
    return edges.filter(
      (edge) => edge.authored || !(MUSIC_EDGE_KINDS as readonly string[]).includes(edge.kind),
    );
  }
  // Keep similarity and version alignment off the UI thread. Documents without
  // audio cannot contribute music links and need not be cloned into the worker.
  const result = await aggRequest<Extract<AggResponse, { type: 'music:done' }>>({
    requestId: 0,
    type: 'music',
    nodes: audio,
    edges,
  });
  if (epoch !== getCorpusEpoch()) throw new DOMException('Audio graph was replaced.', 'AbortError');
  musicVersionWorkPending = result.pending;
  if (result.pending) scheduleVersionCatchUp();
  return result.edges;
}

/**
 * Coalesce completed audio results and version catch-up into one worker rebuild,
 * then refresh clusters and persist the same graph snapshot.
 */
export function scheduleVersionCatchUp(): void {
  if (versionCatchUp) return;
  versionCatchUp = setTimeout(
    () =>
      void enqueueRun(async () => {
        versionCatchUp = undefined;
        const current = useGraphStore.getState();
        if (!current.nodes.length) return;
        const updated = await refreshMusicEdges(documentNodes(), current.edges);
        current.setEdges(updated);
        layoutSetLinks(toLinkInput(updated));
        layoutReheat(0.5);
        if (musicVersionWorkPending) return;
        await clusterAudioGraph();
        await cancelAndAwaitEagerFlush();
        await saveSession();
      }).catch((error) => console.error('Version link update failed', error)),
    300,
  );
}

export async function clusterAudioGraph(signal?: AbortSignal): Promise<void> {
  const store = useGraphStore.getState;
  const docs = documentNodes();
  if (!docs.some((n) => n.fileType === 'audio')) return;
  const result = await aggRequest<ClusterDone>(
    { requestId: 0, type: 'cluster', ids: docs.map((n) => n.id), edges: toLinkInput(store().edges) },
    undefined,
    { signal },
  );
  store().patchNodes(new Map(Object.entries(result.clusters).map(([id, cluster]) => [id, { cluster }])));
  store().setLocalClusterNames(computeLocalClusterNames(store().nodes));
  layoutSetLinks(toLinkInput(store().edges));
  layoutSetClusters(result.clusters);
  layoutReheat(0.5);
}

/**
 * Run inside the existing mutation queue; every estimate belongs to this corpus snapshot.
 * With a `scope` (an ingest), only those tracks are considered and a finished analysis is kept
 * even when a newer detector release exists: adding files must not re-analyze the library.
 */
export async function analyzeAudioNodes(
  signal?: AbortSignal,
  forceIds: string[] = [],
  originals?: Map<string, { blob: Blob; name: string }>,
  scope?: ReadonlySet<string>,
): Promise<void> {
  const mode = useSettingsStore.getState().musicAnalysisMode;
  const nodes = documentNodes().filter(
    (n) =>
      n.fileType === 'audio' &&
      (!forceIds.length || forceIds.includes(n.id)) &&
      (!scope || scope.has(n.id)) &&
      (!useMusicJobs.getState().jobs[n.id] || mode === 'full' || forceIds.includes(n.id)) &&
      (forceIds.includes(n.id) || audioUnfinished(n) || (!scope && audioOutdated(n, mode))),
  );
  if (!nodes.length) { setPendingAudioTags(null); return; }
  if (typeof document !== 'undefined') {
    const { audioModelPackInstalled, authorizeAudioModelPack } = await import('../audio/modelPack');
    if (!(await audioModelPackInstalled())) {
      if (forceIds.length > 0) await authorizeAudioModelPack();
      setPendingAudioTags(null);
      return;
    }
  }
  const { analyzeMusic, preloadMusicModels } = await import('../audio/analyzeMusic');
  const cacheContext = createMusicCacheContext();
  // Reanalysis after a reload starts cold; load every family while the first file decodes.
  void preloadMusicModels(mode).catch(() => {
    /* Analysis loads the models itself if preloading fails. */
  });
  const store = useGraphStore.getState;
  let finished = 0;
  let queuedScopeActive = true;
  const pending = new Set(nodes.map(node => node.id));
  setPendingAudioTags(new Set(pending));
  store().setPhase('parsing');
  try {
    const analyzeNode = async (node: (typeof nodes)[number], i: number) => {
      const currentNode = () => {
        const { nodes, nodeIndex } = store();
        return nodes[nodeIndex[node.id]];
      };
      const analysisEpoch = getCorpusEpoch();
      const analysisOwner = Symbol(node.id);
      audioAnalysisOwners.set(node.id, analysisOwner);
      let backgroundOwnsOwner = false;
      const cancellationPublications: Promise<void>[] = [];
      const progress = (note: string) =>
        store().setModelProgress({
          kind: 'music-analysis',
          loaded: finished,
          total: nodes.length,
          note: `${node.title}: ${note} (${i + 1}/${nodes.length})`,
        });
      progress('Loading saved audio');
      const fileId = fileIdOfDoc.get(node.id) ?? node.id;
      const name = nameOfDoc.get(node.id) ?? node.title;
      store().setFileStatus({ fileId, name, stage: 'parsing' });
      try {
        throwIfAborted(signal);
        // Reuse the same normalized Blob through Quick and Full so its digest
        // and original-file read happen once, including repaired legacy MIME.
        let input: Promise<{ blob: Blob; name: string }> | undefined;
        const load = async (
          onPreview: (preview: MusicAnalysis) => void,
          jobSignal = signal,
          onProgress = progress,
          analysisMode = mode,
        ) => {
          const original = await (input ??= (async () => {
            const saved = originals?.get(node.id) ?? (await getOriginal(node.id));
            if (!saved) throw new Error('Add the original audio file again to analyze it.');
            const mime = mimeForFilename(saved.name);
            const blob =
              (!saved.blob.type || saved.blob.type === 'application/octet-stream') &&
              mime.startsWith('audio/')
                ? saved.blob.slice(0, saved.blob.size, mime)
                : saved.blob;
            return { blob, name: saved.name };
          })());
          const blob = original.blob;
          return analyzeMusic(blob, original.name, {
            cacheContext,
            signal: jobSignal,
            mode: analysisMode,
            fullAfterQuick: analysisMode === 'fast',
            onProgress,
            onPreview,
            cacheKey: node.id,
            force: forceIds.includes(node.id),
            partialUpdates: 'cancelled',
            onPartial: (partial) => {
              if (partial.recognition?.status !== 'cancelled') return;
              const publishCancelledPartial = () => {
                if (!ownsAudioAnalysis(node.id, analysisOwner, analysisEpoch)) return false;
                const current = currentNode();
                if (!current) return false;
                applyAudioResult(current, partial, {});
                scheduleVersionCatchUp();
                return true;
              };
              // A current queued ingest owns graph mutation synchronously. A
              // background callback after Quick has settled must serialize behind
              // any reset/replacement already in the mutation queue.
              if (queuedScopeActive) publishCancelledPartial();
              else
                cancellationPublications.push(
                  enqueueRun(async () => {
                    if (publishCancelledPartial()) await saveSession();
                  }).catch((error) => console.error('Cancelled audio evidence update failed', error)),
                );
            },
          });
        };
        let audio: MusicAnalysis;
        if (mode === 'fast') {
          const controller = beginMusicJob(node.id);
          const original = originals?.get(node.id);
          const releasePlayback = original && holdOriginalForPlayback(node.id, original);
          const abort = () => controller.abort();
          signal?.addEventListener('abort', abort, { once: true });
          if (signal?.aborted) controller.abort();
          // Removal or corpus reset invalidates a pending result before it can be published.
          const unsubscribe = useGraphStore.subscribe((state, previous) => {
            // Progress changes many times per file. Only a membership change
            // can remove this clip, and the content index already tracks it.
            if (state.nodeIndex !== previous.nodeIndex && state.nodeIndex[node.id] === undefined) controller.abort();
          });
          const quick = quickMusic(
            (preview) =>
              load(
                (result) => {
                  preview(result);
                  const applyPreview = () => {
                    const current = currentNode();
                    if (
                      !ownsAudioAnalysis(node.id, analysisOwner, analysisEpoch) ||
                      !current ||
                      !isCurrentMusicJob(node.id, controller) ||
                      !previewMayReplace(current.audio)
                    ) {
                      return;
                    }
                    applyAudioResult(current, result);
                  };
                  // Show real estimates immediately, including previews that arrive after Quick ingest returns.
                  if (queuedScopeActive) applyPreview();
                  else
                    void enqueueRun(async () => {
                      applyPreview();
                    }).catch((error) => console.error('Audio preview update failed', error));
                },
                controller.signal,
                (note) => updateMusicJob(node.id, controller, note),
              ),
            controller.signal,
          );
          const finishBackground = async () => {
            // Quick can reject before the decoder/worker finishes unwinding.
            // Keep its owner until the last cancellation ledger has published.
            // This cleanup is detached from ingest: awaiting its queued writes
            // inside the ingest queue would deadlock.
            await Promise.all(cancellationPublications);
            if (ownsAudioAnalysis(node.id, analysisOwner, analysisEpoch)) {
              audioAnalysisOwners.delete(node.id);
            }
            unsubscribe();
            signal?.removeEventListener('abort', abort);
            releasePlayback?.();
            finishMusicJob(node.id, controller);
          };
          try {
            audio = await quick.initial;
            throwIfAborted(signal);
            controller.signal.throwIfAborted();
            if (!ownsAudioAnalysis(node.id, analysisOwner, analysisEpoch)) {
              throw new DOMException('Audio analysis was replaced.', 'AbortError');
            }
          } catch (error) {
            backgroundOwnsOwner = true;
            void quick.complete.then(finishBackground, finishBackground);
            // Stop analysis cancels tagging, but the file is already imported.
            // Parent cancellation still goes through the ingest cancellation path.
            if (controller.signal.aborted && !signal?.aborted) {
              if (ownsAudioAnalysis(node.id, analysisOwner, analysisEpoch) && currentNode()) {
                store().setFileStatus({ fileId, name, stage: 'placed' });
              }
              return;
            }
            throw error;
          }
          backgroundOwnsOwner = true;
          const publish = (result: MusicAnalysis) =>
            enqueueRun(async () => {
              const current = currentNode();
              if (
                !ownsAudioAnalysis(node.id, analysisOwner, analysisEpoch) ||
                !current ||
                !isCurrentMusicJob(node.id, controller)
              ) {
                return;
              }
              applyAudioResult(current, result);
              scheduleVersionCatchUp();
            });
          // Even an immediate cached Quick result must hand off to a whole-track scan.
          void quick.complete
            .then(async (result) => {
              await publish(result);
              if (!isCurrentMusicJob(node.id, controller)) return;
              if (result.instrumentScan?.mode === 'full' && result.instrumentScan.complete) return;
              updateMusicJob(
                node.id,
                controller,
                'Quick analysis complete. Waiting for Full analysis',
              );
              const full = await load(
                () => {},
                controller.signal,
                (note) => updateMusicJob(node.id, controller, `Full analysis: ${note}`),
                'full',
              );
              await publish(full);
            })
            .catch((error) =>
              enqueueRun(async () => {
                if (
                  !isCurrentMusicJob(node.id, controller) ||
                  !currentNode()
                ) {
                  return;
                }
                store().patchNodes(
                  new Map([
                    [
                      node.id,
                      {
                        warning:
                          error instanceof Error
                            ? error.message
                            : 'Background audio analysis failed. Reanalyze to retry.',
                      },
                    ],
                  ]),
                );
                markDocsDirty([node.id]);
                await saveSession();
              }),
            )
            .catch((error) => console.error('Background audio update failed', error))
            .finally(finishBackground);
        } else {
          cancelMusicJob(node.id);
          audio = await load((preview) => {
            const current = currentNode();
            if (
              !queuedScopeActive ||
              signal?.aborted ||
              !ownsAudioAnalysis(node.id, analysisOwner, analysisEpoch) ||
              !current || !previewMayReplace(current.audio)
            ) {
              return;
            }
            applyAudioResult(current, preview);
          });
        }
        throwIfAborted(signal);
        if (!ownsAudioAnalysis(node.id, analysisOwner, analysisEpoch)) return;
        // Read the latest edits, including any made while the detectors ran.
        const current = currentNode();
        if (!current) return;
        if (audio.stage === 'preview' && !previewMayReplace(current.audio)) audio = current.audio!;
        applyAudioResult(current, audio, { warning: undefined, topics: [], keywords: [], entities: [], wordCount: 0 });
        const incomplete = audio.stage !== 'preview' && audio.instrumentScan?.complete !== true;
        store().setFileStatus({
          fileId,
          name,
          stage: incomplete ? 'error' : 'placed',
          ...(incomplete
            ? { error: 'Instrument analysis stopped early. Select the track and reanalyze to finish.' }
            : {}),
        });
        // Publish connections as each track finishes, even in a long batch.
        scheduleVersionCatchUp();
      } catch (error) {
        if (signal?.aborted) throw error;
        if (!ownsAudioAnalysis(node.id, analysisOwner, analysisEpoch)) return;
        const message = error instanceof Error ? error.message : 'Music analysis failed.';
        store().setFileStatus({ fileId, name, stage: 'error', error: message });
        useUiStore.getState().pushToast(`${name}: ${message}`, 'warning');
        store().patchNodes(new Map([[node.id, { warning: message }]]));
        markDocsDirty([node.id]);
      } finally {
        if (!backgroundOwnsOwner && ownsAudioAnalysis(node.id, analysisOwner, analysisEpoch)) {
          audioAnalysisOwners.delete(node.id);
        }
        pending.delete(node.id);
        setPendingAudioTags(pending.size ? new Set(pending) : null);
        finished++;
      }
    };
    // Queue the whole folder so the audio scheduler can prioritize every short preview.
    const settled = await Promise.allSettled(nodes.map(analyzeNode));
    const failed = settled.find(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );
    if (failed) throw failed.reason;
  } finally {
    queuedScopeActive = false;
    setPendingAudioTags(null);
    store().setModelProgress(null);
  }
}
