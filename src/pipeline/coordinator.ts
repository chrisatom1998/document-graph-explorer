import { MUSIC_EDGE_KINDS } from '../audio/musicEdgeKinds';
import { quickMusic } from '../audio/quickMusic';
import { beginMusicJob, isCurrentMusicJob, finishMusicJob, updateMusicJob, cancelAllMusicJobs, cancelMusicJob, useMusicJobs } from '../store/musicJobs';
import { mergedDjLabel, sanitizeConfirmedDjTags, type ConfirmedDjTags } from '../audio/djTags';
import { buildTitleEdges } from '../graph/titleLinks';
import { fusionPresentation } from '../audio/fusionPresentation';
import { fusionConfiguration, installedFusionIdentity } from '../audio/fusionRelease';
import { recognitionConfiguration } from '../audio/recognition';
import { INSTRUMENT_ANALYSIS_REVISION, TEMPO_ANALYSIS_REVISION, KEY_ANALYSIS_REVISION } from '../audio/musicTypes';
import { assertAudioContent } from '../audio/parseAudio';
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
 */

import { createMusicCacheContext } from '../audio/musicAnalysisCache';
import { INSTRUMENT_LABELS } from '../audio/instrumentLabels';
import { sanitizeSoundReviews, type SoundReview } from '../audio/recognition';
import { canonicalReviewLabel, latestSoundReview } from '../audio/soundReviewIdentity';
import { sanitizeSoundTagFixes, SOUND_TAG_FIX_LIMIT, type SoundTagFix } from '../audio/soundTagFixes';
import { getOriginal } from '../persistence/originals';
import {
  DUP_SIM_THRESHOLD,
  EMBED_DIMS,
  ENTITY_EDGE_MIN_SHARED,
  ENTITY_EDGES_PER_DOC,
  KEYWORD_EDGE_MIN_SHARED,
  KEYWORD_EDGES_PER_DOC,
  MAX_EMBED_TEXT_BYTES,
  MAX_NODES,
  MIN_MENTION_TITLE_LEN,
  SIM_RELATIVE_MARGIN,
  SIM_THRESHOLD,
  SIM_TOP_K,
  TFIDF_TOP_N,
} from '../config';
import { embeddingQueryText } from '../ai/embeddingPolicy';
import { estimateStorage, formatStorageSummary, storagePressure } from '../persistence/quota';
import type {
  AggRequest,
  AggResponse,
  DocNode,
  DuplicatePair,
  Edge,
  FileStatus,
  FileType,
  IngestFile,
  LexicalDocInput,
  LinkRef,
  PoolResponse,
} from '../model/types';
import { routeFile, routeFileWithSniff } from '../ingest/fileRouter';
import { repoArtifactReason } from '../ingest/repoArtifacts';
import {
  layoutAddNodes,
  layoutReheat,
  layoutReset,
  layoutSetClusters,
  layoutSetLinks,
} from '../layout/layoutBridge';
import {
  deleteDocsFromCache,
  deleteGraphFromCache,
  lookupDocCache,
  reportPersistenceUnavailable,
  saveDocsToCache,
} from '../persistence/cache';
import { hasDocumentRecord, rememberLibraryFiles } from '../persistence/library';
import { deleteOriginals, putOriginalIfMissing } from '../persistence/originals';
import { saveSession } from '../persistence/sessionSave';
import {
  markActiveCorpusEmpty,
  unreferencedDocumentIds,
} from '../persistence/corpusRepository';
import { mimeForFilename } from '../util/fileMime';
import { computeLocalClusterNames } from '../graph/clusterNaming';
import { truncateToBytes } from '../util/bytes';
import { getNodePosition } from '../scene/positionBuffer';
import { useGraphStore } from '../store/graphStore';
import {
  captureDirtyDocs,
  chunkStore,
  clearRuntimeStores,
  dirtyDocIds,
  docLinksStore,
  docVectorStore,
  markDocsClean,
  markDocsDirty,
  mdLinkTargetsStore,
  textStore,
} from '../store/runtimeStores';
import {
  evictDocTexts,
  forgetPersistedDocs,
  getDocTexts,
  hasDocTextSync,
  markDocsPersisted,
} from '../store/textHydration';
import { useChatStore } from '../store/chatStore';
import { cancelChat } from '../chat/chatCancellation';
import { useSettingsStore } from '../store/settingsStore';
import { useUiStore } from '../store/uiStore';
import { getPool, type WorkerPool } from '../workers/pool';
import { stripBoilerplate } from './boilerplate';
import { documentContentId } from './documentId';
import { chunkText } from './chunker';
import { sha256Hex } from './hash';
import { parsePdf } from './parsers/pdf';
import { clearIngestAbort, registerIngestAbort } from './ingestCancellation';
import { publishIngestReport } from './ingestReport';
import { enqueueRun } from './runQueue';
import { stopSpeculativeAudioPreload } from '../audio/speculativePreload';
import { prefersReducedMotion } from '../util/motion';
import {
  beginIngestBirth,
  endIngestBirth,
  resolveIngestOrigin,
  snapshotIngestOrigin,
  type Vec3,
} from '../scene/ingestBirth';
import { addToSemanticIndex, edgesFromIndex, type SemanticIndex } from './similarity';
import { synthesizeTopicNodes } from './topicNodes';
import { selectFallbackTopics } from './topics';
import { createAudioDemoFiles } from '../demo/audioDemo';
import { createGeneratedDemoDocuments } from '../demo/generatedDocuments';
import { fetchDemoManifest } from '../demo/manifest';

export { enqueueRun };

type ParseDone = Extract<PoolResponse, { type: 'parse:done' }>;
type EmbedBatchDone = Extract<PoolResponse, { type: 'embedBatch:done' }>;
type EmbedQueryDone = Extract<PoolResponse, { type: 'embedQuery:done' }>;
type LexicalDone = Extract<AggResponse, { type: 'lexical:done' }>;
type SemanticDone = Extract<AggResponse, { type: 'semantic:done' }>;
type ClusterDone = Extract<AggResponse, { type: 'cluster:done' }>;

// fly-in origin is the drop / Add / canvas-center point (ingestBirth).

// ---------------------------------------------------------------------------
// aggregator worker client (single dedicated worker)
// ---------------------------------------------------------------------------

// Corpus-wide lexical/semantic passes are CPU-bound and bounded by MAX_NODES
// (no model-load step, unlike the embed pool) — generous relative to any
// realistic corpus size, but finite so a wedged worker can't hang the
// serialized run queue forever. Sits between pool.ts's PARSE_REQUEST_TIMEOUT_MS
// (30s, comparably cheap per-file work) and EMBED_REQUEST_TIMEOUT_MS (180s,
// which pays for model load) for a similar-order-of-magnitude, corpus-wide pass.
// Scaled by corpus size: the corpus-wide passes grow with document count, so a
// flat budget that is generous at 200 docs is a false alarm at 2000. The base
// covers fixed costs; the per-doc term tracks the work itself; the ceiling
// keeps a genuinely wedged worker from hanging the run queue indefinitely.
const AGG_BASE_TIMEOUT_MS = 60_000;
const AGG_PER_DOC_TIMEOUT_MS = 30;
const AGG_MAX_TIMEOUT_MS = 300_000;

function aggTimeoutFor(msg: AggRequest): number {
  const count =
    msg.type === 'lexical' ? msg.docs.length : msg.type === 'music' ? msg.nodes.length : msg.ids.length;
  return Math.min(AGG_MAX_TIMEOUT_MS, AGG_BASE_TIMEOUT_MS + AGG_PER_DOC_TIMEOUT_MS * count);
}

let aggWorker: Worker | null = null;
let aggNextRequestId = 1;
const aggPending = new Map<
  number,
  {
    resolve: (response: AggResponse) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  onProgress?: (msg: Extract<AggResponse, { type: 'semantic:progress' }>) => void;
}
>();

function failAllPending(error: Error): void {
  for (const [id, entry] of [...aggPending]) {
    aggPending.delete(id);
    clearTimeout(entry.timer);
    entry.reject(error);
  }
}

/**
 * Reject everything in flight and drop the worker so the next request respawns
 * a clean one. Used for crashes, undecodable messages, and timeouts alike —
 * in every case the worker's state can no longer be trusted.
 */
function discardAggregator(error: Error): void {
  failAllPending(error);
  aggWorker?.terminate();
  aggWorker = null;
}

function ensureAggregator(): Worker {
  if (aggWorker) return aggWorker;
  aggWorker = new Worker(new URL('../workers/aggregator.worker.ts', import.meta.url), {
    type: 'module',
  });
  aggWorker.onmessage = (ev: MessageEvent<AggResponse>) => {
    const msg = ev.data;
    const entry = aggPending.get(msg.requestId);
    if (!entry) return;

    if (msg.type === 'semantic:progress') {
      entry.onProgress?.(msg);
      return;
    }

    aggPending.delete(msg.requestId);
    clearTimeout(entry.timer);
    if (msg.type === 'error') entry.reject(new Error(msg.message));
    else entry.resolve(msg);
  };
  aggWorker.onerror = (ev: ErrorEvent) => {
    discardAggregator(new Error(ev.message || 'aggregator worker crashed'));
  };
  aggWorker.onmessageerror = () => {
    // A message that couldn't be structured-cloned/decoded leaves whatever
    // request it was replying to (and every OTHER pending request on this
    // worker — we can no longer trust its state) hanging forever without
    // this: reject everything in flight and respawn, same as a crash.
    discardAggregator(new Error('aggregator worker message could not be decoded'));
  };
  return aggWorker;
}

function abortError(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  return reason instanceof Error
    ? reason
    : new DOMException('The operation was aborted.', 'AbortError');
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError(signal);
}

function aggRequest<T extends AggResponse>(
  msg: AggRequest,
  transfer?: Transferable[],
  options?: {
    signal?: AbortSignal;
    onProgress?: (msg: Extract<AggResponse, { type: 'semantic:progress' }>) => void;
  },
): Promise<T> {
  const signal = options?.signal;
  if (signal?.aborted) return Promise.reject(abortError(signal));
  const worker = ensureAggregator();
  const requestId = aggNextRequestId;
  aggNextRequestId += 1;
  const payload = { ...msg, requestId } as AggRequest;
  const timeoutMs = aggTimeoutFor(msg);
  return new Promise<T>((resolve, reject) => {
    // A timeout means this worker is wedged, so tear it down rather than just
    // rejecting the request. The worker is single-threaded: leaving it running
    // starves every later lexical/semantic/cluster pass behind the stuck one,
    // so a single timeout used to cascade into permanent failure that only a
    // reload cleared. Runs are serialized by the queue, so there is at most one
    // request in flight and effectively nothing else to take down with it.
    const timer = setTimeout(() => {
      if (!aggPending.has(requestId)) return;
      discardAggregator(
        new Error(`aggregator worker request timed out after ${timeoutMs}ms`),
      );
    }, timeoutMs);
    const onAbort = signal
      ? () => {
          if (!aggPending.has(requestId)) return;
          // A cancelled corpus-wide pass is pure CPU burn with no model state
          // to protect (unlike the embed pool) — discard the worker outright
          // rather than letting it run to completion under the next ingest.
          discardAggregator(abortError(signal));
        }
      : null;
    // Detach the abort listener however the request settles, so a shared
    // per-run signal doesn't accumulate dead listeners.
    const settled =
      <A,>(fn: (arg: A) => void) =>
      (arg: A): void => {
        if (signal && onAbort) signal.removeEventListener('abort', onAbort);
        fn(arg);
      };
    if (signal && onAbort) signal.addEventListener('abort', onAbort);
    aggPending.set(requestId, {
      // correlated by requestId at runtime; caller asserts the subtype
      resolve: settled(resolve) as unknown as (response: AggResponse) => void,
      reject: settled(reject),
      timer,
      onProgress: options?.onProgress,
    });
    try {
      if (transfer && transfer.length > 0) worker.postMessage(payload, transfer);
      else worker.postMessage(payload);
    } catch (error) {
      const entry = aggPending.get(requestId);
      aggPending.delete(requestId);
      clearTimeout(timer);
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
      const err = error instanceof Error ? error : new Error(String(error));
      if (entry) entry.reject(err);
      else reject(err);
    }
  });
}

