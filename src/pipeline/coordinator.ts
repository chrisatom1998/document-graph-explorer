/**
 * THE ORCHESTRATOR (main thread). Drives the full ingest flow:
 *
 *   route → hash/dedupe → cache lookup → parse (worker pool / pdf worker)
 *   → lexical aggregation (corpus-wide) → embeddings → semantic edges
 *   + Louvain clustering → ready.
 *
 * Also owns document REMOVAL (removeDocuments), which re-runs the two
 * corpus-wide aggregation passes — idf, title mentions, mutual-top-k and
 * Louvain all shift when corpus membership changes.
 *
 * Plain module — reads stores via getState(), never hooks. A second drop
 * (or a removal) while a run is in flight queues behind it (promise chain).
 *
 * Implementation is split across cohesive sibling modules:
 *   - aggregatorClient.ts  (aggregator worker lifecycle & RPC)
 *   - coordinatorState.ts  (shared per-run bookkeeping & small helpers)
 *   - eagerFlush.ts        (pre-clustering eager IndexedDB flush)
 *   - ingestStages.ts      (routing, dedupe/hash, cache hydration, parse)
 *   - corpusPasses.ts      (lexical, embedding, semantic & rebuild passes)
 *   - audioPipeline.ts     (audio analysis, music edges, version catch-up)
 *   - audioCorrections.ts  (user tag/review/DJ corrections)
 *   - documentRemoval.ts   (document removal & survivor re-link)
 *   - corpusReset.ts       (full corpus teardown)
 */

import { embeddingQueryText } from '../ai/embeddingPolicy';
import { stopSpeculativeAudioPreload } from '../audio/speculativePreload';
import { createAudioDemoFiles } from '../demo/audioDemo';
import { createGeneratedDemoDocuments } from '../demo/generatedDocuments';
import { fetchDemoManifest } from '../demo/manifest';
import { routeFile } from '../ingest/fileRouter';
import type { IngestFile, PoolResponse } from '../model/types';
import { holdOriginalForPlayback } from '../persistence/originals';
import { estimateStorage, formatStorageSummary, storagePressure } from '../persistence/quota';
import { saveSession } from '../persistence/sessionSave';
import { setPendingAudioTags } from '../store/musicJobs';
import {
  beginIngestBirth,
  endIngestBirth,
  resolveIngestOrigin,
  snapshotIngestOrigin,
  type Vec3,
} from '../scene/ingestBirth';
import { useGraphStore } from '../store/graphStore';
import { docVectorStore } from '../store/runtimeStores';
import { useSettingsStore } from '../store/settingsStore';
import { evictDocTexts, hasDocTextSync } from '../store/textHydration';
import { useUiStore } from '../store/uiStore';
import { prefersReducedMotion } from '../util/motion';
import { getPool } from '../workers/pool';
import { throwIfAborted } from './aggregatorClient';
import {
  setAudioDjTags,
  setAudioInstruments,
  setAudioReview,
  setAudioTagFix,
} from './audioCorrections';
import {
  analyzeAudioNodes,
  clusterAudioGraph,
  outdatedAudioIds,
  preloadAudioModels,
  scheduleVersionCatchUp,
} from './audioPipeline';
import {
  computeCorpusHash,
  consumeIngestReuse,
  documentNodes,
  nameOfDoc,
  resetIngestReuse,
  setDerivedPassesIncomplete,
  settleMutationProgress,
  wireModelProgress,
} from './coordinatorState';
import {
  runEmbeddingPass,
  runEmbeddingRebuild,
  runLexicalPass,
  runPreliminaryLexicalClusters,
  runSemanticPass,
} from './corpusPasses';
import { resetCorpus } from './corpusReset';
import { runRemove } from './documentRemoval';
import {
  cancelAndAwaitEagerFlush,
  cleanUnchangedEagerFlushedDocs,
  startEagerFlush,
} from './eagerFlush';
import { clearIngestAbort, registerIngestAbort } from './ingestCancellation';
import { publishIngestReport } from './ingestReport';
import {
  dedupeAndHashFiles,
  hydrateCachedFiles,
  parseAndCommitMisses,
  type PendingFile,
  routeIngestFiles,
} from './ingestStages';
import { enqueueRun } from './runQueue';
import { synthesizeTopicNodes } from './topicNodes';

