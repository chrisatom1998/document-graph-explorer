import { EMBED_DIMS, EMBEDDING_FINGERPRINT } from '../config';
import type { DocNode, GraphExport, LinkRef } from '../model/types';
import { useSettingsStore } from '../store/settingsStore';
import { useUiStore } from '../store/uiStore';
import { getDb, type DocumentRecord, type EmbeddingRecord, type SnapshotRecord } from './db';

export interface CachedDoc {
  node: DocNode;
  text: string;
  chunkTexts: string[];
  chunkVectors: Float32Array | null;
  docVector: Float32Array | null;
  mdLinkTargets: string[];
  docLinks: LinkRef[];
}

/** Lightweight snapshot summary for listing (no heavy exportData/positions). */
export interface SnapshotSummary {
  id: number;
  name: string;
  savedAt: number;
  nodeCount: number;
  corpusId?: string;
}

function isQuotaExceeded(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === 'QuotaExceededError') ||
    (err instanceof Error && err.name === 'QuotaExceededError')
  );
}

/** The stored database is newer than this build (e.g. a tab left open across a deploy, or a rollback). */
function isNewerVersion(err: unknown): boolean {
  return (err instanceof DOMException || err instanceof Error) && err.name === 'VersionError';
}

let warnedOnce = false;
let persistenceHealthy = true;
function cacheUnavailable(err: unknown): void {
  persistenceHealthy = false;
  if (warnedOnce) return;
  warnedOnce = true;
  console.warn(
    '[knowledge-nebula] IndexedDB unavailable — session caching disabled for this visit.',
    err,
  );
  useUiStore
    .getState()
    .pushToast(
      isQuotaExceeded(err)
        ? "Storage is full — your session won't be saved. Clear cached data in Settings to free space."
        : isNewerVersion(err)
          ? "Your saved library is from a newer version of Resonance. Reload the page to get it; if this message comes back, this session won't be saved."
          : "This browser blocked local storage — your session won't be saved automatically.",
      'warning',
    );
}

/** Let persistence extensions reuse the cache layer's one-time degradation UX. */
export function reportPersistenceUnavailable(err: unknown): void {
  cacheUnavailable(err);
}

/**
 * False while IndexedDB persistence is degraded (private mode, quota,
 * blocked upgrade). Full-text eviction (store/textHydration.ts) keys off this:
 * while degraded, memory may be the only copy of a document. Restored once a
 * cache clear or document write succeeds.
 */
export function isPersistenceHealthy(): boolean {
  return persistenceHealthy;
}

export function _resetPersistenceHealthForTests(): void {
  warnedOnce = false;
  persistenceHealthy = true;
}

function nonEmpty(a: Float32Array | null | undefined): Float32Array | null {
  return a && a.length > 0 ? a : null;
}

export function validDocVector(
  vector: Float32Array | null | undefined,
): vector is Float32Array {
  return vector instanceof Float32Array && vector.length === EMBED_DIMS;
}

export function validChunkVectors(
  vectors: Float32Array | null | undefined,
  chunkCount: number,
): vectors is Float32Array {
  return (
    vectors instanceof Float32Array &&
    chunkCount > 0 &&
    vectors.length === chunkCount * EMBED_DIMS
  );
}

function compatibleEmbedding(embedding: EmbeddingRecord | undefined): boolean {
  return embedding?.fingerprint === EMBEDDING_FINGERPRINT;
}

/** Joins the documents + embeddings stores for a single content hash. */
export async function lookupDocCache(hash: string): Promise<CachedDoc | undefined> {
  try {
    const db = await getDb();
    const tx = db.transaction(['documents', 'embeddings']);
    const [doc, emb] = await Promise.all([
      tx.objectStore('documents').get(hash),
      tx.objectStore('embeddings').get(hash),
    ]);
    if (!doc) return undefined;
    const compatible = compatibleEmbedding(emb);
    return {
      node: doc.node,
      text: doc.text,
      chunkTexts: doc.chunkTexts,
      // Old records deliberately re-index instead of silently mixing vector
      // spaces after a model or chunking change.
      chunkVectors:
        compatible && validChunkVectors(emb?.chunkVectors, doc.chunkTexts.length)
          ? emb!.chunkVectors
          : null,
      docVector: compatible && validDocVector(emb?.docVector) ? emb!.docVector : null,
      mdLinkTargets: doc.mdLinkTargets ?? [],
      docLinks: doc.docLinks ?? [],
    };
  } catch (err) {
    cacheUnavailable(err);
    return undefined;
  }
}

export async function lookupGraphCache(
  corpusHash: string,
): Promise<
  | { exportData: GraphExport; positions: Record<string, [number, number, number]> }
  | undefined