// ---------------------------------------------------------------------------
// per-run bookkeeping
// ---------------------------------------------------------------------------

/**
 * Lexical metadata (term frequencies, original filename) lives outside
 * DocNode; kept per docId for corpus-wide lexical reruns. Docs hydrated
 * from cache are backfilled via a worker 'analyze' pass. Md link targets
 * live in mdLinkTargetsStore instead (they're not recoverable from
 * extracted text, so they're persisted directly rather than backfilled).
 */
interface LexMeta {
  tf: Record<string, number>;
  phraseTf: Record<string, number>;
  totalTerms: number;
  fileName: string;
  /** Top-level symbols defined in a code file (empty for other types). */
  symbols: string[];
}
const lexMeta = new Map<string, LexMeta>();

/** docId -> ephemeral ingest fileId/name of the CURRENT run (status chips). */
const fileIdOfDoc = new Map<string, string>();
const nameOfDoc = new Map<string, string>();
// Parsed documents and vectors can survive a cancelled/failed corpus pass.
// Keep duplicate re-drops retryable until all derived connections are current.
let derivedPassesIncomplete = false;
/** Files in the latest ingest run whose saved results were reused instead of re-analysed. */
let ingestReuse = { reused: 0, total: 0 };

/**
 * A node id is derived from file content, so a reset followed by adding the
 * same file creates the same id in a different corpus. Track the logical
 * analysis owner separately from that id: cancellation callbacks can keep
 * their completed-evidence ledger only while they still own this corpus/node.
 */
let corpusEpoch = 0;
const audioAnalysisOwners = new Map<string, symbol>();

/**
 * In-flight step (f2) eager IndexedDB flush. Tracked so `saveSession()`,
 * `removeDocuments()`, `resetCorpus()`, or a subsequent flush can abort
 * remaining pre-clustering chunks and await any committing transaction before
 * finalized metadata writes or deletions touch IndexedDB.
 */
let eagerFlushAbort: AbortController | null = null;
let eagerFlushPromise: Promise<void> | null = null;
let eagerFlushUnchangedCleanup: (() => void) | null = null;

function abortEagerFlush(): void {
  const controller = eagerFlushAbort;
  eagerFlushAbort = null;
  eagerFlushUnchangedCleanup = null;
  controller?.abort();
}

async function cancelAndAwaitEagerFlush(preserveCleanup = false): Promise<void> {
  const controller = eagerFlushAbort;
  eagerFlushAbort = null;
  if (!preserveCleanup) eagerFlushUnchangedCleanup = null;
  controller?.abort();
  while (eagerFlushPromise) {
    const inflight = eagerFlushPromise;
    await inflight.catch(() => undefined);
    if (eagerFlushPromise === inflight) break;
  }
}

function cleanUnchangedEagerFlushedDocs(): void {
  const cleanup = eagerFlushUnchangedCleanup;
  eagerFlushUnchangedCleanup = null;
  cleanup?.();
}

function ownsAudioAnalysis(id: string, owner: symbol, epoch: number): boolean {
  return corpusEpoch === epoch && audioAnalysisOwners.get(id) === owner;
}

/** A preview must not overwrite a finished analysis. A cancelled run is not
 * finished: it carries no new evidence, so the next run's preview replaces it
 * instead of leaving "Analysis: cancelled" up while that run is in progress. */
function previewMayReplace(audio: DocNode['audio']): boolean {
  return !audio || audio.stage === 'preview' || audio.recognition?.status === 'cancelled';
}

let modelProgressWired = false;
function wireModelProgress(): void {
  if (modelProgressWired) return;
  modelProgressWired = true;
  const pool = getPool();
  pool.onModelProgress((p) => {
    useGraphStore.getState().setModelProgress({
      kind: 'embedding-model',
      loaded: p.loaded,
      total: p.total,
      note: p.note,
    });
  });
  pool.onWorkerCrash(() => {
    useUiStore
      .getState()
      .pushToast(
        'A background worker crashed and was restarted - processing continues.',
        'warning',
      );
  });
}

// ---------------------------------------------------------------------------
// small helpers
// ---------------------------------------------------------------------------

function basename(path: string): string {
  const normalized = path.replace(/\\/g, '/');
  const slash = normalized.lastIndexOf('/');
  return slash >= 0 ? normalized.slice(slash + 1) : normalized;
}

function parentDir(path: string | undefined): string | undefined {
  if (!path) return undefined;
  const normalized = path.replace(/\\/g, '/');
  const slash = normalized.lastIndexOf('/');
  return slash > 0 ? normalized.slice(0, slash) : undefined;
}

function makeSummary(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > 200 ? `${flat.slice(0, 200).trimEnd()}…` : flat;
}

function documentNodes(): DocNode[] {
  return useGraphStore.getState().nodes.filter((n) => n.kind === 'document');
}

/** Music edges for the current tracks. Version matching works to a time budget per rebuild, so a large library
 * gets its remaining duplicate and remix checks from follow-up rebuilds, queued behind other graph work. */
let musicVersionWorkPending = false;
async function refreshMusicEdges(nodes: DocNode[], edges: Edge[]): Promise<Edge[]> {
  const epoch = corpusEpoch;
  const audio = nodes.filter(n => n.fileType === 'audio' && n.audio);
  if (!audio.length) {
    musicVersionWorkPending = false;
    return edges.filter(edge => edge.authored || !(MUSIC_EDGE_KINDS as readonly string[]).includes(edge.kind));
  }
  // Keep similarity and version alignment off the UI thread. Documents without
  // audio cannot contribute music links and need not be cloned into the worker.
  const result = await aggRequest<Extract<AggResponse, {type:'music:done'}>>({
    requestId: 0, type: 'music', nodes: audio, edges,
  });
  if (epoch !== corpusEpoch) throw new DOMException('Audio graph was replaced.', 'AbortError');
  musicVersionWorkPending = result.pending;
  if (result.pending) scheduleVersionCatchUp();
  return result.edges;
}
let versionCatchUp: ReturnType<typeof setTimeout> | undefined;
/** Coalesce completed audio results and version catch-up into one worker rebuild,
 * then refresh clusters and persist the same graph snapshot. */
export function scheduleVersionCatchUp(): void {
  if (versionCatchUp) return;
  versionCatchUp = setTimeout(() => void enqueueRun(async () => {
    versionCatchUp = undefined;
    const current = useGraphStore.getState();
    if (!current.nodes.length) return;
    const updated = await refreshMusicEdges(documentNodes(), current.edges);
    current.setEdges(updated); layoutSetLinks(toLinkInput(updated)); layoutReheat(.5);
    if (musicVersionWorkPending) return;
    await clusterAudioGraph();
    await cancelAndAwaitEagerFlush();
    await saveSession();
  }).catch(error => console.error('Version link update failed', error)), 300);
}

function toLinkInput(edges: Edge[]): { source: string; target: string; weight: number }[] {
  return edges.map((e) => ({ source: e.source, target: e.target, weight: e.weight }));
}

// ---------------------------------------------------------------------------
// ingest flow
// ---------------------------------------------------------------------------

