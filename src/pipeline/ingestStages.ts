/**
 * Ingest stages (a)–(d): file routing, content hashing & deduplication,
 * IndexedDB cache hydration, and worker-pool parsing with batched store commits.
 */

import { assertAudioContent } from '../audio/parseAudio';
import { EMBED_DIMS, MAX_NODES } from '../config';
import { routeFileWithSniff } from '../ingest/fileRouter';
import { repoArtifactReason } from '../ingest/repoArtifacts';
import { layoutAddNodes } from '../layout/layoutBridge';
import type {
  DocNode,
  FileStatus,
  FileType,
  IngestFile,
  LinkRef,
  PoolResponse,
} from '../model/types';
import { lookupDocCache } from '../persistence/cache';
import { hasDocumentRecord, rememberLibraryFiles } from '../persistence/library';
import { putOriginalIfMissing } from '../persistence/originals';
import type { Vec3 } from '../scene/ingestBirth';
import { useGraphStore } from '../store/graphStore';
import {
  chunkStore,
  docLinksStore,
  docVectorStore,
  markDocsDirty,
  mdLinkTargetsStore,
  textStore,
} from '../store/runtimeStores';
import { hasDocTextSync, markDocsPersisted } from '../store/textHydration';
import { mimeForFilename } from '../util/fileMime';
import type { WorkerPool } from '../workers/pool';
import { throwIfAborted } from './aggregatorClient';
import {
  fileIdOfDoc,
  incrementIngestReused,
  isDerivedPassesIncomplete,
  lexMeta,
  makeSummary,
  nameOfDoc,
  parentDir,
  setIngestReuseTotal,
} from './coordinatorState';
import { documentContentId } from './documentId';
import { parsePdf } from './parsers/pdf';

type ParseDone = Extract<PoolResponse, { type: 'parse:done' }>;

// How many parsed documents to commit to the graph/layout/runtime stores in
// one flush. Bounds how often the growing node array / status map are cloned
// during a large ingest without holding all results back to a single commit.
export const PARSE_COMMIT_BATCH = 64;

export interface RoutedFile {
  file: IngestFile;
  fileType: FileType;
}

export interface PendingFile {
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

export interface DedupeResult {
  pending: PendingFile[];
  retryIncomplete: boolean;
  audioOriginals: Map<string, { blob: Blob; name: string }>;
  audioReAdded: boolean;
  audioScope: Set<string>;
}

/** Step (a): route incoming files by extension/sniff; unsupported or repo artifacts go to the ignored tray. */
export function routeIngestFiles(files: IngestFile[]): RoutedFile[] {
  const store = useGraphStore.getState;
  const routed: RoutedFile[] = [];
  for (const file of files) {
    const artifact = repoArtifactReason(file.name);
    if (artifact) {
      store().addIgnored(file.path ?? file.name, artifact);
      continue;
    }
    // A remembered library file was routed when it was first read.
    const fileType =
      file.knownId || file.fileType === 'audio'
        ? file.fileType
        : routeFileWithSniff(file.name, file.bytes);
    if (!fileType) {
      store().addIgnored(file.path ?? file.name, 'unsupported type');
      continue;
    }
    if (fileType === 'audio' && !file.knownId) {
      try {
        assertAudioContent(file.bytes);
      } catch (error) {
        store().addIgnored(file.path ?? file.name, (error as Error).message);
        continue;
      }
    }
    store().setFileStatus({
      fileId: file.fileId,
      name: file.name,
      path: file.path,
      stage: 'queued',
    });
    routed.push({ file, fileType });
  }
  return routed;
}

/** Step (b): compute content ids, dedupe within the drop and against the store, and track audio scope/originals. */
export async function dedupeAndHashFiles(
  routed: RoutedFile[],
  signal?: AbortSignal,
): Promise<DedupeResult> {
  const store = useGraphStore.getState;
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
    if (
      file.knownId &&
      (seenIds.has(file.knownId) ||
        store().nodeIndex[file.knownId] !== undefined ||
        (await hasDocumentRecord(file.knownId)))
    ) {
      // Unchanged library file: its stored record (and original) stand in for the bytes.
      id = file.knownId;
    } else {
      if (file.knownId) {
        // The stored record vanished since the lookup: read the file after all.
        try {
          file = { ...file, bytes: await file.readBytes!(), knownId: undefined };
        } catch (error) {
          store().addIgnored(relPath, error instanceof Error ? error.message : 'could not be read');
          store().setFileStatus({
            fileId: file.fileId,
            name: file.name,
            path: file.path,
            stage: 'error',
            error: 'Could not read the file',
          });
          continue;
        }
      }
      id = await documentContentId(relPath, file.bytes);
      if (file.lastModified !== undefined && file.bytes.byteLength > 0 && !file.reconstructable) {
        remembered.push({
          path: relPath,
          size: file.bytes.byteLength,
          lastModified: file.lastModified,
          docId: id,
          fileType,
        });
      }
    }
    // Reconstructable sources (generated demo docs) skip original retention:
    // their bytes rebuild on demand, so an empty Blob stands in and the
    // thousands of redundant IndexedDB original-writes never happen. A
    // remembered library file's original is already stored.
    const original =
      file.reconstructable || file.knownId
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
      if (existing && isDerivedPassesIncomplete()) retryIncomplete = true;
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
      store().setFileStatus({
        fileId: file.fileId,
        name: file.name,
        path: file.path,
        stage: 'cached',
      });
      incrementIngestReused();
      continue;
    }
    seenIds.add(id);
    pending.push({ file, fileType, id, relPath, original });
  }
  void rememberLibraryFiles(remembered);
  setIngestReuseTotal(routed.length);
  return { pending, retryIncomplete, audioOriginals, audioReAdded, audioScope };
}

/** Step (c): look up pending documents in IndexedDB cache, hydrating hits and returning cache misses. */
export async function hydrateCachedFiles(
  pending: PendingFile[],
  spawnOrigin: Vec3,
  signal?: AbortSignal,
): Promise<PendingFile[]> {
  const store = useGraphStore.getState;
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
    if (!p.file.reconstructable && !p.file.knownId) {
      void putOriginalIfMissing(p.id, p.file.name, p.original);
    }
    store().setFileStatus({
      fileId: p.file.fileId,
      name: p.file.name,
      path: p.file.path,
      stage: 'cached',
    });
    incrementIngestReused();
  }
  return misses;
}

/** Step (d): parse cache misses via parsePdf or the worker pool, flushing commits in bounded batches. */
export async function parseAndCommitMisses(
  misses: PendingFile[],
  pool: WorkerPool,
  spawnOrigin: Vec3,
  signal?: AbortSignal,
): Promise<void> {
  if (misses.length === 0) return;
  const store = useGraphStore.getState;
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
    misses.map((p) => ({
      fileId: p.file.fileId,
      name: p.file.name,
      path: p.file.path,
      stage: 'parsing' as const,
    })),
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