> {
  try {
    const db = await getDb();
    const rec = await db.get('graphs', corpusHash);
    if (!rec) return undefined;
    return { exportData: rec.exportData, positions: rec.positions ?? {} };
  } catch (err) {
    cacheUnavailable(err);
    return undefined;
  }
}

export interface SaveDocsOptions {
  signal?: AbortSignal;
  onChunkSaved?: (ids: string[]) => void;
}

const DOC_CACHE_WRITE_CHUNK_SIZE = 100;

function waitForIdleBudget(timeout = 100, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    let done = false;
    let timerId: ReturnType<typeof setTimeout> | undefined;
    let idleId: number | undefined;
    const finish = () => {
      if (done) return;
      done = true;
      signal?.removeEventListener('abort', onAbort);
      resolve();
    };
    const onAbort = () => {
      if (idleId !== undefined) globalThis.cancelIdleCallback?.(idleId);
      if (timerId !== undefined) clearTimeout(timerId);
      finish();
    };
    if (typeof globalThis.requestIdleCallback === 'function') {
      idleId = globalThis.requestIdleCallback(finish, { timeout });
    } else {
      timerId = setTimeout(finish, 0);
    }
    if (!done) {
      signal?.addEventListener('abort', onAbort, { once: true });
    }
  });
}

async function saveDocsChunk(docs: CachedDoc[]): Promise<void> {
  const db = await getDb();
  const tx = db.transaction(['documents', 'embeddings'], 'readwrite', {
    durability: 'relaxed',
  });
  const docStore = tx.objectStore('documents');
  const embStore = tx.objectStore('embeddings');
  // Backstop against text eviction (store/textHydration.ts): an evicted doc
  // reads back as '' from textStore, and a write built from that must never
  // clobber the non-empty text already persisted under the same content-hash
  // key. Empty-over-empty and first writes of genuinely empty docs still pass.
  const preservedText = new Map<string, string>();
  await Promise.all(
    docs
      .filter((d) => d.text === '')
      .map(async (d) => {
        const existing = await docStore.get(d.node.id);
        if (existing !== undefined && existing.text !== '') {
          preservedText.set(d.node.id, existing.text);
        }
      }),
  );
  const ops: Promise<unknown>[] = [];
  for (const d of docs) {
    const hash = d.node.id;
    const docRec: DocumentRecord = {
      hash,
      node: d.node,
      text: preservedText.get(hash) ?? d.text,
      chunkTexts: d.chunkTexts,
      mdLinkTargets: d.mdLinkTargets,
      docLinks: d.docLinks,
    };
    ops.push(docStore.put(docRec));
    const persistVectors = useSettingsStore.getState().cacheEmbeddings;
    const docVector = persistVectors ? nonEmpty(d.docVector) : null;
    const chunkVectors = persistVectors ? nonEmpty(d.chunkVectors) : null;
    if (docVector || chunkVectors) {
      const embRec: EmbeddingRecord = {
        hash,
        fingerprint: EMBEDDING_FINGERPRINT,
        docVector: docVector ?? new Float32Array(0),
        chunkVectors: chunkVectors ?? new Float32Array(0),
        nChunks: chunkVectors ? Math.floor(chunkVectors.length / EMBED_DIMS) : 0,
      };
      ops.push(embStore.put(embRec));
    }
  }
  ops.push(tx.done);
  await Promise.all(ops);
}

export async function saveDocsToCache(
  docs: CachedDoc[],
  options?: SaveDocsOptions,
  // Reports whether the write actually committed, so callers tracking unsaved
  // work (see dirtyDocIds) can keep it queued when the cache is unavailable,
  // over quota, or aborted instead of dropping it.
): Promise<boolean> {
  const signal = options?.signal;
  if (signal?.aborted) return false;
  if (docs.length === 0) return true;
  const chunks: CachedDoc[][] = [];
  for (let i = 0; i < docs.length; i += DOC_CACHE_WRITE_CHUNK_SIZE) {
    chunks.push(docs.slice(i, i + DOC_CACHE_WRITE_CHUNK_SIZE));
  }
  for (const chunk of chunks) {
    if (chunks.length > 1) {
      await waitForIdleBudget(100, signal);
    }
    if (signal?.aborted) return false;
    try {
      await saveDocsChunk(chunk);
    } catch (err) {
      cacheUnavailable(err);
      return false;
    }
    persistenceHealthy = true;
    options?.onChunkSaved?.(chunk.map((d) => d.node.id));
  }
  return true;
}

/** Drops persisted vectors only — document text and originals stay. */
export async function clearEmbeddingsCache(): Promise<boolean> {
  try {
    const db = await getDb();
    await db.clear('embeddings');
    persistenceHealthy = true;
    return true;
  } catch (err) {
    cacheUnavailable(err);
    return false;
  }
}