interface PendingFile {
  file: IngestFile;
  fileType: FileType;
  id: string; // content hash = DocNode id
  relPath: string; // folder-relative path, or the bare filename
  /**
   * Exact ingested bytes, snapshotted BEFORE the parse step transfers (and
   * detaches) file.bytes — this is what "Open original file" hands back.
   */
  original: Blob;
}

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

  ingestReuse = { reused: 0, total: 0 };
  // (a) route by extension; unsupported → ignored tray
  const routed: { file: IngestFile; fileType: FileType }[] = [];
  for (const file of files) {
    const artifact = repoArtifactReason(file.name);
    if (artifact) {
      store().addIgnored(file.path ?? file.name, artifact);
      continue;
    }
    // A remembered library file was routed when it was first read.
    const fileType = file.knownId || file.fileType === 'audio' ? file.fileType : routeFileWithSniff(file.name, file.bytes);
    if (!fileType) {
      store().addIgnored(file.path ?? file.name, 'unsupported type');
      continue;
    }
    if (fileType === 'audio' && !file.knownId) {
      try { assertAudioContent(file.bytes); }
      catch (error) {
        store().addIgnored(file.path ?? file.name, (error as Error).message);
        continue;
      }
    }
    store().setFileStatus({ fileId: file.fileId, name: file.name, path: file.path, stage: 'queued' });
    routed.push({ file, fileType });
  }

  // (b) content ids; duplicates (within the drop or vs the store) → cached
  const seenIds = new Set<string>();
  const pending: PendingFile[] = [];
  let retryIncomplete = false;
  const audioOriginals = new Map<string, { blob: Blob; name: string }>();
  // Remembered audio is not re-read, but re-adding it still finishes an analysis that stopped early.
  let audioReAdded = false;
  // Only the tracks in this drop are analyzed; the rest of the library keeps its results.
  const audioScope = new Set<string>();
  const remembered: Parameters<typeof rememberLibraryFiles>[0] = [];
  for (const routedFile of routed) {
    let { file } = routedFile;
    const { fileType } = routedFile;
    // hashing a large drop takes real time — bail between files, not after
    throwIfAborted(signal);
    const relPath = file.path ?? file.name;
    let id: string;
    if (file.knownId && (seenIds.has(file.knownId) || store().nodeIndex[file.knownId] !== undefined || await hasDocumentRecord(file.knownId))) {
      // Unchanged library file: its stored record (and original) stand in for the bytes.
      id = file.knownId;
    } else {
      if (file.knownId) {
        // The stored record vanished since the lookup: read the file after all.
        try {
          file = { ...file, bytes: await file.readBytes!(), knownId: undefined };
        } catch (error) {
          store().addIgnored(relPath, error instanceof Error ? error.message : 'could not be read');
          store().setFileStatus({ fileId: file.fileId, name: file.name, path: file.path, stage: 'error', error: 'Could not read the file' });
          continue;
        }
      }
      id = await documentContentId(relPath, file.bytes);
      if (file.lastModified !== undefined && file.bytes.byteLength > 0 && !file.reconstructable) {
        remembered.push({ path: relPath, size: file.bytes.byteLength, lastModified: file.lastModified, docId: id, fileType });
      }
    }
    // Reconstructable sources (generated demo docs) skip original retention:
    // their bytes rebuild on demand, so an empty Blob stands in and the
    // thousands of redundant IndexedDB original-writes never happen. A
    // remembered library file's original is already stored.
    const original = file.reconstructable || file.knownId
      ? new Blob([])
      : new Blob([file.bytes], { type: mimeForFilename(file.name) });
    if (fileType === 'audio') {
      audioScope.add(id);
      if (file.knownId) audioReAdded = true;
      else audioOriginals.set(id, { blob: original, name: file.name });
      fileIdOfDoc.set(id, file.fileId);
      nameOfDoc.set(id, file.name);
    }
    if (seenIds.has(id) || store().nodeIndex[id] !== undefined) {
      // known doc — backfill the original if it predates original retention
      if (!file.reconstructable && !file.knownId) void putOriginalIfMissing(id, file.name, original);
      const existing = store().nodes[store().nodeIndex[id]];
      if (existing && derivedPassesIncomplete) retryIncomplete = true;
      if (
        existing &&
        existing.status !== 'unreadable' &&
        !docVectorStore.has(id) &&
        hasDocTextSync(id)
      ) {
        // Parsing commits before embedding. Re-adding after a failed or
        // cancelled embed must resume indexing rather than stop at dedupe.
        retryIncomplete = true;
        fileIdOfDoc.set(id, file.fileId);
        nameOfDoc.set(id, file.name);
      }
      store().setFileStatus({ fileId: file.fileId, name: file.name, path: file.path, stage: 'cached' });
      ingestReuse.reused += 1;
      continue;
    }
    seenIds.add(id);
    pending.push({ file, fileType, id, relPath, original });
  }
  void rememberLibraryFiles(remembered);
  ingestReuse.total = routed.length;
  if (pending.length === 0 && !retryIncomplete && audioOriginals.size === 0 && !audioReAdded) return false;
  derivedPassesIncomplete = true;

  // (c) IndexedDB cache lookup (persistence subsystem)
  const lookups = await Promise.all(
    pending.map(async (p) => ({
      p,
      cached: await lookupDocCache(p.id).catch(() => undefined),
    })),
  );
  throwIfAborted(signal);
  const misses: PendingFile[] = [];
  for (const { p, cached } of lookups) {
    fileIdOfDoc.set(p.id, p.file.fileId);
    nameOfDoc.set(p.id, p.file.name);
    if (!cached) {
      misses.push(p);
      continue;
    }
    const dropped = layoutAddNodes([{ id: p.id, cluster: cached.node.cluster, spawn: spawnOrigin }]);
    if (dropped.length > 0) {
      store().addIgnored(p.file.path ?? p.file.name, `node limit reached (${MAX_NODES} max)`);
      store().setFileStatus({
        fileId: p.file.fileId,
        name: p.file.name,
        path: p.file.path,
        stage: 'error',
        error: `Node limit reached (${MAX_NODES} max)`,
      });
      continue;
    }
    store().addNodes([cached.node]);
    textStore.set(p.id, cached.text);
    markDocsPersisted([p.id]); // this record was just read FROM the DB
    chunkStore.set(p.id, {
      texts: cached.chunkTexts,
      vectors: cached.chunkVectors,
      dims: EMBED_DIMS,
    });
    if (cached.docVector) docVectorStore.set(p.id, cached.docVector);
    mdLinkTargetsStore.set(p.id, cached.mdLinkTargets);
    docLinksStore.set(p.id, cached.docLinks);
    if (!p.file.reconstructable && !p.file.knownId) void putOriginalIfMissing(p.id, p.file.name, p.original);
    store().setFileStatus({ fileId: p.file.fileId, name: p.file.name, path: p.file.path, stage: 'cached' });
    ingestReuse.reused += 1;
  }

  // (d) parse misses — pdf via parsePdf (dedicated worker or its main-thread
  // fallback), everything else in the pool
  const pool = getPool();
  if (misses.length > 0) {
    store().setPhase('parsing');
    // A parsed doc waiting to be committed to the graph/layout/runtime stores.
    // Parsing runs concurrently across the pool, but commits are flushed in
    // fixed-size groups so a large drop makes ~tens of store/layout updates
    // instead of one per file (each store action clones growing arrays/maps,
    // so per-file commits are quadratic on a 2,500-doc corpus).
    interface ParsedResult {
      p: PendingFile;
      doc: ParseDone['doc'];
      pdfLinks: LinkRef[];
    }
    store().setFileStatuses(
      misses.map((p) => ({ fileId: p.file.fileId, name: p.file.name, path: p.file.path, stage: 'parsing' as const })),
    );
    const parseTasks = misses.map(async (p): Promise<ParsedResult> => {
      throwIfAborted(signal);
      let done: ParseDone;
      // pdf.js extracts labelled links from the annotation layer; the worker's
      // 'analyze' path can't (it only sees text), so carry them across here.
      let pdfLinks: LinkRef[] = [];
      if (p.fileType === 'pdf') {
        const pdf = await parsePdf(p.file.bytes, p.file.name, {
          signal,
          onOcrProgress: (completed, total) => {
            store().setModelProgress({
              kind: 'ocr',
              loaded: completed,
              total,
              note:
                completed === 0
                  ? `Preparing OCR for ${p.file.name}`
                  : `OCR ${p.file.name} — page ${completed} of ${total}`,
            });
          },
        });
        pdfLinks = pdf.links;
        done = await pool.request<ParseDone>(
          {
            requestId: 0,
            type: 'analyze',
            fileId: p.file.fileId,
            name: p.file.name,
            path: p.file.path,
            fileType: p.fileType,
            docId: p.id,
            title: pdf.title,
            text: pdf.text,
            status: pdf.status,
            warning: pdf.warning,
          },
          undefined,
          { signal },
        );
      } else {
        done = await pool.request<ParseDone>(
          {
            requestId: 0,
            type: 'parse',
            fileId: p.file.fileId,
            name: p.file.name,
            path: p.file.path,
            fileType: p.fileType,
            bytes: p.file.bytes,
          },
          [p.file.bytes],
          { signal },
        );
      }
      return { p, doc: done.doc, pdfLinks };
    });

    // Commit one parsed result into the runtime stores + layout. Returns the
    // node to add and the placed status, or null when the node-cap was hit.
    const commitParsed = ({ p, doc, pdfLinks }: ParsedResult): { node: DocNode } | null => {
      const dropped = layoutAddNodes([{ id: p.id, cluster: -1, spawn: spawnOrigin }]);
      if (dropped.length > 0) {
        store().addIgnored(p.file.path ?? p.file.name, `node limit reached (${MAX_NODES} max)`);
        store().setFileStatus({
          fileId: p.file.fileId,
          name: p.file.name,
          path: p.file.path,
          stage: 'error',
          error: `Node limit reached (${MAX_NODES} max)`,
        });
        return null;
      }
      lexMeta.set(p.id, {
        tf: doc.tf,
        phraseTf: doc.phraseTf,
        totalTerms: doc.totalTerms,
        fileName: p.file.name,
        symbols: p.fileType === 'code' ? doc.headings : [],
      });
      mdLinkTargetsStore.set(
        p.id,
        p.fileType === 'pdf' ? pdfLinks.map((l) => l.url) : doc.mdLinkTargets,
      );
      docLinksStore.set(p.id, p.fileType === 'pdf' ? pdfLinks : doc.docLinks);
      textStore.set(p.id, doc.text);
      if (!p.file.reconstructable) void putOriginalIfMissing(p.id, p.file.name, p.original);
      const node: DocNode = {
        id: p.id,
        kind: 'document',
        title: doc.title,
        fileType: p.fileType,
        path: p.relPath,
        folderKey: parentDir(p.file.path),
        // Worker-computed TextRank summary; the 200-char head is the fallback
        // for docs where nothing usable was extracted. Cache-restored docs
        // keep their persisted summary, and optional LLM enrichment may still
        // overwrite it later via patchNodes.
        summary: doc.summary || makeSummary(doc.text),
        topics: [],
        entities: doc.entities,
        keywords: [],
        wordCount: doc.wordCount,
        cluster: -1,
        degree: 0,
        status: doc.status,
        warning: doc.warning,
        lastModified: p.file.lastModified,
      };
      return { node };
    };

    // Flush a group of parsed results as a single batch of store updates.
    const flushBatch = (results: ParsedResult[]): void => {
      const nodes: DocNode[] = [];
      const dirtyIds: string[] = [];
      const placed: FileStatus[] = [];
      for (const result of results) {
        const committed = commitParsed(result);
        if (!committed) continue;
        nodes.push(committed.node);
        dirtyIds.push(result.p.id);
        placed.push({
          fileId: result.p.file.fileId,
          name: result.p.file.name,
          path: result.p.file.path,
          stage: 'placed',
        });
      }
      if (nodes.length > 0) {
        store().addNodes(nodes);
        markDocsDirty(dirtyIds);
        store().setFileStatuses(placed);
      }
    };

    // Flush as workers finish rather than retaining every ParseDone until the
    // slowest parser/OCR job settles. Promise callbacks run serially on the
    // main thread, so this shared buffer needs no lock.
    const completed: ParsedResult[] = [];
    let completedFlushTimer: ReturnType<typeof setTimeout> | null = null;
    const flushCompleted = (): void => {
      if (completedFlushTimer !== null) {
        clearTimeout(completedFlushTimer);
        completedFlushTimer = null;
      }
      if (completed.length > 0) flushBatch(completed.splice(0));
    };
    const trackedTasks = parseTasks.map((task) =>
      task.then((result) => {
        completed.push(result);
        if (completed.length >= PARSE_COMMIT_BATCH) {
          flushCompleted();
        } else if (completedFlushTimer === null) {
          // Drain a partial batch promptly so a 40–60-file ingest (or the
          // tail of a larger one) is not held behind one slow OCR/parser.
          completedFlushTimer = setTimeout(() => {
            completedFlushTimer = null;
            if (completed.length > 0) flushBatch(completed.splice(0));
          }, 50);
        }
      }),
    );
    const settled = await Promise.allSettled(trackedTasks);
    flushCompleted();
    // Docs parsed before the abort landed stay committed (finished work is
    // kept); bail before painting the cancellation rejections as error chips.
    throwIfAborted(signal);
    // OCR calls are serialized but parse tasks are concurrent. Clear only
    // after every parse task settles so one PDF cannot erase the next queued
    // PDF's freshly-published progress update.
    if (store().modelProgress?.kind === 'ocr') store().setModelProgress(null);
    settled.forEach((result, i) => {
      if (result.status !== 'rejected') return;
      const p = misses[i];
      const message =
        result.reason instanceof Error ? result.reason.message : String(result.reason);
      // failed files keep an error chip; no ghosted node is added
      store().setFileStatus({
        fileId: p.file.fileId,
        name: p.file.name,
        path: p.file.path,
        stage: 'error',
        error: message,
      });
    });
  }

  if (documentNodes().length === 0) {
    store().setPhase('idle');
    return false;
  }

  await analyzeAudioNodes(signal, [], audioOriginals, audioScope);

  // (e) lexical aggregation over the WHOLE corpus (idf + title mentions
  // are corpus-wide, so every drop rebuilds them)
  const { lexEdges, boilerplate, complete: lexicalComplete } = await runLexicalPass(pool, signal);
  if (lexicalComplete) await runPreliminaryLexicalClusters(lexEdges, signal);

  // (f) embeddings for docs that still need a vector. hasDocTextSync counts
  // evicted-but-persisted text as readable (runLexicalPass just rehydrated it).
  const embedTargets = documentNodes().filter(
    (n) => n.fileType !== 'audio' && n.status !== 'unreadable' && !docVectorStore.has(n.id) && hasDocTextSync(n.id),
  );
  if (embedTargets.length > 0) {
    store().setPhase('embedding');
    await runEmbeddingPass(pool, embedTargets, boilerplate, signal);
    store().setModelProgress(null);
  }
  throwIfAborted(signal);

  // (f2) eager KB flush: the parse + embed work of THIS drop reaches
  // IndexedDB now, not 1.5s after 'ready' — a tab closed mid-run re-drops as
  // cache hits instead of re-parsing. Node snapshots here predate clustering
  // (cluster -1) and enrichment; tracked via eagerFlushAbort/eagerFlushPromise
  // so saveSession(), removeDocuments(), resetCorpus(), or a new flush always
  // cancels remaining chunks and awaits any committing transaction first.
  if (misses.length > 0) {
    await cancelAndAwaitEagerFlush();
    throwIfAborted(signal);
    const flushDocs = misses
      .map((p) => store().nodes[store().nodeIndex[p.id]])
      // parse failures / node-limit drops never entered the store
      .filter((n): n is DocNode => n !== undefined)
      .map((node) => ({
        node,
        text: textStore.get(node.id) ?? '',
        chunkTexts: chunkStore.get(node.id)?.texts ?? [],
        chunkVectors: chunkStore.get(node.id)?.vectors ?? null,
        docVector: docVectorStore.get(node.id) ?? null,
        mdLinkTargets: mdLinkTargetsStore.get(node.id) ?? [],
        docLinks: docLinksStore.get(node.id) ?? [],
      }));
    if (flushDocs.length > 0) {
      const flushEpoch = corpusEpoch;
      const flushController = new AbortController();
      const flushedDirty = captureDirtyDocs();
      const flushedNodeById = new Map(flushDocs.map((d) => [d.node.id, d.node]));
      const flushCommittedIds = new Set<string>();
      const recordCommittedIds = (ids: string[]) => {
        if (corpusEpoch !== flushEpoch) return;
        markDocsPersisted(ids);
        for (const id of ids) flushCommittedIds.add(id);
      };
      eagerFlushAbort = flushController;
      eagerFlushUnchangedCleanup = () => {
        if (corpusEpoch !== flushEpoch || flushCommittedIds.size === 0) return;
        const unchanged = new Map<string, number>();
        const state = store();
        for (const id of flushCommittedIds) {
          const gen = flushedDirty.get(id);
          if (gen === undefined) continue;
          const currentNode = state.nodes[state.nodeIndex[id]];
          if (currentNode && currentNode === flushedNodeById.get(id)) {
            unchanged.set(id, gen);
          }
        }
        if (unchanged.size > 0) markDocsClean(unchanged);
      };
      // quota failures degrade via the cache's one-time warning
      const flushPromise = saveDocsToCache(flushDocs, {
        signal: flushController.signal,
        onChunkSaved: recordCommittedIds,
      })
        .then((saved) => {
          // Only a confirmed commit makes these texts safe to evict later.
          if (saved && !flushController.signal.aborted && corpusEpoch === flushEpoch) {
            recordCommittedIds(flushDocs.map((d) => d.node.id));
          }
        })
        .catch(() => undefined)
        .finally(() => {
          if (eagerFlushAbort === flushController) eagerFlushAbort = null;
          if (eagerFlushPromise === flushPromise) eagerFlushPromise = null;
        });
      eagerFlushPromise = flushPromise;
    }
  }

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
  derivedPassesIncomplete = !lexicalComplete || !insightsAreCurrent;
  return lexicalComplete && insightsAreCurrent && documentNodes().length > initialDocumentCount;
}

