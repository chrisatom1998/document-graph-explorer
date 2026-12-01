/**
 * Corpus-wide aggregation and embedding passes shared by ingest, removal,
 * embedding rebuilds, and on-demand audio reanalysis:
 *   - lexical backfill & TF-IDF / mention / entity linking
 *   - preliminary lexical clustering
 *   - batched document embedding & full embedding rebuild
 *   - incremental / full semantic similarity + Louvain clustering
 */

import {
  DUP_SIM_THRESHOLD,
  EMBED_DIMS,
  ENTITY_EDGE_MIN_SHARED,
  ENTITY_EDGES_PER_DOC,
  KEYWORD_EDGE_MIN_SHARED,
  KEYWORD_EDGES_PER_DOC,
  MAX_EMBED_TEXT_BYTES,
  MIN_MENTION_TITLE_LEN,
  SIM_RELATIVE_MARGIN,
  SIM_THRESHOLD,
  SIM_TOP_K,
  TFIDF_TOP_N,
} from '../config';
import { computeLocalClusterNames } from '../graph/clusterNaming';
import { buildTitleEdges } from '../graph/titleLinks';
import { layoutReheat, layoutSetClusters, layoutSetLinks } from '../layout/layoutBridge';
import type {
  AggResponse,
  DocNode,
  DuplicatePair,
  Edge,
  FileStatus,
  LexicalDocInput,
  PoolResponse,
} from '../model/types';
import { saveSession } from '../persistence/sessionSave';
import { useGraphStore } from '../store/graphStore';
import {
  chunkStore,
  docVectorStore,
  markDocsDirty,
  mdLinkTargetsStore,
  textStore,
} from '../store/runtimeStores';
import { evictDocTexts, hasDocTextSync } from '../store/textHydration';
import { useUiStore } from '../store/uiStore';
import { truncateToBytes } from '../util/bytes';
import { getPool, type WorkerPool } from '../workers/pool';
import { aggRequest, throwIfAborted } from './aggregatorClient';
import { clusterAudioGraph, refreshMusicEdges } from './audioPipeline';
import { stripBoilerplate } from './boilerplate';
import { chunkText } from './chunker';
import {
  basename,
  computeCorpusHash,
  documentNodes,
  fileIdOfDoc,
  hydrateCorpusTexts,
  lexMeta,
  nameOfDoc,
  setDerivedPassesIncomplete,
  toLinkInput,
  wireModelProgress,
} from './coordinatorState';
import { cancelAndAwaitEagerFlush } from './eagerFlush';
import { addToSemanticIndex, edgesFromIndex, type SemanticIndex } from './similarity';
import { synthesizeTopicNodes } from './topicNodes';
import { selectFallbackTopics } from './topics';

type ParseDone = Extract<PoolResponse, { type: 'parse:done' }>;
type EmbedBatchDone = Extract<PoolResponse, { type: 'embedBatch:done' }>;
type LexicalDone = Extract<AggResponse, { type: 'lexical:done' }>;
type SemanticDone = Extract<AggResponse, { type: 'semantic:done' }>;
type ClusterDone = Extract<AggResponse, { type: 'cluster:done' }>;

// How many documents' chunks to pack into one worker embed request. The worker
// still batches chunks through the model internally; this bounds how many docs
// share a single round trip (and one status/commit flush) so a 2,500-doc
// corpus makes ~tens of requests instead of one per document.
export const EMBED_DOCS_PER_REQUEST = 32;

export interface EmbedTarget {
  id: string;
  title: string;
  chunks: string[];
}

/**
 * Prepare a document for embedding: strip corpus boilerplate, chunk, surface a
 * truncation warning, and stage its chunk texts. Returns null when nothing is
 * embeddable (e.g. a boilerplate-only doc).
 */
export function prepareEmbedTarget(n: DocNode, boilerplate: Set<string>): EmbedTarget | null {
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
export async function runEmbeddingPass(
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
        ? [
            {
              fileId,
              name: nameOfDoc.get(target.id) ?? target.title,
              path: store().nodes[store().nodeIndex[target.id]]?.path,
              stage: 'embedding',
            },
          ]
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
 * Docs in the store without lexical metadata (hydrated from cache or
 * restored by the persistence subsystem) get tf/totalTerms recomputed off
 * the main thread via 'analyze'. Their mdLinkTargets are already in
 * mdLinkTargetsStore (populated at hydration time), so they're untouched here.
 */
export async function backfillLexMeta(pool: WorkerPool, signal?: AbortSignal): Promise<void> {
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
    throw new Error(
      `Lexical analysis failed for ${doc.path ?? doc.title}: ${reason}. Re-add the file to retry.`,
    );
  }
}

/** Ingest step (e): lexical edges, keywords, boilerplate — whole corpus. */
export async function runLexicalPass(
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
    lexEdges = await refreshMusicEdges(documentNodes(), [
      ...lexical.edges,
      ...buildTitleEdges(documentNodes()),
      ...store().edges.filter((e) => e.authored && liveIds.has(e.source) && liveIds.has(e.target)),
    ]);
    boilerplate = new Set(lexical.boilerplateLines);

    const nodesById = new Map(documentNodes().map((n) => [n.id, n]));
    const patches = new Map<string, Partial<DocNode>>();
    for (const [docId, keywords] of Object.entries(lexical.keywordsByDoc)) {
      const existing = nodesById.get(docId);
      if (!existing) continue;
      // Overwrite empty topics or the previous TF-IDF fallback (phrases may
      // have changed). Never clobber Gemini topics, or legacy caches where
      // provenance is unknown (undefined + non-empty topics).
      const overwrite = existing.topics.length === 0 || existing.topicsSource === 'tfidf';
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
export async function runPreliminaryLexicalClusters(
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
    store().patchNodes(
      new Map(Object.entries(result.clusters).map(([id, cluster]) => [id, { cluster }])),
    );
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
export const SEMANTIC_REBUILD_INTERVAL = 25;

/** Cached across ingest runs; cleared on removal/reset to force a rebuild. */
let semanticIndex: SemanticIndex | null = null;
let additionsSinceRebuild = 0;

export function resetSemanticIndex(): void {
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
export async function runSemanticPass(lexEdges: Edge[], signal?: AbortSignal): Promise<boolean> {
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

/**
 * Rebuilds all local vectors after an embedding profile change. Source text is
 * already persisted locally, so this never needs to re-read the original files.
 */
export async function runEmbeddingRebuild(): Promise<void> {
  wireModelProgress();
  const docs = documentNodes().filter(
    (n) => n.fileType !== 'audio' && n.status !== 'unreadable' && hasDocTextSync(n.id),
  );
  if (docs.length === 0) return;
  // Corpus-wide pass: rehydrate evicted full texts up front (the chunking
  // loop below reads textStore synchronously), released again in `finally`.
  await hydrateCorpusTexts(docs.map((n) => n.id));

  const pool = getPool();
  const graph = useGraphStore.getState;
  try {
    setDerivedPassesIncomplete(true);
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
    setDerivedPassesIncomplete(!lexicalComplete || !insightsAreCurrent);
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