export {
  enqueueRun,
  outdatedAudioIds,
  resetCorpus,
  scheduleVersionCatchUp,
  setAudioDjTags,
  setAudioInstruments,
  setAudioReview,
  setAudioTagFix,
};

type EmbedQueryDone = Extract<PoolResponse, { type: 'embedQuery:done' }>;

// ---------------------------------------------------------------------------
// ingest flow
// ---------------------------------------------------------------------------

async function warnIfStorageCritical(): Promise<void> {
  const estimate = await estimateStorage();
  if (!estimate) return;
  if (storagePressure(estimate) !== 'critical') return;
  useUiStore.getState().pushToast(
    `Browser storage is nearly full (${formatStorageSummary(estimate)}). Session caching may fail — turn off embedding cache or clear originals in Settings.`,
    'warning',
  );
}

async function runIngest(
  files: IngestFile[],
  signal: AbortSignal | undefined,
  spawnOrigin: Vec3,
  options?: { background?: boolean },
): Promise<boolean> {
  wireModelProgress();
  throwIfAborted(signal);
  void warnIfStorageCritical();
  const initialDocumentCount = documentNodes().length;
  // Background runs (watched-folder reconciliation) carry no user gesture —
  // they must never take over the camera.
  const background = options?.background === true;
  if (!background) {
    beginIngestBirth({
      corpusWasEmpty: initialDocumentCount === 0,
      reducedMotion: prefersReducedMotion(),
    });
  }
  try {
    return await runIngestBody(files, signal, spawnOrigin, initialDocumentCount);
  } finally {
    if (!background) {
      const { shouldFinalFit } = endIngestBirth();
      if (shouldFinalFit && documentNodes().length > 0) {
        useUiStore.getState().sendCamera('fitAll');
      }
    }
  }
}

async function runIngestBody(
  files: IngestFile[],
  signal: AbortSignal | undefined,
  spawnOrigin: Vec3,
  initialDocumentCount: number,
): Promise<boolean> {
  try {
    return await runIngestBodyInner(files, signal, spawnOrigin, initialDocumentCount);
  } catch (error) {
    if (!signal?.aborted) {
      settleMutationProgress();
      useUiStore.getState().pushToast(
        'Ingest failed — re-add the affected files to retry.',
        'warning',
      );
    }
    throw error;
  } finally {
    setPendingAudioTags(null);
    // Ensure any in-flight step (f2) eager flush is aborted and settled before
    // exiting (e.g. on cancel/error during semantic pass), then release the
    // corpus-wide passes' transient full-text working set on EVERY exit.
    await cancelAndAwaitEagerFlush();
    evictDocTexts();
  }
}