// ---------------------------------------------------------------------------
// corpus-wide aggregation passes (shared by ingest and removal)
// ---------------------------------------------------------------------------

// How many documents' chunks to pack into one worker embed request. The worker
// still batches chunks through the model internally; this bounds how many docs
// share a single round trip (and one status/commit flush) so a 2,500-doc
// corpus makes ~tens of requests instead of one per document.
const EMBED_DOCS_PER_REQUEST = 32;

// How many parsed documents to commit to the graph/layout/runtime stores in
// one flush. Bounds how often the growing node array / status map are cloned
// during a large ingest without holding all results back to a single commit.
const PARSE_COMMIT_BATCH = 64;

interface EmbedTarget {
  id: string;
  title: string;
  chunks: string[];
}

/**
 * Prepare a document for embedding: strip corpus boilerplate, chunk, surface a
 * truncation warning, and stage its chunk texts. Returns null when nothing is
 * embeddable (e.g. a boilerplate-only doc).
 */
function prepareEmbedTarget(n: DocNode, boilerplate: Set<string>): EmbedTarget | null {
  const text = textStore.get(n.id) ?? '';
  const { chunks, truncated } = chunkText(stripBoilerplate(text, boilerplate));
  if (chunks.length === 0) return null;
  if (truncated && n.status !== 'unreadable' && !n.warning) {
    // Large document: search/embeddings cover only the leading portion.
    // Surface it instead of silently indexing part of the doc.
    const kb = Math.round(MAX_EMBED_TEXT_BYTES / 1024);
    useGraphStore
      .getState()
      .patchNodes(
        new Map([[n.id, { status: 'partial', warning: `Only the first ~${kb} KB indexed for search` }]]),
      );
  }
  chunkStore.set(n.id, { texts: chunks, vectors: null, dims: EMBED_DIMS });
  return { id: n.id, title: n.title, chunks };
}

/**
 * Ingest step (f): embed every target document. Chunks are packed across
 * document boundaries into batched worker requests (EMBED_DOCS_PER_REQUEST
 * docs each), so a single-chunk document no longer costs a full inference
 * round trip. Status chips and the dirty-doc flush are committed per batch.
 * One failed batch is isolated: its docs get an error chip and the rest of
 * the corpus still embeds.
 */
async function runEmbeddingPass(
  pool: WorkerPool,
  nodes: DocNode[],
  boilerplate: Set<string>,
  signal?: AbortSignal,
): Promise<void> {
  const store = useGraphStore.getState;
  const targets: EmbedTarget[] = [];
  for (const n of nodes) {
    const target = prepareEmbedTarget(n, boilerplate);
    if (target) targets.push(target);
  }
  if (targets.length === 0) return;

  // None of these documents is complete yet. Publishing this once up front
  // keeps the progress counter honest while batches run sequentially.
  store().setFileStatuses(
    targets.flatMap((target): FileStatus[] => {
      const fileId = fileIdOfDoc.get(target.id);
      return fileId
        ? [{
            fileId,
            name: nameOfDoc.get(target.id) ?? target.title,
            path: store().nodes[store().nodeIndex[target.id]]?.path,
            stage: 'embedding',
          }]
        : [];
    }),
  );

  for (let start = 0; start < targets.length; start += EMBED_DOCS_PER_REQUEST) {
    throwIfAborted(signal);
    const batch = targets.slice(start, start + EMBED_DOCS_PER_REQUEST);
    try {
      const done = await pool.request<EmbedBatchDone>(
        {
          requestId: 0,
          type: 'embedBatch',
          docs: batch.map((t) => ({ docId: t.id, chunks: t.chunks })),
        },
        undefined,
        { signal },
      );
      const chunksById = new Map(batch.map((t) => [t.id, t.chunks]));
      const embeddedIds: string[] = [];
      const placedStatuses: FileStatus[] = [];
      for (const result of done.docs) {
        const chunks = chunksById.get(result.docId) ?? [];
        docVectorStore.set(result.docId, result.docVector);
        chunkStore.set(result.docId, { texts: chunks, vectors: result.chunkVectors, dims: EMBED_DIMS });
        embeddedIds.push(result.docId);
        const fileId = fileIdOfDoc.get(result.docId);
        if (fileId) {
          placedStatuses.push({
            fileId,
            name: nameOfDoc.get(result.docId) ?? result.docId,
            path: store().nodes[store().nodeIndex[result.docId]]?.path,
            stage: 'placed',
          });
        }
      }
      store().setFileStatuses(placedStatuses);
      markDocsDirty(embeddedIds);
    } catch (err) {
      // cancellation is not an embedding failure — no error chips
      if (signal?.aborted) throw err;
      const message = err instanceof Error ? err.message : String(err);
      const errorStatuses: FileStatus[] = [];
      for (const t of batch) {
        console.error(`embedding failed for ${t.title}:`, message);
        const fileId = fileIdOfDoc.get(t.id);
        if (fileId) {
          errorStatuses.push({
            fileId,
            name: nameOfDoc.get(t.id) ?? t.title,
            path: store().nodes[store().nodeIndex[t.id]]?.path,
            stage: 'error',
            error: message,
          });
        }
      }
      store().setFileStatuses(errorStatuses);
    }
  }
}

/**
 * Rehydrate every id and fail the pass if a readable document is still
 * missing from textStore. getDocTexts throws on IndexedDB errors; this
 * catches the leftover case where hasDocTextSync is true but the record
 * was gone, so callers cannot treat a real document as ''.
 */
async function hydrateCorpusTexts(ids: readonly string[]): Promise<void> {
  await getDocTexts(ids);
  const missing = ids.filter((id) => hasDocTextSync(id) && !textStore.has(id));
  if (missing.length > 0) {
    throw new Error(
      `Failed to rehydrate full text for ${missing.length} document${missing.length === 1 ? '' : 's'}.`,
    );
  }
}

/** Ingest step (e): lexical edges, keywords, boilerplate — whole corpus. */
async function runLexicalPass(
  pool: WorkerPool,
  signal?: AbortSignal,
): Promise<{ lexEdges: Edge[]; boilerplate: Set<string>; complete: boolean }> {
  const store = useGraphStore.getState;
  throwIfAborted(signal);
  store().setPhase('linking');
  await backfillLexMeta(pool, signal);
  const docNodes = documentNodes().filter((n) => n.fileType !== 'audio');
  // Corpus-wide pass over every doc's full text — rehydrate evicted texts
  // transiently (usually a no-op); the ingest/removal-end evictor releases
  // this working set again.
  await hydrateCorpusTexts(docNodes.map((n) => n.id));
  throwIfAborted(signal);
  const lexicalDocs: LexicalDocInput[] = docNodes.map((n) => {
    const meta = lexMeta.get(n.id);
    const text = textStore.get(n.id) ?? '';
    return {
      id: n.id,
      title: n.title,
      fileName: meta?.fileName ?? basename(n.path ?? n.title),
      path: n.path,
      tf: meta?.tf ?? {},
      phraseTf: meta?.phraseTf ?? {},
      totalTerms: meta?.totalTerms ?? 0,
      textLower: truncateToBytes(text, MAX_EMBED_TEXT_BYTES).toLowerCase(),
      mdLinkTargets: mdLinkTargetsStore.get(n.id) ?? [],
      entities: n.entities, // shared-entity edges (persisted on the node)
      codeSymbols: meta?.symbols ?? [],
    };
  });

  let lexEdges: Edge[];
  let boilerplate = new Set<string>();
  let complete = false;
  try {
    const lexical = await aggRequest<LexicalDone>(
      {
        requestId: 0,
        type: 'lexical',
        docs: lexicalDocs,
        params: {
          tfidfTopN: TFIDF_TOP_N,
          minShared: KEYWORD_EDGE_MIN_SHARED,
          edgesPerDoc: KEYWORD_EDGES_PER_DOC,
          minTitleLen: MIN_MENTION_TITLE_LEN,
          entityMinShared: ENTITY_EDGE_MIN_SHARED,
          entityEdgesPerDoc: ENTITY_EDGES_PER_DOC,
        },
      },
      undefined,
      { signal },
    );
    const liveIds = new Set(documentNodes().map((n) => n.id));
    lexEdges = await refreshMusicEdges(documentNodes(), [...lexical.edges, ...buildTitleEdges(documentNodes()), ...store().edges.filter((e) => e.authored && liveIds.has(e.source) && liveIds.has(e.target))]);
    boilerplate = new Set(lexical.boilerplateLines);

    const nodesById = new Map(documentNodes().map((n) => [n.id, n]));
    const patches = new Map<string, Partial<DocNode>>();
    for (const [docId, keywords] of Object.entries(lexical.keywordsByDoc)) {
      const existing = nodesById.get(docId);
      if (!existing) continue;
      // Overwrite empty topics or the previous TF-IDF fallback (phrases may
      // have changed). Never clobber Gemini topics, or legacy caches where
      // provenance is unknown (undefined + non-empty topics).
      const overwrite =
        existing.topics.length === 0 || existing.topicsSource === 'tfidf';
      patches.set(
        docId,
        overwrite
          ? { keywords, topics: selectFallbackTopics(keywords, existing.title), topicsSource: 'tfidf' }
          : { keywords },
      );
    }
    store().patchNodes(patches);
    store().setEdges(lexEdges);
    layoutSetLinks(toLinkInput(lexEdges));
    layoutReheat(0.8);
    // This is the first complete, internally consistent graph state: titles,
    // explicit references, keywords and lexical edges are all committed.
    // Embedding and semantic clustering refine these same nodes in place.
    store().setGraphUsable(true);
    complete = true;
  } catch (err) {
    // cancellation must propagate, not degrade into a "linking failed" toast
    if (signal?.aborted) throw err;
    console.error('lexical aggregation failed', err);
    lexEdges = store().edges;
    useUiStore
      .getState()
      .pushToast('Keyword linking failed — connections may be incomplete.', 'warning');
  }
  return { lexEdges, boilerplate, complete };
}

