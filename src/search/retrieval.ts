import { EMBED_DIMS, QUERY_MIN_SEMANTIC_SCORE } from '../config';
import type { DocNode } from '../model/types';
import { embedQuery as defaultEmbedQuery } from '../pipeline/coordinator';
import { phraseRespellings, termVariants } from '../pipeline/aliases';
import {
  chunkStore as defaultChunkStore,
  docVectorStore as defaultDocVectorStore,
  textStore as defaultTextStore,
  type ChunkData,
} from '../store/runtimeStores';
import { getDocTexts, hasDocTextSync } from '../store/textHydration';
import { useGraphStore } from '../store/graphStore';
import { annotationKey, useAnnotationStore } from '../store/annotationStore';
import { diversifyRanked, reciprocalRankFusion } from './hybridRank';

export type RetrievalMatchKind = 'title' | 'keyword' | 'semantic' | 'hybrid';

export interface RetrievalHit {
  docId: string;
  docTitle: string;
  /** Omitted for notes/tags/cluster hits that are not a real chunk. */
  passageIndex?: number;
  text: string;
  semanticScore?: number;
  lexicalScore?: number;
  semanticRank?: number;
  lexicalRank?: number;
  fusedScore: number;
  matchKind: RetrievalMatchKind;
}

export interface RetrievalOptions {
  /** Restrict candidates before ranking and applying the result limit. */
  eligibleDocIds?: ReadonlySet<string>;
  limit?: number;
  perDocument?: number;
  timeoutMs?: number;
  minSemanticScore?: number;
  maxPassageChars?: number;
  semantic?: boolean;
  /** Include local notes, tags, and cluster labels as search-only evidence. */
  includeSearchMetadata?: boolean;
  /** Cancel async hydration / query embedding when the caller aborts. */
  signal?: AbortSignal;
}

export interface RetrievalDependencies {
  nodes: DocNode[];
  chunks: ReadonlyMap<string, ChunkData>;
  docVectors: ReadonlyMap<string, Float32Array>;
  texts: ReadonlyMap<string, string>;
  embedQuery: (query: string, signal?: AbortSignal) => Promise<Float32Array>;
  /** Notes/tags keyed by document id (not annotationKey) — search overlay. */
  annotations?: ReadonlyMap<string, { note: string; tags: string[] }>;
  /** Resolved cluster label per document id (AI name ?? local name). */
  clusterNameById?: ReadonlyMap<string, string>;
}

interface Candidate {
  id: string;
  docId: string;
  docTitle: string;
  passageIndex: number;
  text: string;
  groupId: string;
  titleMatch: boolean;
  semanticScore?: number;
  lexicalScore?: number;
  semanticRank?: number;
  lexicalRank?: number;
  identifierHits?: number;
}

const DEFAULT_LIMIT = 12;
const DEFAULT_PER_DOCUMENT = 1;
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_PASSAGE_CHARS = 3_000;
/** Notes/tags/cluster evidence — not a real chunk, must not collide with index 0. */
const EXTRA_PASSAGE_INDEX = -1;

const STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'did', 'do', 'does', 'for',
  'from', 'how', 'in', 'is', 'it', 'of', 'on', 'or', 'that', 'the', 'their',
  'this', 'to', 'was', 'were', 'what', 'when', 'where', 'which', 'who', 'why',
  'with', 'your',
]);

export function retrievalTerms(value: string): string[] {
  return [...new Set(
    (value.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}+#._-]*/gu) ?? [])
      .filter((term) => term.length > 1 && !STOP_WORDS.has(term)),
  )];
}

/**
 * Query tokens that look like codes: letters and digits joined by "-", "_" or "."
 * (PT-01, SEARCH-2214, MC-27001-88412). A passage that contains one is very likely
 * the document the user means, however the rank fusion scores it.
 */
export function identifierTerms(query: string): string[] {
  return [...new Set(
    (query.toLowerCase().match(/[\p{L}\p{N}]+(?:[-_.][\p{L}\p{N}]+)+/gu) ?? [])
      .filter((term) => /\p{L}/u.test(term) && /\p{N}/u.test(term)),
  )];
}

const IDENTIFIER_CHAR = /[\p{L}\p{N}]/u;
const IDENTIFIER_JOINER = /[-_.]/;

/**
 * How many identifiers appear in the text as whole tokens: "PT-01" does not match
 * "PT-010", "XPT-01", "PT-01-A" or "PT-01.2", but does match "PT-01." at a sentence end.
 */