async function runIngestBodyInner(
  files: IngestFile[],
  signal: AbortSignal | undefined,
  spawnOrigin: Vec3,
  initialDocumentCount: number,
): Promise<boolean> {
  const store = useGraphStore.getState;

  resetIngestReuse();
  // (a) route by extension; unsupported → ignored tray
  const routed = routeIngestFiles(files);

  // (b) content ids; duplicates (within the drop or vs the store) → cached
  const { pending, retryIncomplete, audioOriginals, audioReAdded, audioScope } =
    await dedupeAndHashFiles(routed, signal);
  if (pending.length === 0 && !retryIncomplete && audioOriginals.size === 0 && !audioReAdded) {
    return false;
  }
  setDerivedPassesIncomplete(true);

  // As soon as the real content IDs are known, rows can be played, favorited
  // and added to a crate while the slower model requests run.
  if (audioScope.size) setPendingAudioTags(audioScope);

  const releaseAudio = Array.from(audioOriginals, ([id, original]) => holdOriginalForPlayback(id, original));
  let misses: PendingFile[];
  let pool: ReturnType<typeof getPool>;
  try {
    // (c) IndexedDB cache lookup (persistence subsystem)
    misses = await hydrateCachedFiles(pending, spawnOrigin, signal);

    // (d) parse misses — pdf via parsePdf (dedicated worker or its main-thread
    // fallback), everything else in the pool
    pool = getPool();
    await parseAndCommitMisses(misses, pool, spawnOrigin, signal);

    if (documentNodes().length === 0) {
      store().setPhase('idle');
      return false;
    }

    await analyzeAudioNodes(signal, [], audioOriginals, audioScope);
  } finally {
    for (const release of releaseAudio) release();
  }

  // (e) lexical aggregation over the WHOLE corpus (idf + title mentions
  // are corpus-wide, so every drop rebuilds them)
  const { lexEdges, boilerplate, complete: lexicalComplete } = await runLexicalPass(pool, signal);
  if (lexicalComplete) await runPreliminaryLexicalClusters(lexEdges, signal);

  // (f) embeddings for docs that still need a vector. hasDocTextSync counts
  // evicted-but-persisted text as readable (runLexicalPass just rehydrated it).
  const embedTargets = documentNodes().filter(
    (n) =>
      n.fileType !== 'audio' &&
      n.status !== 'unreadable' &&
      !docVectorStore.has(n.id) &&
      hasDocTextSync(n.id),
  );
  if (embedTargets.length > 0) {
    store().setPhase('embedding');
    await runEmbeddingPass(pool, embedTargets, boilerplate, signal);
    store().setModelProgress(null);
  }
  throwIfAborted(signal);

  // (f2) eager KB flush: the parse + embed work of THIS drop reaches
  // IndexedDB now, not 1.5s after 'ready' — a tab closed mid-run re-drops as
  // cache hits instead of re-parsing.
  await startEagerFlush(
    misses.map((p) => p.id),
    signal,
  );

  // (g) semantic edges + Louvain clustering over the full edge set
  const insightsAreCurrent = await runSemanticPass(lexEdges, signal);

  await clusterAudioGraph(signal);

  // (h) synthesize topic concept nodes (spec §5.4)
  synthesizeTopicNodes();

  // Stop any remaining pre-clustering eager-flush chunks and wait for any
  // committing transaction BEFORE publishing 'ready' or calling saveSession(),
  // so stale pre-clustering snapshots can never race with finalized nodes.
  await cancelAndAwaitEagerFlush(true);
  cleanUnchangedEagerFlushedDocs();

  store().setCorpusHash(await computeCorpusHash());
  store().setPhase('ready');

  // Persist the completed uploaded corpus immediately, so quitting right after
  // ingest still restores these files on the next launch. (The wrapper's
  // finally evicts the passes' text working set after this save confirms.)
  await saveSession();
  setDerivedPassesIncomplete(!lexicalComplete || !insightsAreCurrent);
  return lexicalComplete && insightsAreCurrent && documentNodes().length > initialDocumentCount;
}

// ---------------------------------------------------------------------------
// public API
// ---------------------------------------------------------------------------

/**
 * Settle the UI after a cancelled ingest run: whatever chips/progress the run
 * left behind are cleared, and docs committed before the abort landed stay in
 * the graph (the next drop re-runs the corpus-wide passes over them anyway).
 */
function settleCancelledIngest(): void {
  const store = useGraphStore.getState;
  // Snapshot BEFORE the tray is cleared: still-pending files become 'skipped'
  // entries and existing failures are kept, so the report is the only place
  // the cancelled run's problems survive.
  publishIngestReport({ cancelled: true });
  store().setModelProgress(null); // an OCR/model banner must not outlive the run
  store().clearIngestTray();
  const { phase } = store();
  // A run cancelled before it changed phase — or after an earlier cancelled
  // run in the same batch already settled the strip — has nothing to announce.
  if (phase === 'idle' || phase === 'ready') return;
  store().setPhase(documentNodes().length > 0 ? 'ready' : 'idle');
  useUiStore.getState().pushToast('Ingest cancelled.', 'info');
}

/** Say when saved results stood in for analysis, so a fast re-read is visibly deliberate. */
function announceLibraryReuse(files: IngestFile[]): void {
  const { reused, total } = consumeIngestReuse();
  // The demo corpus and other generated sources are not a library the user keeps.
  if (
    reused === 0 ||
    total === 0 ||
    files.every((file) => file.reconstructable || file.lastModified === undefined)
  ) {
    return;
  }
  const noun = files.some((file) => file.fileType === 'audio') ? 'track' : 'file';
  const plural = (n: number) => `${n} ${noun}${n === 1 ? '' : 's'}`;
  const fresh = total - reused;
  useUiStore.getState().pushToast(
    fresh > 0
      ? `Reused saved results for ${plural(reused)} from your library; ${fresh} new or changed ${fresh === 1 ? `${noun} was` : `${noun}s were`} analyzed.`
      : `All ${plural(reused)} came from your saved library; nothing needed re-analyzing.`,
    'info',
  );
}