/** Drops retained original file bytes. "Open original" falls back to the text viewer. */
export async function clearOriginalsCache(): Promise<boolean> {
  try {
    const db = await getDb();
    await db.clear('originals');
    persistenceHealthy = true;
    return true;
  } catch (err) {
    cacheUnavailable(err);
    return false;
  }
}

export async function saveGraphToCache(
  corpusHash: string,
  exportData: GraphExport,
  positions: Record<string, [number, number, number]>,
): Promise<void> {
  try {
    const db = await getDb();
    await db.put('graphs', { corpusHash, exportData, positions, savedAt: Date.now() });
  } catch (err) {
    cacheUnavailable(err);
  }
}

/**
 * Deletes document + embedding records ("remove from knowledge bank").
 * The doc's text and vectors are gone from this browser after this resolves.
 */
export async function deleteDocsFromCache(hashes: string[]): Promise<void> {
  if (hashes.length === 0) return;
  try {
    const db = await getDb();
    const tx = db.transaction(['documents', 'embeddings'], 'readwrite');
    const docStore = tx.objectStore('documents');
    const embStore = tx.objectStore('embeddings');
    await Promise.all([
      ...hashes.map((h) => docStore.delete(h)),
      ...hashes.map((h) => embStore.delete(h)),
      tx.done,
    ]);
  } catch (err) {
    cacheUnavailable(err);
  }
}

/** Deletes one saved graph snapshot (stale corpus after removal). */
export async function deleteGraphFromCache(corpusHash: string): Promise<void> {
  try {
    const db = await getDb();
    await db.delete('graphs', corpusHash);
  } catch (err) {
    cacheUnavailable(err);
  }
}

export async function getSetting<T>(key: string): Promise<T | undefined> {
  try {
    const db = await getDb();
    return (await db.get('settings', key)) as T | undefined;
  } catch (err) {
    cacheUnavailable(err);
    return undefined;
  }
}

export async function setSetting<T>(key: string, value: T): Promise<void> {
  try {
    const db = await getDb();
    await db.put('settings', value, key);
  } catch (err) {
    cacheUnavailable(err);
  }
}

/** Wipes every store ("Clear cached session" in Settings). True on success. */
export async function clearAllCaches(): Promise<boolean> {
  try {
    const db = await getDb();
    const tx = db.transaction(
      ['documents', 'embeddings', 'graphs', 'settings', 'snapshots', 'originals', 'chats', 'corpora', 'library'],
      'readwrite',
    );
    await Promise.all([
      tx.objectStore('documents').clear(),
      tx.objectStore('embeddings').clear(),
      tx.objectStore('graphs').clear(),
      tx.objectStore('settings').clear(),
      tx.objectStore('snapshots').clear(),
      tx.objectStore('originals').clear(),
      tx.objectStore('chats').clear(),
      tx.objectStore('corpora').clear(),
      tx.objectStore('library').clear(),
      tx.done,
    ]);
    persistenceHealthy = true;
    return true;
  } catch (err) {
    cacheUnavailable(err);
    return false;
  }
}

// ---------------------------------------------------------------------------
// Snapshots
// ---------------------------------------------------------------------------

/** Save a named snapshot of the current graph state. */
export async function saveSnapshot(
  name: string,
  corpusHash: string,
  exportData: GraphExport,
  positions: Record<string, [number, number, number]>,
  docHashes: string[],
  corpusId?: string,
): Promise<number | undefined> {
  try {
    const db = await getDb();
    const rec: SnapshotRecord = {
      name,
      savedAt: Date.now(),
      corpusHash,
      docHashes,
      exportData,
      positions,
      corpusId,
    };
    const id = await db.add('snapshots', rec);
    return id;
  } catch (err) {
    cacheUnavailable(err);
    return undefined;
  }
}

/** List all snapshots, most recent first (lightweight — no exportData). */
export async function listSnapshots(): Promise<SnapshotSummary[]> {
  try {
    const db = await getDb();
    const all = await db.getAll('snapshots');
    return all
      .map((r) => ({
        id: r.id!,
        name: r.name,
        savedAt: r.savedAt,
        nodeCount: r.exportData?.nodes?.length ?? 0,
        corpusId: r.corpusId,
      }))
      .sort((a, b) => b.savedAt - a.savedAt);
  } catch (err) {
    cacheUnavailable(err);
    return [];
  }
}

/** Load a full snapshot record by ID. */
export async function loadSnapshot(id: number): Promise<SnapshotRecord | undefined> {
  try {
    const db = await getDb();
    return await db.get('snapshots', id);
  } catch (err) {
    cacheUnavailable(err);
    return undefined;
  }
}

/** Delete a snapshot by ID. */
export async function deleteSnapshot(id: number): Promise<boolean> {
  try {
    const db = await getDb();
    await db.delete('snapshots', id);
    return true;
  } catch (err) {
    cacheUnavailable(err);
    return false;
  }
}
