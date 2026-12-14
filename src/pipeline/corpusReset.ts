/**
 * Full corpus teardown: invalidates in-flight audio/flush epochs, resets
 * layout, graph store, runtime stores, UI selections, and active chat state.
 */

import { cancelChat } from '../chat/chatCancellation';
import { layoutReset } from '../layout/layoutBridge';
import { useChatStore } from '../store/chatStore';
import { useGraphStore } from '../store/graphStore';
import { cancelAllMusicJobs, setPendingAudioTags } from '../store/musicJobs';
import { clearRuntimeStores } from '../store/runtimeStores';
import { useUiStore } from '../store/uiStore';
import { clearVersionCatchUp } from './audioPipeline';
import {
  audioAnalysisOwners,
  bumpCorpusEpoch,
  fileIdOfDoc,
  lexMeta,
  nameOfDoc,
  setDerivedPassesIncomplete,
} from './coordinatorState';
import { resetSemanticIndex } from './corpusPasses';
import { abortEagerFlush } from './eagerFlush';

/** Full teardown: layout, graph store, runtime stores, UI selections, chat. */
export function resetCorpus(): void {
  // Invalidate callbacks before aborting them. A cancelled analyzer may still
  // publish its final partial synchronously as it observes the abort.
  bumpCorpusEpoch();
  abortEagerFlush();
  clearVersionCatchUp();
  audioAnalysisOwners.clear();
  setPendingAudioTags(null);
  cancelAllMusicJobs();
  layoutReset();
  useGraphStore.getState().reset();
  clearRuntimeStores();
  lexMeta.clear();
  fileIdOfDoc.clear();
  nameOfDoc.clear();
  setDerivedPassesIncomplete(false);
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