/**
 * Serializes runs via the shared FIFO run-queue (runQueue.ts): a drop during
 * an active run — or an in-flight import/snapshot-restore (exportImport.ts,
 * session.ts route through the same `enqueueRun`) — queues after it, so
 * these mutations of shared graph/runtime-store/layout state can never
 * interleave.
 *
 * Cancellable via the ProgressStrip's Cancel button (ingestCancellation.ts).
 * The controller is registered at enqueue time, not run start, so cancelling
 * also flushes drops still queued behind the running run — enqueueRun skips
 * them before they start.
 */
export function ingestFiles(files: IngestFile[]): Promise<void> {
  // Load the audio models while the drop is hashed and parsed, not after.
  if (files.some((f) => f.fileType === 'audio')) preloadAudioModels();
  // A document-only drop must not share the machine with the app-open audio warmup.
  else stopSpeculativeAudioPreload();
  const spawnOrigin = snapshotIngestOrigin({
    flat: useUiStore.getState().dims === 2,
  });
  const controller = new AbortController();
  registerIngestAbort(controller);
  const run = enqueueRun(() => runIngest(files, controller.signal, spawnOrigin), {
    signal: controller.signal,
  })
    // Snapshot the run's ignored/failed/capped files into the persistent
    // report the moment the run settles (cancellation publishes inside
    // settleCancelledIngest instead, before the tray is cleared).
    .then((changed) => {
      publishIngestReport();
      if (changed) useGraphStore.getState().markIngestSuccessful();
      announceLibraryReuse(files);
    })
    .catch((err) => {
      // Cancellation is a user action, not a failure — settle the returned
      // promise cleanly so fire-and-forget drops and loadDemoCorpus don't
      // surface it as an error.
      if (controller.signal.aborted) {
        settleCancelledIngest();
        return;
      }
      publishIngestReport();
      throw err;
    })
    .finally(() => clearIngestAbort(controller));
  // Attached separately from the returned promise so a caller that doesn't
  // itself .catch() the result (e.g. a fire-and-forget drop) doesn't produce
  // an unhandled rejection warning; it doesn't change what `run` resolves to.
  run.catch((err) => console.error('ingest run failed', err));
  return run;
}

/**
 * Removes documents from the knowledge bank: graph, layout, runtime stores,
 * AND the IndexedDB cache (text + embeddings are deleted from this browser).
 * Queues behind any in-flight ingest/import/restore run.
 */
export function removeDocuments(ids: string[]): Promise<void> {
  // Resolve the display label NOW: the SidePanel closes optimistically, and
  // by the time a failure surfaces the node may be half-gone from the store.
  const g = useGraphStore.getState();
  const label =
    ids.length === 1
      ? `'${g.nodes[g.nodeIndex[ids[0]]]?.title ?? nameOfDoc.get(ids[0]) ?? ids[0]}'`
      : `${ids.length} documents`;
  const run = enqueueRun(() => runRemove(ids));
  run.catch((err) => {
    console.error('document removal failed', err);
    useUiStore
      .getState()
      .pushToast(
        `Couldn't remove ${label} — the graph may be out of sync. Reload to recover.`,
        'warning',
      );
  });
  return run;
}

/**
 * Apply one watched-folder diff as a single queued mutation. New revisions are
 * ingested before their superseded/removed node ids are dropped, so a changed
 * one-file corpus never flashes through an empty reset state.
 */
export interface WatchedReplacement {
  oldId: string;
  newId: string;
}

