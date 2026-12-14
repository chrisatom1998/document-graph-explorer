import { useEffect } from 'react';
import { hasCancellableIngest } from '../pipeline/ingestCancellation';
import { useCorpusStore } from '../store/corpusStore';
import { useGraphStore } from '../store/graphStore';
import { useMusicJobs } from '../store/musicJobs';
import { useSettingsStore } from '../store/settingsStore';
import { audioModelPackInstalled } from './modelPack';
import { workerCapacity } from './musicWorkerRetention';
import { audioAnalysisUsedBefore, prepareSpeculativeAudioPreload, stopSpeculativeAudioPreload } from './speculativePreload';

function graphSettled(): boolean {
  const { phase } = useGraphStore.getState();
  return phase === 'idle' || phase === 'ready';
}

function available(): boolean {
  // A drop can be queued behind restore before its first phase is visible.
  const { jobs, pendingAudioTags } = useMusicJobs.getState();
  return graphSettled() && !hasCancellableIngest() && !useCorpusStore.getState().switching &&
    !pendingAudioTags?.size && Object.keys(jobs).length === 0;
}

/** Start before opening a picker, without awaiting anything in the user gesture. */
export function preloadSoundWorkspace(): void {
  if (typeof Worker === 'undefined' || workerCapacity() < 4 || !available()) return;
  void prepareSpeculativeAudioPreload(async current => {
    if (!await audioModelPackInstalled() || !current() || !available()) return;
    const { preloadMusicModels } = await import('./analyzeMusic');
    if (!current() || !available()) return;
    await preloadMusicModels(useSettingsStore.getState().musicAnalysisMode, { speculative: true });
  });
}

// Keyboard, touch, mouse and assistive clicks all enter the same warmup.
// Keep these off the generic file/folder and document demo controls.
export const soundImportEvents = {
  onFocus: preloadSoundWorkspace,
  onPointerDown: preloadSoundWorkspace,
  onClickCapture: preloadSoundWorkspace,
};

/** The welcome screen also offers documents. Wait for local restore to finish
 * before treating an empty workspace as a returning sound user's home. */
export function preloadReturningSoundHome(): void {
  const { phase, nodes } = useGraphStore.getState();
  if (phase === 'idle' && !nodes.length && useCorpusStore.getState().mode === 'local' &&
      audioAnalysisUsedBefore()) preloadSoundWorkspace();
}

/** Both layouts use this for actual sound views. Document libraries and
 * portable metadata-only graphs should not start fetching audio weights. */
export function useSoundWorkspacePreload(view: string | null): void {
  const local = useCorpusStore(s => s.mode === 'local' && !s.switching);
  useEffect(() => {
    if (!local) return stopSpeculativeAudioPreload();
    if (!view || hasCancellableIngest()) return;
    if (graphSettled()) return preloadSoundWorkspace();
    // A restored mixed library may be rebuilding its search index. Wait only
    // for this entry, so an unrelated document drop cannot restart a warmup.
    const unsubscribe = useGraphStore.subscribe(s => {
      if (s.phase !== 'ready') return;
      unsubscribe();
      preloadSoundWorkspace();
    });
    return unsubscribe;
  }, [local, view]);
}