/** Give a fresh graph stable groups immediately; the semantic pass replaces them later. */
async function runPreliminaryLexicalClusters(
  lexEdges: Edge[],
  signal?: AbortSignal,
): Promise<void> {
  const store = useGraphStore.getState;
  const docs = documentNodes();
  if (docs.length === 0 || docs.some((node) => node.cluster >= 0)) return;
  try {
    throwIfAborted(signal);
    const result = await aggRequest<ClusterDone>(
      {
        requestId: 0,
        type: 'cluster',
        ids: docs.map((node) => node.id),
        edges: toLinkInput(lexEdges),
      },
      undefined,
      { signal },
    );
    throwIfAborted(signal);
    store().patchNodes(new Map(
      Object.entries(result.clusters).map(([id, cluster]) => [id, { cluster }]),
    ));
    store().setLocalClusterNames(computeLocalClusterNames(store().nodes));
    layoutSetClusters(result.clusters);
  } catch (error) {
    if (signal?.aborted) throw error;
    console.warn('preliminary lexical clustering failed', error);
  }
}

// ---------------------------------------------------------------------------
// incremental semantic similarity (see similarity.ts's SemanticIndex)
// ---------------------------------------------------------------------------

const SIM_PARAMS = {
  threshold: SIM_THRESHOLD,
  topK: SIM_TOP_K,
  dupThreshold: DUP_SIM_THRESHOLD,
  relativeMargin: SIM_RELATIVE_MARGIN,
};

/**
 * Full O(n²) rebuilds are still exact and cheap in absolute terms, but
 * happen every REBUILD_INTERVAL additions anyway (rather than never) as a
 * defensive floor: it bounds the incremental cache's lifetime so a subtle
 * bug in the incremental path (or an id churn pattern this module didn't
 * anticipate) can only drift for a bounded number of ingests before
 * self-healing, and it re-derives `semanticIndex.vectors` fresh from
 * docVectorStore so that store can never silently diverge from the graph.
 */
const SEMANTIC_REBUILD_INTERVAL = 25;

/** Cached across ingest runs; cleared on removal/reset to force a rebuild. */
let semanticIndex: SemanticIndex | null = null;
let additionsSinceRebuild = 0;

function resetSemanticIndex(): void {
  semanticIndex = null;
  additionsSinceRebuild = 0;
}

function vectorsFor(ids: string[]): Float32Array {
  const vectors = new Float32Array(ids.length * EMBED_DIMS);
  ids.forEach((id, i) => {
    const vector = docVectorStore.get(id);
    if (vector) vectors.set(vector.subarray(0, EMBED_DIMS), i * EMBED_DIMS);
  });
  return vectors;
}

/** Ingest step (g): semantic edges + Louvain clustering over the full edge set. */
async function runSemanticPass(lexEdges: Edge[], signal?: AbortSignal): Promise<boolean> {
  const store = useGraphStore.getState;
  throwIfAborted(signal);
  store().setPhase('connecting');
  const embedded = documentNodes().filter((n) => n.fileType !== 'audio' && docVectorStore.has(n.id));
  if (embedded.length === 0) {
    store().setSemanticNeighbors([]);
    return true;
  }
  const ids = embedded.map((n) => n.id);

  const cachedIds = semanticIndex?.ids ?? [];
  const cachedIdSet = new Set(cachedIds);
  const idSet = new Set(ids);
  // A doc leaving the corpus (removal) invalidates the cache outright —
  // runRemove() already calls resetSemanticIndex(), but guard here too in
  // case a future caller reaches this without going through it.
  const cacheIsStale = cachedIds.some((id) => !idSet.has(id));
  const newIds = cacheIsStale ? [] : ids.filter((id) => !cachedIdSet.has(id));
  const needsFullRebuild =
    !semanticIndex ||
    cacheIsStale ||
    additionsSinceRebuild + newIds.length > SEMANTIC_REBUILD_INTERVAL;

  try {
    let edges: Edge[];
    let duplicates: DuplicatePair[];
    let clusters: Record<string, number>;

    if (needsFullRebuild) {
      // Full O(n²) pass, offloaded to the aggregator worker — periodic
      // (see SEMANTIC_REBUILD_INTERVAL) rather than on every ingest.
      const vectors = vectorsFor(ids);
      const semantic = await aggRequest<SemanticDone>(
        {
          requestId: 0,
          type: 'semantic',
          ids,
          vectors,
          dims: EMBED_DIMS,
          existingEdges: toLinkInput(lexEdges),
          params: SIM_PARAMS,
        },
        [vectors.buffer], // `vectors` is a copy; the doc vectors stay in the store
        { signal },
      );
      edges = semantic.edges;
      duplicates = semantic.duplicates;
      clusters = semantic.clusters;
      // Cache the rebuilt index for the next incremental pass. `vectors` was
      // transferred (detached) above, so re-derive a fresh copy here — an
      // O(n) memory copy, not the O(n²) similarity pass the worker just did.
      semanticIndex = {
        ids: [...ids],
        vectors: vectorsFor(ids),
        dims: EMBED_DIMS,
        top: semantic.top,
        nearest: semantic.nearest,
        duplicates,
      };
      additionsSinceRebuild = 0;
    } else {
      // Incremental fast path: only new-doc × existing-corpus (and new×new)
      // pairs are computed — see similarity.ts's addToSemanticIndex — so
      // cost scales with the SIZE OF THE NEW BATCH, not the corpus. Cheap
      // enough to run on the main thread without a worker round trip.
      const newVectors = vectorsFor(newIds);
      semanticIndex = addToSemanticIndex(semanticIndex!, newIds, newVectors, SIM_PARAMS);
      additionsSinceRebuild += newIds.length;
      edges = edgesFromIndex(semanticIndex, SIM_THRESHOLD, SIM_RELATIVE_MARGIN);
      duplicates = semanticIndex.duplicates;

      // Clustering still needs a corpus-wide pass over the FULL edge set
      // whenever membership shifts — offload the Louvain pass (which is
      // comparatively cheap next to a full similarity rescan) to the
      // worker without repaying the O(n²) similarity cost above.
      const mergedForCluster = new Map<string, Edge>();
      for (const edge of [...lexEdges, ...edges, ...store().edges.filter((e) => e.authored)]) {
        if (!mergedForCluster.has(edge.id)) mergedForCluster.set(edge.id, edge);
      }
      const clusterResp = await aggRequest<ClusterDone>(
        {
          requestId: 0,
          type: 'cluster',
          ids,
          edges: toLinkInput([...mergedForCluster.values()]),
        },
        undefined,
        { signal },
      );
      clusters = clusterResp.clusters;
    }

    const currentIndex = semanticIndex!;
    store().setDuplicatePairs(duplicates);
    store().setSemanticNeighbors(
      currentIndex.nearest.flatMap((candidate, index) =>
        candidate
          ? [
              {
                id: currentIndex.ids[index],
                neighborId: currentIndex.ids[candidate.j],
                sim: candidate.sim,
              },
            ]
          : [],
      ),
    );
    const merged = new Map<string, Edge>();
    for (const edge of [...lexEdges, ...edges, ...store().edges.filter((e) => e.authored)]) {
      if (!merged.has(edge.id)) merged.set(edge.id, edge);
    }
    const allEdges = [...merged.values()];
    store().setEdges(allEdges);

    const patches = new Map<string, Partial<DocNode>>();
    for (const [docId, cluster] of Object.entries(clusters)) {
      patches.set(docId, { cluster });
    }
    store().patchNodes(patches);

    // Keyword-derived cluster names, refreshed whenever membership shifts.
    // AI-enriched names (clusterNames) still win in the UI fallback chain.
    store().setLocalClusterNames(computeLocalClusterNames(store().nodes));

    layoutSetLinks(toLinkInput(allEdges));
    layoutSetClusters(clusters);
    layoutReheat(0.5);
    return true;
  } catch (err) {
    // Whatever's cached may not match what actually landed in the store —
    // force a full rebuild next time rather than compounding a bad state.
    resetSemanticIndex();
    store().setSemanticNeighbors([]);
    // cancellation must propagate, not degrade into a "similarity failed" toast
    if (signal?.aborted) throw err;
    console.error('semantic aggregation failed', err);
    useUiStore
      .getState()
      .pushToast(
        'Similarity analysis failed — semantic connections and clusters may be stale.',
        'warning',
      );
    return false;
  }
}

/** Corpus identity = SHA-256 over the sorted doc ids (spec §8.4). */
async function computeCorpusHash(): Promise<string> {
  const sortedIds = documentNodes()
    .map((n) => n.id)
    .sort();
  return sha256Hex(sortedIds.join(''));
}

// ---------------------------------------------------------------------------
// document removal
// ---------------------------------------------------------------------------

async function runRemove(ids: string[]): Promise<void> {
  try {
    await runRemoveInner(ids);
  } catch (error) {
    settleMutationProgress();
    throw error;
  } finally {
    // Same contract as runIngestBody: the re-link pass rehydrates survivors'
    // full texts, and a cancelled/failed removal must still release them.
    evictDocTexts();
  }
}