export function reconcileWatchedFiles(
  files: IngestFile[],
  removeIds: string[],
  replacements: WatchedReplacement[] = [],
  expectedIds: string[] = [],
): Promise<string[]> {
  const run = enqueueRun(async () => {
    const changed =
      files.length > 0
        ? await runIngest(
            files,
            undefined,
            // Canvas-center origin resolved WITHOUT touching the pending
            // gesture origin — a user's Add click (file picker still open)
            // must not be consumed by a background watcher event.
            resolveIngestOrigin({
              flat: useUiStore.getState().dims === 2,
              pending: null,
            }),
            { background: true },
          )
        : false;
    const present = new Set(documentNodes().map((node) => node.id));
    const acceptedIds = expectedIds.filter((id) => present.has(id));
    const supersededIds = replacements
      .filter(({ newId }) => present.has(newId))
      .map(({ oldId }) => oldId);
    const removing = [...new Set([...removeIds, ...supersededIds])];
    if (removing.length > 0) await runRemove(removing);
    publishIngestReport();
    if (changed) useGraphStore.getState().markIngestSuccessful();
    return acceptedIds;
  });
  run.catch((error) => console.error('watched-folder reconciliation failed', error));
  return run;
}

export function rebuildEmbeddings(): Promise<void> {
  return enqueueRun(runEmbeddingRebuild).catch((err: unknown) => {
    console.error('embedding rebuild failed', err);
    useUiStore
      .getState()
      .pushToast('Embedding rebuild failed — re-add affected documents to retry.', 'warning');
    throw err;
  });
}

/** Fetches /demo/manifest.json + files (bundled by the UI) and ingests them. */
export async function loadDemoCorpus(): Promise<void> {
  const res = await fetchDemoManifest();
  if (!res.ok) throw new Error(`demo manifest failed: HTTP ${res.status}`);
  const manifest = (await res.json()) as { files: string[]; generated?: { count?: unknown } };
  const fetched = await Promise.all(
    manifest.files.map(async (name): Promise<IngestFile | null> => {
      const fileRes = await fetch(`/demo/${encodeURIComponent(name)}`);
      if (!fileRes.ok) return null;
      // arrayBuffer, NOT text(): the demo corpus includes binary formats
      // (pdf/docx/pptx) that a text decode round-trip would corrupt.
      const bytes = await fileRes.arrayBuffer();
      return {
        fileId: crypto.randomUUID(),
        name,
        path: `demo/${name}`,
        fileType: routeFile(name) ?? 'other',
        bytes,
      };
    }),
  );
  const generatedCount = manifest.generated?.count;
  const generated =
    typeof generatedCount === 'number' && Number.isInteger(generatedCount) && generatedCount > 0
      ? createGeneratedDemoDocuments(generatedCount)
      : [];
  const files = [...fetched.filter((f): f is IngestFile => f !== null), ...generated];
  if (files.length > 0) await ingestFiles(files);
}

/** Synthesizes a short clip pack in the browser and ingests it. */
export async function loadDemoAudio(): Promise<void> {
  const files = createAudioDemoFiles();
  if (files.length > 0) await ingestFiles(files);
}

/** Embeds a search query to a unit vector (used by the search subsystem). */
export async function embedQuery(text: string, signal?: AbortSignal): Promise<Float32Array> {
  wireModelProgress();
  const done = await getPool().request<EmbedQueryDone>(
    {
      requestId: 0,
      type: 'embedQuery',
      text: embeddingQueryText(text, useSettingsStore.getState().embeddingQueryStyle),
    },
    undefined,
    signal ? { signal } : undefined,
  );
  return done.vector;
}

/** Analyze older/restored tracks on demand and rebuild their relationships. */
export function analyzeAudioCorpus(forceIds: string[] = [], signal?: AbortSignal): Promise<void> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) abort();
  signal?.addEventListener('abort', abort, { once: true });
  registerIngestAbort(controller);
  const analysisSignal = controller.signal;
  return enqueueRun(
    async () => {
      try {
        await analyzeAudioNodes(analysisSignal, forceIds);
        const { lexEdges } = await runLexicalPass(getPool(), analysisSignal);
        await runSemanticPass(lexEdges, analysisSignal);
        await clusterAudioGraph(analysisSignal);
        synthesizeTopicNodes();
      } finally {
        try {
          useGraphStore.getState().setPhase(documentNodes().length ? 'ready' : 'idle');
          if (!analysisSignal.aborted) {
            await cancelAndAwaitEagerFlush();
            await saveSession();
          }
        } finally {
          evictDocTexts();
        }
      }
    },
    { signal: analysisSignal },
  ).finally(() => {
    signal?.removeEventListener('abort', abort);
    clearIngestAbort(controller);
  });
}