export function identifierHits(identifiers: readonly string[], text: string): number {
  if (identifiers.length === 0) return 0;
  const body = text.toLowerCase();
  const continues = (joinerOrChar: string | undefined, next: string | undefined) =>
    !!joinerOrChar && (IDENTIFIER_CHAR.test(joinerOrChar)
      || (IDENTIFIER_JOINER.test(joinerOrChar) && !!next && IDENTIFIER_CHAR.test(next)));
  return identifiers.filter((id) => {
    for (let at = body.indexOf(id); at >= 0; at = body.indexOf(id, at + 1)) {
      const end = at + id.length;
      if (!continues(body[at - 1], body[at - 2]) && !continues(body[end], body[end + 1])) return true;
    }
    return false;
  }).length;
}

function normalized(value: string): string {
  return value.toLowerCase().replace(/\s+/g, ' ').trim();
}

/** Scripts written without spaces between words: substring is the only word test. */
const UNSPACED_SCRIPT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const WORD_CHAR = /[\p{L}\p{M}\p{N}]/u;
/** Terms this short must match a whole word (plural allowed): 'sla' is not 'slack'. */
const SHORT_TERM_MAX_LEN = 3;

/**
 * Whether `term` occurs in `text` starting at a word boundary. Longer terms may
 * run on as a word prefix so 'invoice' still finds 'invoices' and 'deploy'
 * finds 'deployment'; a plain substring test also let 'shed' match
 * 'published' and 'art' match 'start'. Both inputs are already lowercased.
 */
export function containsTerm(text: string, term: string): boolean {
  if (!term) return false;
  if (UNSPACED_SCRIPT.test(term)) return text.includes(term);
  const wholeWord = term.length <= SHORT_TERM_MAX_LEN;
  for (let at = text.indexOf(term); at >= 0; at = text.indexOf(term, at + 1)) {
    if (at > 0 && WORD_CHAR.test(text[at - 1]!)) continue;
    if (!wholeWord) return true;
    let end = at + term.length;
    if (text[end] === 's') end += 1;
    if (end >= text.length || !WORD_CHAR.test(text[end]!)) return true;
  }
  return false;
}

export function lexicalRelevance(
  query: string,
  text: string,
  title: string = '',
): { score: number; titleMatch: boolean } {
  const queryText = normalized(query);
  if (!queryText) return { score: 0, titleMatch: false };
  const body = normalized(text);
  const normalizedTitle = normalized(title);
  // The whole query also matches as another spelling: 'PostgreSQL' finds 'Postgres Upgrade Plan'.
  const queryForms = [queryText, ...phraseRespellings(queryText)];
  const containsQuery = (haystack: string): boolean => queryForms.some((form) => containsTerm(haystack, form));
  const titleMatch = normalizedTitle.length > 0 && containsQuery(normalizedTitle);
  const exactPhrase = queryText.length > 1 && containsQuery(body);
  const terms = retrievalTerms(query);
  if (terms.length === 0) {
    return { score: (titleMatch ? 0.7 : 0) + (exactPhrase ? 1.2 : 0), titleMatch };
  }
  // A term also hits on another spelling of the same name: 'postgresql' finds 'Postgres'.
  const hits = (haystack: string, term: string): boolean =>
    termVariants(term).some((variant) => containsTerm(haystack, variant));
  const bodyHits = terms.filter((term) => hits(body, term)).length;
  const titleHits = terms.filter((term) => hits(normalizedTitle, term)).length;
  const coverage = bodyHits / terms.length;
  const titleCoverage = titleHits / terms.length;

  // Require meaningful coverage for multi-term questions. This prevents one
  // generic word from turning an unrelated passage into a no-answer false hit.
  if (!titleMatch && !exactPhrase && coverage < (terms.length === 1 ? 1 : 0.4)) {
    return { score: 0, titleMatch: false };
  }

  return {
    score: coverage + titleCoverage * 0.35 + (exactPhrase ? 0.2 : 0) + (titleMatch ? 0.35 : 0),
    titleMatch,
  };
}

function dotProduct(a: Float32Array, b: Float32Array, offset = 0, dims = b.length): number {
  let dot = 0;
  for (let i = 0; i < dims; i++) dot += a[offset + i] * b[i];
  return dot;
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

function withTimeout<T>(promise: Promise<T>, ms: number, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) return Promise.reject(abortError(signal));
  if (ms <= 0 && !signal) return promise;
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
      fn();
    };
    const timer = ms > 0
      ? setTimeout(() => finish(() => reject(new Error(`query embedding timed out after ${ms}ms`))), ms)
      : undefined;
    const onAbort = signal
      ? () => finish(() => reject(abortError(signal)))
      : null;
    if (signal && onAbort) signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => finish(() => resolve(value)),
      (error: unknown) => finish(() => reject(error)),
    );
  });
}