async function runRemoveInner(ids: string[]): Promise<void> {
  // Abort and await any in-flight eager flush before removing docs or purging
  // IndexedDB cache records, so stale chunks cannot resurrect deleted docs.
  await cancelAndAwaitEagerFlush();
  const store = useGraphStore.getState;
  const present = new Set(documentNodes().map((n) => n.id));
  const removing = [...new Set(ids)].filter((id) => present.has(id));
  if (removing.length === 0) return;
  derivedPassesIncomplete = true;
  const gone = new Set(removing);
  const oldCorpusHash = store().corpusHash;
  // Removed ids invalidate the cached incremental similarity index outright
  // (see runSemanticPass) — force its next pass to do a full rebuild.
  resetSemanticIndex();

  // Drop UI references to whatever is about to disappear.
  const ui = useUiStore.getState();
  if (ui.selectedId && gone.has(ui.selectedId)) ui.setSelected(null);
  if (ui.hoveredId && gone.has(ui.hoveredId)) ui.setHovered(null);
  if (ui.searchResults) {
    const kept = ui.searchResults.filter((id) => !gone.has(id));
    if (kept.length !== ui.searchResults.length) {
      // Keep the same owner so the highlighting panel stays in sync.
      ui.setSearchResults(kept.length > 0 ? kept : null, ui.highlightOwner ?? undefined);
    }
  }
  if (ui.pathEndpoints.some((id) => gone.has(id))) {
    // A picked endpoint is disappearing — the route is void. Exiting path
    // mode (which clears the endpoints) stops PathPanel from re-publishing
    // the dead ids into searchResults after the cleanup above.
    ui.setPathMode(false);
  }
  if (
    (ui.compareLeftId && gone.has(ui.compareLeftId)) ||
    (ui.compareRightId && gone.has(ui.compareRightId))
  ) {
    ui.clearCompare();
  }

  // In-memory removal: graph store, runtime stores, per-run bookkeeping.
  store().removeNodes(removing);
  for (const id of removing) {
    textStore.delete(id);
    chunkStore.delete(id);
    docVectorStore.delete(id);
    mdLinkTargetsStore.delete(id);
    docLinksStore.delete(id);
    // Nothing left to persist for a removed doc — a stale dirty entry would
    // make the next save look it up and find nothing.
    dirtyDocIds.delete(id);
    lexMeta.delete(id);
    fileIdOfDoc.delete(id);
    nameOfDoc.delete(id);
  }
  forgetPersistedDocs(removing); // their cached records may be purged below

  const remaining = documentNodes();
  if (remaining.length === 0) {
    // last doc removed — tear down like a fresh start and forget the session
    resetCorpus();
    await markActiveCorpusEmpty().catch(reportPersistenceUnavailable);
    const purge = await unreferencedDocumentIds(removing).catch((error: unknown) => {
      reportPersistenceUnavailable(error);
      return [];
    });
    await deleteDocsFromCache(purge);
    await deleteOriginals(purge);
    if (oldCorpusHash) await deleteGraphFromCache(oldCorpusHash);
    return;
  }

  // Rebuild the layout with survivors held at their current positions.
  // Slots are append-only, so removal = reset + re-add (the restore pattern);
  // capture positions BEFORE layoutReset clears the position buffer.
  const positions = new Map<string, [number, number, number]>();
  for (const n of remaining) {
    const p = getNodePosition(n.id);
    if (p) positions.set(n.id, p);
  }
  layoutReset();
  layoutAddNodes(
    remaining.map((n) => ({ id: n.id, cluster: n.cluster, initial: positions.get(n.id) })),
  );

  // Corpus-wide re-link over the survivors.
  const { lexEdges, complete: lexicalComplete } = await runLexicalPass(getPool());
  const insightsAreCurrent = await runSemanticPass(lexEdges);
  await clusterAudioGraph();
  synthesizeTopicNodes();

  store().setCorpusHash(await computeCorpusHash());
  store().setPhase('ready');

  // Persist in a crash-safe order: write the new session first, THEN purge
  // the removed doc's text/vectors and the stale graph snapshot. If the tab
  // closes mid-way the cache is still a consistent, restorable state (worst
  // case: the removal simply didn't stick).
  // sessionSave is deliberately coordinator-free, so persistence stays
  // acyclic while this mutation pipeline remains a lazy application chunk.
  await saveSession();
  derivedPassesIncomplete = !lexicalComplete || !insightsAreCurrent;
  const purge = await unreferencedDocumentIds(removing).catch((error: unknown) => {
    reportPersistenceUnavailable(error);
    return [];
  });
  await deleteDocsFromCache(purge);
  await deleteOriginals(purge);
  const newCorpusHash = store().corpusHash;
  if (oldCorpusHash && oldCorpusHash !== newCorpusHash) {
    await deleteGraphFromCache(oldCorpusHash);
  }
}

/**
 * Docs in the store without lexical metadata (hydrated from cache or
 * restored by the persistence subsystem) get tf/totalTerms recomputed off
 * the main thread via 'analyze'. Their mdLinkTargets are already in
 * mdLinkTargetsStore (populated at hydration time), so they're untouched here.
 */
async function backfillLexMeta(pool: WorkerPool, signal?: AbortSignal): Promise<void> {
  const missing = documentNodes().filter((n) => !lexMeta.has(n.id) && hasDocTextSync(n.id));
  if (missing.length === 0) return;
  await hydrateCorpusTexts(missing.map((n) => n.id)); // analyze needs the full body
  throwIfAborted(signal);
  const results = await Promise.allSettled(
    missing.map(async (n) => {
      const fileName = basename(n.path ?? n.title);
      const done = await pool.request<ParseDone>(
        {
          requestId: 0,
          type: 'analyze',
          fileId: n.id,
          name: fileName,
          path: n.path,
          fileType: n.fileType,
          docId: n.id,
          title: n.title,
          text: textStore.get(n.id) ?? '',
          status: n.status,
          warning: n.warning,
        },
        undefined,
        { signal },
      );
      lexMeta.set(n.id, {
        tf: done.doc.tf,
        phraseTf: done.doc.phraseTf,
        totalTerms: done.doc.totalTerms,
        fileName,
        symbols: n.fileType === 'code' ? done.doc.headings : [],
      });
    }),
  );
  throwIfAborted(signal);
  // Drain all jobs before failing so late completions cannot mutate metadata
  // during the next queued run. Preserve successes for the next retry.
  const failedIndex = results.findIndex((result) => result.status === 'rejected');
  if (failedIndex >= 0) {
    const failed = results[failedIndex] as PromiseRejectedResult;
    const reason = failed.reason instanceof Error ? failed.reason.message : String(failed.reason);
    const doc = missing[failedIndex];
    throw new Error(`Lexical analysis failed for ${doc.path ?? doc.title}: ${reason}. Re-add the file to retry.`);
  }
}

// ---------------------------------------------------------------------------
// public API
// ---------------------------------------------------------------------------

/** A failed mutation must release controls before the next queued run starts. */
function settleMutationProgress(): void {
  const store = useGraphStore.getState();
  store.setModelProgress(null);
  store.setPhase(documentNodes().length > 0 ? 'ready' : 'idle');
}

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
  if (files.some(f => f.fileType === 'audio')) preloadAudioModels();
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

