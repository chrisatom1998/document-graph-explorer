/**
 * Document removal flow: cleans UI references, removes nodes from graph and
 * runtime stores, handles last-document teardown, or rebuilds layout and
 * corpus-wide links for survivors before crash-safe persistence and cache purge.
 */

import { layoutAddNodes, layoutReset } from '../layout/layoutBridge';
import {
  deleteDocsFromCache,
  deleteGraphFromCache,
  reportPersistenceUnavailable,
} from '../persistence/cache';
import {
  markActiveCorpusEmpty,
  unreferencedDocumentIds,
} from '../persistence/corpusRepository';
import { deleteOriginals } from '../persistence/originals';
import { saveSession } from '../persistence/sessionSave';
import { getNodePosition } from '../scene/positionBuffer';
import { useGraphStore } from '../store/graphStore';
import {
  chunkStore,
  dirtyDocIds,
  docLinksStore,
  docVectorStore,
  mdLinkTargetsStore,
  textStore,
} from '../store/runtimeStores';
import { evictDocTexts, forgetPersistedDocs } from '../store/textHydration';
import { useUiStore } from '../store/uiStore';
import { getPool } from '../workers/pool';
import { clusterAudioGraph } from './audioPipeline';
import {
  computeCorpusHash,
  documentNodes,
  fileIdOfDoc,
  lexMeta,
  nameOfDoc,
  setDerivedPassesIncomplete,
  settleMutationProgress,
} from './coordinatorState';
import { resetSemanticIndex, runLexicalPass, runSemanticPass } from './corpusPasses';
import { resetCorpus } from './corpusReset';
import { cancelAndAwaitEagerFlush } from './eagerFlush';
import { synthesizeTopicNodes } from './topicNodes';

export async function runRemove(ids: string[]): Promise<void> {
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
  setDerivedPassesIncomplete(true);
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
  setDerivedPassesIncomplete(!lexicalComplete || !insightsAreCurrent);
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