function candidateId(docId: string, passageIndex: number): string {
  return `${docId}\u0000${passageIndex}`;
}

function upsertCandidate(
  candidates: Map<string, Candidate>,
  input: Omit<Candidate, 'id' | 'groupId' | 'titleMatch'> & { titleMatch?: boolean },
): Candidate {
  const id = candidateId(input.docId, input.passageIndex);
  const existing = candidates.get(id);
  if (existing) {
    if (input.semanticScore !== undefined) existing.semanticScore = input.semanticScore;
    if (input.lexicalScore !== undefined) existing.lexicalScore = input.lexicalScore;
    existing.titleMatch ||= input.titleMatch ?? false;
    if (!existing.text && input.text) existing.text = input.text;
    return existing;
  }
  const created: Candidate = {
    ...input,
    id,
    groupId: input.docId,
    titleMatch: input.titleMatch ?? false,
  };
  candidates.set(id, created);
  return created;
}

interface ExtraEvidence {
  cluster: string;
  tags: string[];
  note: string;
}

function extraEvidence(
  node: DocNode,
  annotations: RetrievalDependencies['annotations'],
  clusterNameById: RetrievalDependencies['clusterNameById'],
): ExtraEvidence {
  const annotation = annotations?.get(node.id);
  return {
    cluster: clusterNameById?.get(node.id) ?? '',
    tags: annotation?.tags ?? [],
    note: annotation?.note.trim() ?? '',
  };
}

/** Raw cluster/tag/note text for scoring — labels like "Tags:" are display-only. */
function extraSearchText(extra: ExtraEvidence): string {
  return [extra.cluster, extra.tags.join(' '), extra.note].filter(Boolean).join('\n');
}

function extraSnippet(extra: ExtraEvidence): string {
  const parts: string[] = [];
  if (extra.cluster) parts.push(`Cluster: ${extra.cluster}`);
  if (extra.tags.length) parts.push(`Tags: ${extra.tags.join(', ')}`);
  if (extra.note) parts.push(extra.note);
  return parts.join('\n');
}

function liveDependencies(): RetrievalDependencies {
  const graph = useGraphStore.getState();
  const records = useAnnotationStore.getState().annotations;
  const annotations = new Map<string, { note: string; tags: string[] }>();
  const clusterNameById = new Map<string, string>();
  for (const node of graph.nodes) {
    if (node.kind !== 'document') continue;
    const key = annotationKey(node);
    const record = Object.prototype.hasOwnProperty.call(records, key)
      ? records[key]
      : undefined;
    if (record && (record.note.trim() !== '' || record.tags.length > 0)) {
      annotations.set(node.id, { note: record.note, tags: record.tags });
    }
    const name = graph.clusterNames[node.cluster] ?? graph.localClusterNames[node.cluster];
    if (name) clusterNameById.set(node.id, name);
  }
  return {
    nodes: graph.nodes,
    chunks: defaultChunkStore,
    docVectors: defaultDocVectorStore,
    texts: defaultTextStore,
    embedQuery: defaultEmbedQuery,
    annotations,
    clusterNameById,
  };
}

function passagesForDocument(
  node: DocNode,
  chunks: ReadonlyMap<string, ChunkData>,
  texts: ReadonlyMap<string, string>,
): string[] {
  const chunkTexts = chunks.get(node.id)?.texts.filter(Boolean) ?? [];
  if (chunkTexts.length > 0) return chunkTexts;
  const fullText = texts.get(node.id)?.trim();
  if (fullText) return [fullText];

  // JSON exports intentionally omit source text. Keep imported graphs useful
  // for title/keyword search and local chat by falling back to the bounded
  // document metadata that is part of the graph export. This is lower-fidelity
  // evidence than an indexed passage, but it is still user-owned corpus data.
  const metadata = [
    node.summary,
    node.topics.length > 0 ? `Topics: ${node.topics.join(', ')}` : '',
    node.entities.length > 0 ? `Entities: ${node.entities.join(', ')}` : '',
    node.keywords.length > 0 ? `Keywords: ${node.keywords.join(', ')}` : '',
  ].filter(Boolean).join('\n');
  return metadata ? [metadata] : [];
}