/** Say when saved results stood in for analysis, so a fast re-read is visibly deliberate. */
function announceLibraryReuse(files: IngestFile[]): void {
  const { reused, total } = ingestReuse;
  ingestReuse = { reused: 0, total: 0 };
  // The demo corpus and other generated sources are not a library the user keeps.
  if (reused === 0 || total === 0 || files.every((file) => file.reconstructable || file.lastModified === undefined)) return;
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

/**
 * Rebuilds all local vectors after an embedding profile change. Source text is
 * already persisted locally, so this never needs to re-read the original files.
 */
async function runEmbeddingRebuild(): Promise<void> {
  wireModelProgress();
  const docs = documentNodes().filter((n) => n.fileType !== 'audio' && n.status !== 'unreadable' && hasDocTextSync(n.id));
  if (docs.length === 0) return;
  // Corpus-wide pass: rehydrate evicted full texts up front (the chunking
  // loop below reads textStore synchronously), released again in `finally`.
  await hydrateCorpusTexts(docs.map((n) => n.id));

  const pool = getPool();
  const graph = useGraphStore.getState;
  try {
    derivedPassesIncomplete = true;
    const { lexEdges, boilerplate, complete: lexicalComplete } = await runLexicalPass(pool);
    graph().setPhase('embedding');

    // Build replacement vectors off to the side. A single failed request
    // must not destroy the last usable index for documents already rebuilt.
    const rebuilt = new Map<
      string,
      { chunks: string[]; docVector: Float32Array | null; chunkVectors: Float32Array | null }
    >();
    const patches = new Map<string, Partial<DocNode>>();
    // Chunk every doc first (recording truncation + empty results), then embed
    // the non-empty ones in batched worker requests — the same cross-document
    // packing the ingest path uses, so a rebuild over a large corpus makes
    // ~tens of round trips instead of one per document.
    const toEmbed: { id: string; chunks: string[] }[] = [];
    for (const doc of docs) {
      const { chunks, truncated } = chunkText(
        stripBoilerplate(textStore.get(doc.id) ?? '', boilerplate),
      );
      if (chunks.length === 0) {
        rebuilt.set(doc.id, { chunks: [], docVector: null, chunkVectors: null });
        continue;
      }
      if (truncated && !doc.warning) {
        patches.set(doc.id, {
          status: 'partial',
          warning: 'Only the first ~200 KB indexed for search',
        });
      }
      toEmbed.push({ id: doc.id, chunks });
    }
    for (let start = 0; start < toEmbed.length; start += EMBED_DOCS_PER_REQUEST) {
      const batch = toEmbed.slice(start, start + EMBED_DOCS_PER_REQUEST);
      const done = await pool.request<EmbedBatchDone>({
        requestId: 0,
        type: 'embedBatch',
        docs: batch.map((d) => ({ docId: d.id, chunks: d.chunks })),
      });
      const chunksById = new Map(batch.map((d) => [d.id, d.chunks]));
      for (const result of done.docs) {
        rebuilt.set(result.docId, {
          chunks: chunksById.get(result.docId) ?? [],
          docVector: result.docVector,
          chunkVectors: result.chunkVectors,
        });
      }
    }

    for (const [docId, result] of rebuilt) {
      docVectorStore.delete(docId);
      if (result.docVector) docVectorStore.set(docId, result.docVector);
      if (result.chunks.length === 0) chunkStore.delete(docId);
      else {
        chunkStore.set(docId, {
          texts: result.chunks,
          vectors: result.chunkVectors,
          dims: EMBED_DIMS,
        });
      }
    }
    markDocsDirty(rebuilt.keys()); // every vector here differs from the cache
    graph().patchNodes(patches);
    // Every vector above was replaced, but the doc ids did not change — so
    // runSemanticPass's staleness check (which only detects departures) would
    // take the incremental path and serve edges computed in the OLD vector
    // space. Drop the cache so the next pass rebuilds against the new one.
    resetSemanticIndex();
    const insightsAreCurrent = await runSemanticPass(lexEdges);
    await clusterAudioGraph();
    synthesizeTopicNodes();
    await cancelAndAwaitEagerFlush();
    graph().setCorpusHash(await computeCorpusHash());
    graph().setPhase('ready');
    await saveSession();
    derivedPassesIncomplete = !lexicalComplete || !insightsAreCurrent;
  } finally {
    graph().setModelProgress(null);
    // A failed worker/model request must not leave the application locked in
    // an in-progress phase. The previous index remains intact until commit.
    if (graph().phase !== 'ready') graph().setPhase('ready');
    // Release the rebuild's transient full-text working set (still-dirty
    // docs — e.g. after a failed save — are never evicted).
    evictDocTexts();
  }
}

export function rebuildEmbeddings(): Promise<void> {
  return enqueueRun(runEmbeddingRebuild).catch((err: unknown) => {
      console.error('embedding rebuild failed', err);
      useUiStore.getState().pushToast('Embedding rebuild failed — re-add affected documents to retry.', 'warning');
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

/** Full teardown: layout, graph store, runtime stores, UI selections, chat. */
export function resetCorpus(): void {
  // Invalidate callbacks before aborting them. A cancelled analyzer may still
  // publish its final partial synchronously as it observes the abort.
  corpusEpoch += 1;
  abortEagerFlush();
  clearTimeout(versionCatchUp); versionCatchUp = undefined;
  musicVersionWorkPending = false;
  audioAnalysisOwners.clear();
  cancelAllMusicJobs();
  layoutReset();
  useGraphStore.getState().reset();
  clearRuntimeStores();
  lexMeta.clear();
  fileIdOfDoc.clear();
  nameOfDoc.clear();
  derivedPassesIncomplete = false;
  resetSemanticIndex();
  const ui = useUiStore.getState();
  ui.setSelected(null);
  ui.setHovered(null);
  ui.setSearchResults(null);
  ui.setPathMode(false); // also clears pathEndpoints — they reference the old corpus
  ui.clearCompare();
  // Chat answers cite the outgoing corpus — stale context for the next one.
  // Cancel any in-flight stream FIRST: it would otherwise keep running
  // against the wiped stores with isStreaming stuck true for up to 120s.
  cancelChat();
  useChatStore.getState().clearMessages();
}

function preloadAudioModels(): void {
  const mode = useSettingsStore.getState().musicAnalysisMode;
  void import('../audio/analyzeMusic').then(m => m.preloadMusicModels(mode)).catch(() => { /* Analysis loads the models itself if preloading fails. */ });
}

/** No finished whole-track analysis yet: never analyzed, still a preview, or a scan that stopped early. */
function audioUnfinished(n: DocNode): boolean {
  const audio = n.audio;
  if (!audio || audio.stage === 'preview' || audio.instrumentScan?.mode === 'fast') return true;
  // Completed v1 results predate scan metadata; an explicit incomplete scan still needs finishing.
  return audio.instrumentScan ? !audio.instrumentScan.complete : audio.version !== 1;
}

/** A finished analysis made by an older analysis version or detector release. */
function audioOutdated(n: DocNode, mode = useSettingsStore.getState().musicAnalysisMode): boolean {
  const audio = n.audio;
  if (!audio) return false;
  return audio.version !== 2 || audio.tempoRevision !== TEMPO_ANALYSIS_REVISION || audio.keyRevision !== KEY_ANALYSIS_REVISION
    || audio.instrumentScan?.revision !== INSTRUMENT_ANALYSIS_REVISION
    || (!!audio.recognition && audio.recognition.configurationHash !== recognitionConfiguration(audio.recognition.mode, audio.durationSeconds))
    || (!!installedFusionIdentity() && (audio.classifierConfiguration !== fusionConfiguration()
      || (!!audio.fusion && !fusionPresentation(audio.fusion, audio.durationSeconds, audio.recognition?.mode ?? mode)?.qualified)));
}

/** Finished tracks whose saved results predate the current detectors; Settings > Data offers to update them. */
export function outdatedAudioIds(): string[] {
  return documentNodes().filter(n => n.fileType === 'audio' && !audioUnfinished(n) && audioOutdated(n)).map(n => n.id);
}

/**
 * Run inside the existing mutation queue; every estimate belongs to this corpus snapshot.
 * With a `scope` (an ingest), only those tracks are considered and a finished analysis is kept
 * even when a newer detector release exists: adding files must not re-analyze the library.
 */
async function analyzeAudioNodes(signal?: AbortSignal, forceIds: string[] = [], originals?: Map<string, { blob: Blob; name: string }>, scope?: ReadonlySet<string>): Promise<void> {
  const mode = useSettingsStore.getState().musicAnalysisMode;
  const nodes = documentNodes().filter(n => n.fileType === 'audio' && (!forceIds.length || forceIds.includes(n.id)) && (!scope || scope.has(n.id)) && (!useMusicJobs.getState().jobs[n.id] || mode==='full' || forceIds.includes(n.id)) && (forceIds.includes(n.id) || audioUnfinished(n) || (!scope && audioOutdated(n, mode))));
  if (!nodes.length) return;
  if (typeof document !== 'undefined') {
    const { audioModelPackInstalled, authorizeAudioModelPack } = await import('../audio/modelPack');
    if (!(await audioModelPackInstalled())) {
      if (forceIds.length > 0) await authorizeAudioModelPack();
      return;
    }
  }
  const { analyzeMusic, preloadMusicModels } = await import('../audio/analyzeMusic');
  const cacheContext = createMusicCacheContext();
  // Reanalysis after a reload starts cold; load every family while the first file decodes.
  void preloadMusicModels(mode).catch(() => { /* Analysis loads the models itself if preloading fails. */ });
  const store = useGraphStore.getState;
  let finished = 0;
  let queuedScopeActive = true;
  store().setPhase('parsing');
  try {
    const analyzeNode = async (node: typeof nodes[number], i: number) => {
      const analysisEpoch = corpusEpoch;
      const analysisOwner = Symbol(node.id);
      audioAnalysisOwners.set(node.id, analysisOwner);
      let backgroundOwnsOwner = false;
      const cancellationPublications: Promise<void>[] = [];
      const progress = (note: string) => store().setModelProgress({ kind: 'music-analysis', loaded: finished, total: nodes.length, note: `${node.title}: ${note} (${i + 1}/${nodes.length})` });
      progress('Loading saved audio');
      const fileId = fileIdOfDoc.get(node.id) ?? node.id;
      const name = nameOfDoc.get(node.id) ?? node.title;
      store().setFileStatus({ fileId, name, stage: 'parsing' });
      try {
        throwIfAborted(signal);
        // Reuse the same normalized Blob through Quick and Full so its digest
        // and original-file read happen once, including repaired legacy MIME.
        let input: Promise<{ blob: Blob; name: string }> | undefined;
        const load = async (onPreview: (preview: import('../audio/musicTypes').MusicAnalysis)=>void, jobSignal = signal, onProgress = progress, analysisMode = mode) => {
          const original = await (input ??= (async () => {
            const saved = originals?.get(node.id) ?? await getOriginal(node.id);
            if (!saved) throw new Error('Add the original audio file again to analyze it.');
            const mime = mimeForFilename(saved.name);
            const blob = (!saved.blob.type || saved.blob.type === 'application/octet-stream') && mime.startsWith('audio/')
              ? saved.blob.slice(0, saved.blob.size, mime) : saved.blob;
            return { blob, name: saved.name };
          })());
          const blob = original.blob;
          return analyzeMusic(blob, original.name, {cacheContext,signal:jobSignal,mode:analysisMode,onProgress,onPreview,cacheKey:node.id,force:forceIds.includes(node.id),partialUpdates:'cancelled',onPartial: partial => {
            if (partial.recognition?.status !== 'cancelled') return;
            const publishCancelledPartial = () => {
              if (!ownsAudioAnalysis(node.id, analysisOwner, analysisEpoch)) return false;
              const current = store().nodes.find(n => n.id === node.id);
              if (!current) return false;
              store().patchNodes(new Map([[node.id, { audio: { ...partial, confirmedInstruments: current.audio?.confirmedInstruments, soundReviews: current.audio?.soundReviews, confirmedDjTags: current.audio?.confirmedDjTags, copilotProperties: current.audio?.copilotProperties, soundTagFixes: current.audio?.soundTagFixes } }]]));
              markDocsDirty([node.id]);
              scheduleVersionCatchUp();
              return true;
            };
            // A current queued ingest owns graph mutation synchronously. A
            // background callback after Quick has settled must serialize behind
            // any reset/replacement already in the mutation queue.
            if (queuedScopeActive) publishCancelledPartial();
            else cancellationPublications.push(enqueueRun(async () => { if(publishCancelledPartial())await saveSession(); })
              .catch(error => console.error('Cancelled audio evidence update failed', error)));
          }});
        };
        let audio: import('../audio/musicTypes').MusicAnalysis;
        if(mode === 'fast') {
          const controller=beginMusicJob(node.id);
          const abort=()=>controller.abort();signal?.addEventListener('abort',abort,{once:true});
          if(signal?.aborted)controller.abort();
          // Removal or corpus reset invalidates a pending result before it can be published.
          const unsubscribe=useGraphStore.subscribe(state=>{if(!state.nodes.some(n=>n.id===node.id))controller.abort();});
          const quick=quickMusic(preview=>load(result=>{
            preview(result);
            const applyPreview=()=>{
              const current=store().nodes.find(n=>n.id===node.id);
              if(!ownsAudioAnalysis(node.id,analysisOwner,analysisEpoch)||!current||!isCurrentMusicJob(node.id,controller)||!previewMayReplace(current.audio))return;
              store().patchNodes(new Map([[node.id,{audio:{...result,confirmedInstruments:current.audio?.confirmedInstruments,soundReviews:current.audio?.soundReviews,confirmedDjTags:current.audio?.confirmedDjTags,copilotProperties:current.audio?.copilotProperties,soundTagFixes:current.audio?.soundTagFixes},warning:undefined}]]));
              markDocsDirty([node.id]);
            };
            // Show real estimates immediately, including previews that arrive after Quick ingest returns.
            if(queuedScopeActive)applyPreview();
            else void enqueueRun(async()=>{applyPreview();}).catch(error=>console.error('Audio preview update failed',error));
          },controller.signal,note=>updateMusicJob(node.id,controller,note)),controller.signal);
          const finishBackground = async () => {
            // Quick can reject before the decoder/worker finishes unwinding.
            // Keep its owner until the last cancellation ledger has published.
            // This cleanup is detached from ingest: awaiting its queued writes
            // inside the ingest queue would deadlock.
            await Promise.all(cancellationPublications);
            if(ownsAudioAnalysis(node.id,analysisOwner,analysisEpoch))audioAnalysisOwners.delete(node.id);
            unsubscribe();signal?.removeEventListener('abort',abort);finishMusicJob(node.id,controller);
          };
          try { audio=await quick.initial; throwIfAborted(signal); controller.signal.throwIfAborted(); if(!ownsAudioAnalysis(node.id,analysisOwner,analysisEpoch))throw new DOMException('Audio analysis was replaced.','AbortError'); }
          catch(error){
            backgroundOwnsOwner = true;
            void quick.complete.then(finishBackground,finishBackground);
            throw error;
          }
          backgroundOwnsOwner = true;
          const publish = (result: import('../audio/musicTypes').MusicAnalysis)=>enqueueRun(async()=>{
              const current=store().nodes.find(n=>n.id===node.id);
              if(!ownsAudioAnalysis(node.id,analysisOwner,analysisEpoch)||!current||!isCurrentMusicJob(node.id,controller))return;
              store().patchNodes(new Map([[node.id,{audio:{...result,confirmedInstruments:current.audio?.confirmedInstruments,soundReviews:current.audio?.soundReviews,confirmedDjTags:current.audio?.confirmedDjTags,copilotProperties:current.audio?.copilotProperties,soundTagFixes:current.audio?.soundTagFixes},warning:undefined}]]));
              markDocsDirty([node.id]);
              scheduleVersionCatchUp();
            });
          // Even an immediate cached Quick result must hand off to a whole-track scan.
          void quick.complete.then(async result=>{
            await publish(result);
            if(!isCurrentMusicJob(node.id,controller))return;
            if(result.instrumentScan?.mode==='full' && result.instrumentScan.complete)return;
            updateMusicJob(node.id,controller,'Quick analysis complete. Waiting for Full analysis');
            const full=await load(()=>{},controller.signal,note=>updateMusicJob(node.id,controller,`Full analysis: ${note}`),'full');
            await publish(full);
          }).catch(error=>enqueueRun(async()=>{
              if(!isCurrentMusicJob(node.id,controller)||!store().nodes.some(n=>n.id===node.id))return;
              store().patchNodes(new Map([[node.id,{warning:error instanceof Error?error.message:'Background audio analysis failed. Reanalyze to retry.'}]]));markDocsDirty([node.id]);await saveSession();
            })).catch(error=>console.error('Background audio update failed',error)).finally(finishBackground);
        } else {
          cancelMusicJob(node.id);
          audio=await load(preview=>{
            if(!queuedScopeActive||signal?.aborted||!ownsAudioAnalysis(node.id,analysisOwner,analysisEpoch)||!previewMayReplace(node.audio))return;
            store().patchNodes(new Map([[node.id,{audio:{...preview,confirmedInstruments:node.audio?.confirmedInstruments,soundReviews:node.audio?.soundReviews,confirmedDjTags:node.audio?.confirmedDjTags,copilotProperties:node.audio?.copilotProperties,soundTagFixes:node.audio?.soundTagFixes},warning:undefined}]]));markDocsDirty([node.id]);
          });
        }
        throwIfAborted(signal);
        if(!ownsAudioAnalysis(node.id,analysisOwner,analysisEpoch))return;
        if(audio.stage === 'preview' && !previewMayReplace(node.audio))audio={...node.audio!};
        audio.confirmedInstruments = node.audio?.confirmedInstruments;
        audio.soundReviews = store().nodes.find(n => n.id === node.id)?.audio?.soundReviews;
        audio.confirmedDjTags = node.audio?.confirmedDjTags;
        audio.copilotProperties = node.audio?.copilotProperties;
        audio.soundTagFixes = node.audio?.soundTagFixes;
        store().patchNodes(new Map([[node.id, { audio, warning: undefined, topics: [], keywords: [], entities: [], wordCount: 0 }]]));
        markDocsDirty([node.id]);
        const incomplete = audio.stage !== 'preview' && audio.instrumentScan?.complete !== true;
        store().setFileStatus({ fileId, name, stage: incomplete ? 'error' : 'placed',
          ...(incomplete ? { error: 'Instrument analysis stopped early. Select the track and reanalyze to finish.' } : {}) });
        // Publish connections as each track finishes, even in a long batch.
        scheduleVersionCatchUp();
      } catch (error) {
        if (signal?.aborted) throw error;
        if(!ownsAudioAnalysis(node.id,analysisOwner,analysisEpoch))return;
        const message = error instanceof Error ? error.message : 'Music analysis failed.';
        store().setFileStatus({ fileId, name, stage: 'error', error: message });
        useUiStore.getState().pushToast(`${name}: ${message}`, 'warning');
        store().patchNodes(new Map([[node.id, { warning: message }]]));
        markDocsDirty([node.id]);
      } finally {
        if (!backgroundOwnsOwner && ownsAudioAnalysis(node.id, analysisOwner, analysisEpoch)) {
          audioAnalysisOwners.delete(node.id);
        }
        finished++;
      }
    };
    // Queue the whole folder so the audio scheduler can prioritize every short preview.
    const settled = await Promise.allSettled(nodes.map(analyzeNode));
    const failed = settled.find((result): result is PromiseRejectedResult => result.status === 'rejected');
    if(failed)throw failed.reason;
  } finally { queuedScopeActive = false; store().setModelProgress(null); }
}

async function clusterAudioGraph(signal?: AbortSignal): Promise<void> {
  const store = useGraphStore.getState;
  const docs = documentNodes();
  if (!docs.some(n => n.fileType === 'audio')) return;
  const result = await aggRequest<ClusterDone>({ requestId: 0, type: 'cluster', ids: docs.map(n => n.id), edges: toLinkInput(store().edges) }, undefined, { signal });
  store().patchNodes(new Map(Object.entries(result.clusters).map(([id, cluster])=>[id,{cluster}])));
  store().setLocalClusterNames(computeLocalClusterNames(store().nodes));
  layoutSetLinks(toLinkInput(store().edges)); layoutSetClusters(result.clusters); layoutReheat(0.5);
}

/** Save explicit corrections separately from model evidence and immediately refresh links. */
export function setAudioInstruments(ids: string[], labels?: string[]): Promise<{ saved: boolean; count: number }> {
  const confirmed = labels === undefined ? undefined : [...new Set(labels.filter(label => INSTRUMENT_LABELS.includes(label)))];
  return enqueueRun(async () => {
    const { saveAudioGraph } = await import('../audio/saveAudioGraph');
    const { useCorpusStore } = await import('../store/corpusStore');
    const state = useGraphStore.getState();
    if (state.phase !== 'ready') throw new Error('Wait for file processing to finish, then try again.');
    const targets = documentNodes().filter(node => ids.includes(node.id) && node.fileType === 'audio' && node.audio);
    if (targets.length === 0) throw new Error('No analyzed audio tracks are available to correct.');
    const patches=targets.map(node=>{
      const audio=node.audio!;
      const sourceLabels=[...new Set(audio.soundReviews?.filter(r=>r.dimension==='source').map(r=>r.labelId))];
      const reconciliations:SoundReview[]=confirmed===undefined?[]:sourceLabels.map(labelId=>({labelId,dimension:'source',scope:'track',at:new Date().toISOString(),
        evidenceRunId:audio.recognition?.runId??'unknown',decision:confirmed.includes(labelId)?'confirmed':'rejected'}));
      if((audio.soundReviews?.length??0)+reconciliations.length>500)throw new Error('Review history limit reached. Export this graph before adding more reviews.');
      return [node.id,{audio:{...audio,confirmedInstruments:confirmed,...(confirmed!==undefined&&audio.confirmedDjTags?{confirmedDjTags:{...audio.confirmedDjTags,source:confirmed}}:{}),...(audio.soundReviews?{soundReviews:[...audio.soundReviews,...reconciliations]}:{})}}] as const;
    });
    state.patchNodes(new Map(patches));
    markDocsDirty(targets.map(node => node.id));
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
export function setAudioReview(id: string, labelId: string, dimension: SoundReview['dimension'], decision: SoundReview['decision']): Promise<void> {
  return enqueueRun(async () => {
    const state=useGraphStore.getState();
    if(state.phase!=='ready')throw new Error('Wait for analysis to finish before reviewing.');
    const node=documentNodes().find(n=>n.id===id && n.fileType==='audio');
    if(!node?.audio?.recognition)throw new Error('No recognition evidence is available.');
    const review:SoundReview={labelId,dimension,decision,scope:'track',at:new Date().toISOString(),evidenceRunId:node.audio.recognition.runId};
    if(sanitizeSoundReviews([review]).length!==1)throw new Error('Unsupported review label.');
    const history=node.audio.soundReviews??[];
    if(history.length>=500)throw new Error('Review history limit reached. Export this graph before adding more reviews.');
    const soundReviews=[...history,review];
    const confirmedInstruments=node.audio.confirmedInstruments===undefined||review.dimension!=='source'?node.audio.confirmedInstruments
      :node.audio.confirmedInstruments.filter(label=>{
        const latest=soundReviews.filter(r=>r.dimension==='source'&&r.labelId===label).at(-1);
        return !latest||latest.decision==='confirmed';
      });
    state.patchNodes(new Map([[id,{audio:{...node.audio,soundReviews,confirmedInstruments}}]]));
    markDocsDirty([id]);
    const edges=await refreshMusicEdges(documentNodes(), state.edges);
    useGraphStore.getState().setEdges(edges);layoutSetLinks(toLinkInput(edges));layoutReheat(.5);
    const {saveAudioGraph}=await import('../audio/saveAudioGraph');
    await saveAudioGraph();
  });
}

/** Save a listener's fix for one shown sound tag ("Not sure? Fix it"). Display only: no scores, links or reviews change. */
export function setAudioTagFix(id: string, fix: Omit<SoundTagFix, 'at'>): Promise<string> {
  return enqueueRun(async () => {
    if (useGraphStore.getState().phase !== 'ready') throw new Error('Wait for file processing to finish.');
    const node = documentNodes().find(n => n.id === id && n.fileType === 'audio' && n.audio);
    if (!node) throw new Error('No analyzed audio track is available to correct.');
    const saved = sanitizeSoundTagFixes([{ ...fix, at: new Date().toISOString() }]);
    if (saved?.length !== 1) throw new Error('Unsupported sound tag.');
    const history = node.audio!.soundTagFixes ?? [];
    if (history.length >= SOUND_TAG_FIX_LIMIT) throw new Error('Fix history limit reached. Export this graph before adding more fixes.');
    useGraphStore.getState().patchNodes(new Map([[id, { audio: { ...node.audio!, soundTagFixes: [...history, saved[0]] } }]]));
    markDocsDirty([id]);
    const { saveAudioGraph } = await import('../audio/saveAudioGraph');
    return saveAudioGraph();
  });
}

/** Analyze older/restored tracks on demand and rebuild their relationships. */
export function analyzeAudioCorpus(forceIds: string[] = [], signal?: AbortSignal): Promise<void> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) abort();
  signal?.addEventListener('abort', abort, { once: true });
  registerIngestAbort(controller);
  const analysisSignal = controller.signal;
  return enqueueRun(async () => {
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
  }, { signal: analysisSignal }).finally(() => {
    signal?.removeEventListener('abort', abort);
    clearIngestAbort(controller);
  });
}

/** Reviewed DJ labels are independent of automatic estimates and survive reanalysis. */
export function setAudioDjTags(id: string, labels?: ConfirmedDjTags): Promise<boolean> {
  return enqueueRun(async () => {
    const { saveAudioGraph } = await import('../audio/saveAudioGraph');
    const { useCorpusStore } = await import('../store/corpusStore');
    if (useGraphStore.getState().phase !== 'ready') throw new Error('Wait for file processing to finish.');
    const node=documentNodes().find(n=>n.id===id && n.fileType==='audio' && n.audio);
    if (!node) throw new Error('No analyzed audio track is available to correct.');
    const audio=node.audio!;
    const confirmedDjTags=labels===undefined?undefined:sanitizeConfirmedDjTags(labels);
    if(labels!==undefined&&!confirmedDjTags)throw new Error('Invalid DJ corrections.');
    // A newly saved snapshot supersedes earlier reviews, including labels merged across dimensions.
    // Append canonical decisions instead of clearing history, so a later individual review can still override it.
    const reviewedLabels=new Map<string, {labelId:string;dimension:'source'|'effect'|'character'}>();
    for(const review of audio.soundReviews??[]){
      let dimension=review.dimension, labelId=canonicalReviewLabel(dimension,review.labelId);
      if(dimension==='effect'||dimension==='source'){
        // Keep historical source-to-effect identities governed by the surviving production snapshot.
        const merged=mergedDjLabel(dimension==='effect'?'production':'source',labelId);
        if(dimension==='effect'&&merged.group==='production')continue;
        dimension=merged.group==='production'?'effect':merged.group;labelId=merged.label;
      }
      if(dimension!=='source'&&dimension!=='character'&&dimension!=='effect')continue;
      reviewedLabels.set(`${dimension}:${labelId}`,{labelId,dimension});
    }
    const reconciliations:SoundReview[]=confirmedDjTags===undefined?[]:[...reviewedLabels.values()].map<SoundReview>(({labelId,dimension})=>({labelId,dimension,scope:'track',at:new Date().toISOString(),
      evidenceRunId:audio.recognition?.runId??'unknown',decision:confirmedDjTags[dimension==='effect'?'production':dimension].includes(labelId)?'confirmed':'rejected'}))
      .filter(review=>latestSoundReview(audio.soundReviews,review.dimension,review.labelId)?.decision!==review.decision);
    if((audio.soundReviews?.length??0)+reconciliations.length>500)throw new Error('Review history limit reached. Export this graph before adding more reviews.');
    useGraphStore.getState().patchNodes(new Map([[id,{audio:{...audio,confirmedDjTags,
      ...(confirmedDjTags?{confirmedInstruments:[...confirmedDjTags.source]}:{}),
      ...(audio.soundReviews?{soundReviews:[...audio.soundReviews,...reconciliations]}:{})}}]]));
    markDocsDirty([id]);
    const state = useGraphStore.getState();
    const edges = await refreshMusicEdges(documentNodes(), state.edges);
    state.setEdges(edges); layoutSetLinks(toLinkInput(edges)); layoutReheat(.5);
    await saveAudioGraph();
    return useCorpusStore.getState().mode === 'local';
  });
}
