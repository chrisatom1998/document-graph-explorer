/**
 * Original-file retention: the exact bytes of every ingested file, keyed by
 * content hash (= DocNode.id), so "Open" can hand the user the byte-identical
 * original and the OS default app takes it from there. Local-only like the
 * rest of the cache — originals never leave the browser.
 *
 * Failures degrade like cache.ts: the feature quietly falls back to the text
 * viewer rather than breaking ingest (originals are written fire-and-forget).
 */

import { getDb } from './db';
import type { OriginalFileRecord } from './db';

/** Above this we skip retention (IndexedDB quota safety); Open falls back. */
export const MAX_ORIGINAL_BYTES = 64 * 1024 * 1024;

// Publish the very same Blob used by the write, so hitting Play on a just-added
// clip never has to race an IndexedDB lookup. Release it as soon as the write settles.
const writing = new Map<string, OriginalFileRecord>();

type OriginalListener = (blob: Blob) => void;
const listeners = new Map<string, Set<OriginalListener>>();

/** A restored graph may have rows before the user supplies their original files. */
export function onOriginalAdded(hash: string, listener: OriginalListener) {
  const group = listeners.get(hash) ?? new Set<OriginalListener>();
  listeners.set(hash, group);
  group.add(listener);
  return () => {
    if (group.delete(listener) && !group.size) listeners.delete(hash);
  };
}

function notifyOriginalAdded(hash: string, blob: Blob) {
  listeners.get(hash)?.forEach(listener => {
    // A preview failure must not interrupt saving the original or other listeners.
    try { listener(blob); }
    catch (error) { console.warn('Original file preview failed', error); }
  });
}

// Borrow the importer's Blob, even if the IndexedDB write fails. Quick tagging
// can outlive the import. Neither owner copies the audio or pins it afterwards.
const playing = new Map<string, { record: OriginalFileRecord; users: number }>();
export function holdOriginalForPlayback(hash: string, original: Omit<OriginalFileRecord, 'hash'>) {
  if (!original.blob.size) return () => {};
  const entry = playing.get(hash) ?? { record: { hash, ...original }, users: 0 };
  playing.set(hash, entry);
  entry.users++;
  if (entry.users === 1) notifyOriginalAdded(hash, entry.record.blob);
  return () => {
    if (--entry.users === 0 && playing.get(hash) === entry) playing.delete(hash);
  };
}

/**
 * Store the original bytes for a doc unless already present (re-drops of a
 * known file backfill docs cached before this feature existed).
 */
export async function putOriginalIfMissing(
  hash: string,
  name: string,
  blob: Blob,
): Promise<void> {
  if (blob.size === 0 || blob.size > MAX_ORIGINAL_BYTES) return;
  const rec: OriginalFileRecord = { hash, name, blob };
  writing.set(hash, rec);
  notifyOriginalAdded(hash, blob);
  try {
    const db = await getDb();
    const existing = await db.getKey('originals', hash);
    if (existing !== undefined || writing.get(hash) !== rec) return;
    await db.put('originals', rec);
  } catch {
    // quota / private mode: cache.ts already warned once about persistence
  } finally {
    if (writing.get(hash) === rec) writing.delete(hash);
  }
}

export async function getOriginal(hash: string): Promise<OriginalFileRecord | undefined> {
  const incoming = playing.get(hash)?.record ?? writing.get(hash);
  if (incoming) return incoming;
  try {
    const db = await getDb();
    return await db.get('originals', hash);
  } catch {
    return undefined;
  }
}

/** Removal path: forget originals together with the doc cache records. */
export async function deleteOriginals(hashes: string[]): Promise<void> {
  if (hashes.length === 0) return;
  for (const hash of hashes) {
    writing.delete(hash);
    playing.delete(hash);
  }
  try {
    const db = await getDb();
    const tx = db.transaction('originals', 'readwrite');
    await Promise.all([...hashes.map((h) => tx.store.delete(h)), tx.done]);
  } catch {
    // cache unavailable — nothing to delete
  }
}