/**
 * Provider-independent hybrid retrieval. All corpus state and embedding work
 * can be injected, so ranking is testable without workers or network access.
 */
export async function retrieveCorpus(
  query: string,
  options: RetrievalOptions = {},
  dependencies?: RetrievalDependencies,
): Promise<RetrievalHit[]> {
  throwIfAborted(options.signal);
  const q = query.trim();
  if (!q) return [];

  const deps: RetrievalDependencies = dependencies ?? liveDependencies();
  const documentNodes = deps.nodes.filter((node) =>
    node.kind === 'document' && (!options.eligibleDocIds || options.eligibleDocIds.has(node.id)),
  );
  if (documentNodes.length === 0) return [];

  const limit = Math.max(1, options.limit ?? DEFAULT_LIMIT);
  const perDocument = Math.max(1, options.perDocument ?? DEFAULT_PER_DOCUMENT);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const minSemanticScore = options.minSemanticScore ?? QUERY_MIN_SEMANTIC_SCORE;
  const maxPassageChars = options.maxPassageChars ?? DEFAULT_MAX_PASSAGE_CHARS;
  const includeSearchMetadata = options.includeSearchMetadata !== false;
  const candidates = new Map<string, Candidate>();
  const identifiers = identifierTerms(q);

  // Full text is evictable (store/textHydration): the loops below fall back
  // to it only for docs with no indexed chunk texts, so rehydrate those few
  // (usually zero) before the synchronous passes. Injected dependencies are
  // self-contained test fixtures — only the live stores hydrate.
  if (dependencies === undefined) {
    const evictedFallbackIds = documentNodes
      .filter(
        (node) =>
          !deps.chunks.get(node.id)?.texts.some(Boolean) &&
          !deps.texts.has(node.id) &&
          hasDocTextSync(node.id),
      )
      .map((node) => node.id);
    if (evictedFallbackIds.length > 0) {
      await getDocTexts(evictedFallbackIds);
      throwIfAborted(options.signal);
    }
  }

  // Lexical pass always runs, including when embeddings are unavailable.
  for (const node of documentNodes) {
    const passages = passagesForDocument(node, deps.chunks, deps.texts);
    const extra = includeSearchMetadata
      ? extraEvidence(node, deps.annotations, deps.clusterNameById)
      : { cluster: '', tags: [], note: '' };
    const extraBody = extraSearchText(extra);
    const extraLex = extraBody
      ? lexicalRelevance(q, extraBody, '')
      : { score: 0, titleMatch: false };
    let matchedBody = false;
    for (let passageIndex = 0; passageIndex < passages.length; passageIndex++) {
      const text = passages[passageIndex];
      const lexical = lexicalRelevance(q, text, node.title);
      if (lexical.score <= 0) continue;
      matchedBody = true;
      const candidate = upsertCandidate(candidates, {
        docId: node.id,
        docTitle: node.title,
        passageIndex,
        text: text.slice(0, maxPassageChars),
        lexicalScore: lexical.score + extraLex.score,
        titleMatch: lexical.titleMatch,
      });
      candidate.identifierHits = identifierHits(identifiers, `${node.title}\n${text}`);
    }
    // A title remains searchable even when an import or unreadable file has
    // no source passages. It is metadata, so do not invent a chunk index.
    if (passages.length === 0) {
      const titleLex = lexicalRelevance(q, '', node.title);
      if (titleLex.score > 0) {
        matchedBody = true;
        upsertCandidate(candidates, {
          docId: node.id,
          docTitle: node.title,
          passageIndex: EXTRA_PASSAGE_INDEX,
          text: node.title,
          lexicalScore: titleLex.score + extraLex.score,
          titleMatch: titleLex.titleMatch,
        });
      }
    }
    // Notes, tags, and cluster names are first-class lexical evidence when
    // the body itself does not mention the query (e.g. "legal-hold").
    if (!matchedBody && extraLex.score > 0) {
      upsertCandidate(candidates, {
        docId: node.id,
        docTitle: node.title,
        passageIndex: EXTRA_PASSAGE_INDEX,
        text: extraSnippet(extra).slice(0, maxPassageChars),
        lexicalScore: extraLex.score,
        titleMatch: false,
      });
    }
  }

  const hasSemanticIndex =
    [...deps.docVectors.values()].some((vector) => vector.length > 0) ||
    [...deps.chunks.values()].some((chunk) => (chunk.vectors?.length ?? 0) > 0);

  // Semantic failure is an expected local-first degradation path. Callers
  // can skip it for the immediate lexical pass shown while the model loads,
  // and imported graphs without vectors should not load the model pointlessly.
  if (options.semantic !== false && hasSemanticIndex) try {
    throwIfAborted(options.signal);
    const embedPromise = options.signal ? deps.embedQuery(q, options.signal) : deps.embedQuery(q);
    const queryVector = await withTimeout(embedPromise, timeoutMs, options.signal);
    throwIfAborted(options.signal);
    const titleById = new Map(documentNodes.map((node) => [node.id, node.title]));
    const coveredByChunks = new Set<string>();

    for (const [docId, chunkData] of deps.chunks) {
      if (!titleById.has(docId)) continue;
      const vectors = chunkData.vectors;
      if (!vectors?.length) continue;
      const dims = chunkData.dims > 0 ? chunkData.dims : EMBED_DIMS;
      if (dims !== queryVector.length || vectors.length < dims) continue;
      coveredByChunks.add(docId);
      const chunkCount = Math.min(chunkData.texts.length, Math.floor(vectors.length / dims));
      for (let passageIndex = 0; passageIndex < chunkCount; passageIndex++) {
        const semanticScore = dotProduct(vectors, queryVector, passageIndex * dims, dims);
        if (semanticScore < minSemanticScore) continue;
        const passageText = chunkData.texts[passageIndex] ?? '';
        const candidate = upsertCandidate(candidates, {
          docId,
          docTitle: titleById.get(docId) ?? docId.slice(0, 8),
          passageIndex,
          text: passageText.slice(0, maxPassageChars),
          semanticScore,
        });
        // A passage can carry the exact code yet miss the lexical coverage gate on a long query.
        candidate.identifierHits ??= identifierHits(identifiers, `${candidate.docTitle}\n${passageText}`);
      }
    }

    for (const [docId, vector] of deps.docVectors) {
      if (!titleById.has(docId)) continue;
      if (coveredByChunks.has(docId) || vector.length !== queryVector.length) continue;
      const semanticScore = dotProduct(vector, queryVector);
      if (semanticScore < minSemanticScore) continue;
      // Snippet only — an evicted/absent full text must not drop the hit.
      const text = deps.texts.get(docId) ?? deps.chunks.get(docId)?.texts[0] ?? '';
      const candidate = upsertCandidate(candidates, {
        docId,
        docTitle: titleById.get(docId) ?? docId.slice(0, 8),
        passageIndex: 0,
        text: text.slice(0, maxPassageChars),
        semanticScore,
      });
      candidate.identifierHits ??= identifierHits(identifiers, `${candidate.docTitle}\n${text}`);
    }
  } catch (error) {
    if (options.signal?.aborted) throw abortError(options.signal);
    console.warn('[knowledge-nebula] semantic retrieval unavailable - lexical results only', error);
  }

  const semantic = [...candidates.values()]
    .filter((candidate) => candidate.semanticScore !== undefined)
    .sort((a, b) => (b.semanticScore ?? 0) - (a.semanticScore ?? 0) || a.id.localeCompare(b.id));
  const lexical = [...candidates.values()]
    .filter((candidate) => candidate.lexicalScore !== undefined)
    .sort((a, b) => (b.lexicalScore ?? 0) - (a.lexicalScore ?? 0) || a.id.localeCompare(b.id));
  semantic.forEach((candidate, index) => { candidate.semanticRank = index + 1; });
  lexical.forEach((candidate, index) => { candidate.lexicalRank = index + 1; });

  const fused = reciprocalRankFusion([...candidates.values()]);
  return diversifyRanked(fused, limit, perDocument).map((candidate) => ({
    docId: candidate.docId,
    docTitle: candidate.docTitle,
    ...(candidate.passageIndex >= 0 ? { passageIndex: candidate.passageIndex } : {}),
    text: candidate.text,
    ...(candidate.semanticScore === undefined ? {} : { semanticScore: candidate.semanticScore }),
    ...(candidate.lexicalScore === undefined ? {} : { lexicalScore: candidate.lexicalScore }),
    ...(candidate.semanticRank === undefined ? {} : { semanticRank: candidate.semanticRank }),
    ...(candidate.lexicalRank === undefined ? {} : { lexicalRank: candidate.lexicalRank }),
    fusedScore: candidate.score,
    matchKind: candidate.titleMatch
      ? 'title'
      : candidate.semanticRank && candidate.lexicalRank
        ? 'hybrid'
        : candidate.semanticRank
          ? 'semantic'
          : 'keyword',
  }));
}
