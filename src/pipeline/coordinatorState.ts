/**
 * Shared coordinator bookkeeping state and small pure/store helpers used
 * across ingest, corpus-wide passes, audio analysis, document removal, and
 * corpus reset.
 */

import type { DocNode, Edge } from '../model/types';
import { useGraphStore } from '../store/graphStore';
import { textStore } from '../store/runtimeStores';
import { getDocTexts, hasDocTextSync } from '../store/textHydration';
import { useUiStore } from '../store/uiStore';
import { getPool } from '../workers/pool';
import { sha256Hex } from './hash';

/**
 * Lexical metadata (term frequencies, original filename) lives outside
 * DocNode; kept per docId for corpus-wide lexical reruns. Docs hydrated
 * from cache are backfilled via a worker 'analyze' pass. Md link targets
 * live in mdLinkTargetsStore instead (they're not recoverable from
 * extracted text, so they're persisted directly rather than backfilled).
 */
export interface LexMeta {
  tf: Record<string, number>;
  phraseTf: Record<string, number>;
  totalTerms: number;
  fileName: string;
  /** Top-level symbols defined in a code file (empty for other types). */
  symbols: string[];
}

export const lexMeta = new Map<string, LexMeta>();

/** docId -> ephemeral ingest fileId/name of the CURRENT run (status chips). */
export const fileIdOfDoc = new Map<string, string>();
export const nameOfDoc = new Map<string, string>();

// Parsed documents and vectors can survive a cancelled/failed corpus pass.
// Keep duplicate re-drops retryable until all derived connections are current.
let derivedPassesIncomplete = false;

export function isDerivedPassesIncomplete(): boolean {
  return derivedPassesIncomplete;
}

export function setDerivedPassesIncomplete(value: boolean): void {
  derivedPassesIncomplete = value;
}

/** Files in the latest ingest run whose saved results were reused instead of re-analysed. */
let ingestReuse = { reused: 0, total: 0 };

export function resetIngestReuse(): void {
  ingestReuse = { reused: 0, total: 0 };
}

export function incrementIngestReused(): void {
  ingestReuse.reused += 1;
}

export function setIngestReuseTotal(total: number): void {
  ingestReuse.total = total;
}

export function consumeIngestReuse(): { reused: number; total: number } {
  const snapshot = ingestReuse;
  ingestReuse = { reused: 0, total: 0 };
  return snapshot;
}

/**
 * A node id is derived from file content, so a reset followed by adding the
 * same file creates the same id in a different corpus. Track the logical
 * analysis owner separately from that id: cancellation callbacks can keep
 * their completed-evidence ledger only while they still own this corpus/node.
 */
let corpusEpoch = 0;

export function getCorpusEpoch(): number {
  return corpusEpoch;
}

export function bumpCorpusEpoch(): number {
  corpusEpoch += 1;
  return corpusEpoch;
}

export const audioAnalysisOwners = new Map<string, symbol>();

export function ownsAudioAnalysis(id: string, owner: symbol, epoch: number): boolean {
  return corpusEpoch === epoch && audioAnalysisOwners.get(id) === owner;
}

let modelProgressWired = false;

export function wireModelProgress(): void {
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

export function basename(path: string): string {
  const normalized = path.replace(/\\/g, '/');
  const slash = normalized.lastIndexOf('/');
  return slash >= 0 ? normalized.slice(slash + 1) : normalized;
}

export function parentDir(path: string | undefined): string | undefined {
  if (!path) return undefined;
  const normalized = path.replace(/\\/g, '/');
  const slash = normalized.lastIndexOf('/');
  return slash > 0 ? normalized.slice(0, slash) : undefined;
}

export function makeSummary(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > 200 ? `${flat.slice(0, 200).trimEnd()}…` : flat;
}

export function documentNodes(): DocNode[] {
  return useGraphStore.getState().nodes.filter((n) => n.kind === 'document');
}

export function toLinkInput(edges: Edge[]): { source: string; target: string; weight: number }[] {
  return edges.map((e) => ({ source: e.source, target: e.target, weight: e.weight }));
}

/** Corpus identity = SHA-256 over the sorted doc ids (spec §8.4). */
export async function computeCorpusHash(): Promise<string> {
  const sortedIds = documentNodes()
    .map((n) => n.id)
    .sort();
  return sha256Hex(sortedIds.join(''));
}

/** A failed mutation must release controls before the next queued run starts. */
export function settleMutationProgress(): void {
  const store = useGraphStore.getState();
  store.setModelProgress(null);
  store.setPhase(documentNodes().length > 0 ? 'ready' : 'idle');
}

/**
 * Rehydrate every id and fail the pass if a readable document is still
 * missing from textStore. getDocTexts throws on IndexedDB errors; this
 * catches the leftover case where hasDocTextSync is true but the record
 * was gone, so callers cannot treat a real document as ''.
 */
export async function hydrateCorpusTexts(ids: readonly string[]): Promise<void> {
  await getDocTexts(ids);
  const missing = ids.filter((id) => hasDocTextSync(id) && !textStore.has(id));
  if (missing.length > 0) {
    throw new Error(
      `Failed to rehydrate full text for ${missing.length} document${missing.length === 1 ? '' : 's'}.`,
    );
  }
}
