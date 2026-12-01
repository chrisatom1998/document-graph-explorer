import { FOLDER_WATCH_INTERVAL_MS } from '../config';
import { getCorpusRecord, updateCorpusWatch } from '../persistence/corpusRepository';
import type { WatchedFileRecord, WatchedFolderRecord } from '../persistence/db';
import { documentContentId } from '../pipeline/documentId';
import { useCorpusStore } from '../store/corpusStore';
import { useGraphStore } from '../store/graphStore';
import {
  useFolderWatchStore,
  type FolderWatchStatus,
} from '../store/folderWatchStore';
import { useUiStore } from '../store/uiStore';
import {
  armDesktopFolderWatch,
  disarmDesktopFolderWatch,
} from './desktopFolderWatch';
import { scanFolder } from './folderScanner';
import { prepareIngestFiles } from './localFiles';
import { clearReadFailures, reportReadFailures, watchedReadFailurePaths, type ReadFailure } from './readFailures';

let interval: ReturnType<typeof setInterval> | null = null;
let boundCorpusId: string | null = null;
let activeSync: Promise<number> | null = null;
let rerunRequested = false;
let syncGeneration = 0;
const AUDIO_PACK_MISSING_REASON = 'audio model pack is not installed';
const ignoredAudioPackPaths = new Set<string>();

function isSyncCurrent(gen: number, corpusId: string): boolean {
  return (
    gen === syncGeneration &&
    boundCorpusId === corpusId &&
    useCorpusStore.getState().activeCorpusId === corpusId
  );
}

function manifestsEqual(
  left: Record<string, WatchedFileRecord>,
  right: Record<string, WatchedFileRecord>,
): boolean {
  const paths = Object.keys(left);
  if (paths.length !== Object.keys(right).length) return false;
  return paths.every((path) => {
    const a = left[path];
    const b = right[path];
    return Boolean(
      b &&
        a.size === b.size &&
        a.lastModified === b.lastModified &&
        a.docId === b.docId,
    );
  });
}

interface FolderWatchPatch {
  status?: FolderWatchStatus;
  folderName?: string | null;
  lastSyncAt?: number | null;
  lastChangeCount?: number;
  error?: string | null;
}

function setWatchState(patch: FolderWatchPatch): void {
  useFolderWatchStore.getState().setState(patch);
}

function clearTimer(): void {
  if (interval !== null) clearInterval(interval);
  interval = null;
  if (typeof window !== 'undefined') window.removeEventListener('focus', handleWake);
  if (typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', handleVisibilityChange);
  }
  void disarmDesktopFolderWatch();
}

function handleWake(): void {
  void requestFolderSync().catch(() => undefined);
}

function handleVisibilityChange(): void {
  if (document.visibilityState === 'visible') handleWake();
}

function beginMonitoring(corpusId: string, folderName: string): void {
  syncGeneration += 1;
  clearTimer();
  boundCorpusId = corpusId;
  setWatchState({ status: 'watching', folderName, error: null });
  interval = setInterval(() => {
    if (document.visibilityState === 'visible') {
      void requestFolderSync().catch(() => undefined);
    }
  }, FOLDER_WATCH_INTERVAL_MS);
  window.addEventListener('focus', handleWake);
  document.addEventListener('visibilitychange', handleVisibilityChange);
}

async function syncBoundFolder(): Promise<number> {
  const gen = syncGeneration;
  const corpusId = boundCorpusId;
  if (!corpusId || !isSyncCurrent(gen, corpusId)) return 0;
  const record = await getCorpusRecord(corpusId);
  if (!isSyncCurrent(gen, corpusId)) return 0;
  const watch = record?.watch;
  if (!watch || watch.paused) return 0;

  const permission = watch.handle.queryPermission
    ? await watch.handle.queryPermission({ mode: 'read' })
    : 'granted';
  if (!isSyncCurrent(gen, corpusId)) return 0;
  if (permission !== 'granted') {
    clearTimer();
    setWatchState({ status: 'reconnect', folderName: watch.rootName, error: null });
    return 0;
  }

  setWatchState({ status: 'checking', folderName: watch.rootName, error: null });
  const previousReadFailures = [...watchedReadFailurePaths(watch.rootName)];
  const failures: ReadFailure[] = [];
  const scanned = await scanFolder(watch.handle, (failure) => failures.push(failure));
  if (!isSyncCurrent(gen, corpusId)) return 0;
  // Desktop shell only (no-op in browsers): arm a native fs watch on this
  // folder so the NEXT change triggers an immediate sync instead of waiting
  // for the poll. Uses this scan's files to learn the folder's absolute path;
  // deliberately not awaited — it cannot affect the current sync.
  void armDesktopFolderWatch(corpusId, watch.rootName, scanned, handleWake).catch(
    () => undefined,
  );
  const byPath = new Map(scanned.map((entry) => [entry.path!, entry]));
  const changed = scanned.filter((entry) => {
    const previous = watch.files[entry.path!];
    return !previous || previous.size !== entry.file.size || previous.lastModified !== entry.file.lastModified ||
      previousReadFailures.some((path) => entry.path === path || entry.path!.startsWith(`${path}/`));
  });
  const changedPaths = new Set(changed.map((entry) => entry.path!));
  const { files: prepared, deferredPaths, failedPaths } = await prepareIngestFiles(changed, {
    deferredWillRetry: true, // the next poll picks up whatever didn't fit
    onReadError: (failure) => failures.push(failure),
  });
  if (!isSyncCurrent(gen, corpusId)) return 0;
  const preparedByPath = new Map(prepared.map((file) => [file.path!, file]));
  const nextFiles: Record<string, WatchedFileRecord> = {};
  const removeIds = new Set<string>();
  const replacements: { oldId: string; newId: string }[] = [];

  for (const [path, entry] of byPath) {
    const previous = watch.files[path];
    const ingestFile = preparedByPath.get(path);
    if (!ingestFile) {
      // Held back by this batch's total-size cap, not by anything wrong with
      // the file. Keep the prior manifest entry (or none, for a file never
      // seen) so the next scan still sees it as changed and retries it —
      // recording the new size/mtime here would strand it forever.
      if (deferredPaths.has(path) || failedPaths?.has(path)) {
        if (previous) nextFiles[path] = previous;
        continue;
      }
      // A changed file that is now over an ingest limit must not leave the
      // prior revision displayed as though it still matched the folder.
      if (changedPaths.has(path) && previous?.docId) removeIds.add(previous.docId);
      nextFiles[path] = {
        size: entry.file.size,
        lastModified: entry.file.lastModified,
        docId: changedPaths.has(path) ? '' : previous?.docId ?? '',
      };
      continue;
    }
    const docId = await documentContentId(path, ingestFile.bytes);
    if (!isSyncCurrent(gen, corpusId)) return 0;
    nextFiles[path] = {
      size: entry.file.size,
      lastModified: entry.file.lastModified,
      docId,
    };
    if (previous?.docId && previous.docId !== docId) {
      replacements.push({ oldId: previous.docId, newId: docId });
    }
  }

  for (const [path, previous] of Object.entries(watch.files)) {
    if (failures.some((failure) => path === failure.path || (failure.directory && path.startsWith(`${failure.path}/`)))) {
      nextFiles[path] = previous;
      continue;
    }
    if (!byPath.has(path) && previous.docId) removeIds.add(previous.docId);
  }

  let files = prepared.filter((file) => nextFiles[file.path!]?.docId);
  const audioFiles = files.filter((file) => file.fileType === 'audio');
  if (audioFiles.length > 0 && typeof document !== 'undefined') {
    const { audioModelPackInstalled } = await import('../audio/modelPack');
    const audioInstalled = await audioModelPackInstalled();
    if (!isSyncCurrent(gen, corpusId)) return 0;
    if (!audioInstalled) {
      const skippedIds = new Set<string>();
      for (const file of audioFiles) {
        const path = file.path!;
        const candidateId = nextFiles[path]?.docId;
        if (candidateId) skippedIds.add(candidateId);
        const displayPath = file.path ?? file.name;
        const alreadyReported =
          ignoredAudioPackPaths.has(displayPath) ||
          useGraphStore.getState().ignoredFiles.some(
            (entry) => entry.name === displayPath && entry.reason === AUDIO_PACK_MISSING_REASON,
          );
        ignoredAudioPackPaths.add(displayPath);
        if (!alreadyReported) {
          useGraphStore.getState().addIgnored(displayPath, AUDIO_PACK_MISSING_REASON);
        }
        if (watch.files[path]) nextFiles[path] = watch.files[path];
        else delete nextFiles[path];
      }
      if (skippedIds.size > 0) {
        for (let i = replacements.length - 1; i >= 0; i--) {
          if (skippedIds.has(replacements[i].newId)) replacements.splice(i, 1);
        }
      }
      files = files.filter((file) => file.fileType !== 'audio');
    } else {
      ignoredAudioPackPaths.clear();
    }
  }
  if (!isSyncCurrent(gen, corpusId)) return 0;
  const expectedIds = files.map((file) => nextFiles[file.path!]!.docId);
  let acceptedIds = expectedIds;
  if (files.length > 0 || removeIds.size > 0) {
    const { reconcileWatchedFiles } = await import('../pipeline/coordinatorLazy');
    if (!isSyncCurrent(gen, corpusId)) return 0;
    acceptedIds = await reconcileWatchedFiles(
      files,
      [...removeIds],
      replacements,
      expectedIds,
    );
    if (!isSyncCurrent(gen, corpusId)) return 0;
  }

  // Parse/node-limit failures are reported by the ingestion pipeline without
  // rejecting the entire batch. Keep the prior manifest revision (or no entry
  // for a brand-new file) so the next scan retries instead of deleting the
  // last good node and treating the failed replacement as current.
  const accepted = new Set(acceptedIds);
  for (const entry of changed) {
    const path = entry.path!;
    const candidate = nextFiles[path];
    if (!candidate?.docId || accepted.has(candidate.docId)) continue;
    const previous = watch.files[path];
    if (previous) nextFiles[path] = previous;
    else delete nextFiles[path];
  }

  if (!isSyncCurrent(gen, corpusId)) return 0;
  const nextWatch: WatchedFolderRecord = { ...watch, files: nextFiles, paused: false };
  if (watch.paused || !manifestsEqual(watch.files, nextFiles)) {
    await updateCorpusWatch(corpusId, nextWatch);
    if (!isSyncCurrent(gen, corpusId)) return 0;
  }
  const replacedCount = replacements.filter(({ newId }) => accepted.has(newId)).length;
  const changeCount = accepted.size + removeIds.size + replacedCount;
  const pendingReadPaths = [...deferredPaths, ...(failedPaths ?? [])];
  const recovered = new Set(previousReadFailures.filter((path) =>
    !pendingReadPaths.some((pending) => pending === path || pending.startsWith(`${path}/`)) &&
    !failures.some((failure) => failure.path === path || failure.path.startsWith(`${path}/`) ||
      (failure.directory && path.startsWith(`${failure.path}/`)))));
  await clearReadFailures(recovered);
  if (!isSyncCurrent(gen, corpusId)) return 0;
  await reportReadFailures(failures);
  if (!isSyncCurrent(gen, corpusId)) return 0;
  setWatchState({
    status: 'watching',
    folderName: watch.rootName,
    lastSyncAt: Date.now(),
    lastChangeCount: changeCount,
    error: null,
  });
  if (changeCount > 0) {
    useUiStore
      .getState()
      .pushToast(
        `Folder synced — ${changeCount} ${changeCount === 1 ? 'change' : 'changes'} indexed.`,
        'info',
      );
  }
  return changeCount;
}

export function requestFolderSync(): Promise<number> {
  if (activeSync) {
    rerunRequested = true;
    return activeSync;
  }
  const gen = syncGeneration;
  const corpusId = boundCorpusId;
  activeSync = syncBoundFolder()
    .catch((error: unknown) => {
      if (corpusId && isSyncCurrent(gen, corpusId)) {
        const message = error instanceof Error ? error.message : String(error);
        setWatchState({ status: 'error', error: message });
      }
      throw error;
    })
    .finally(() => {
      activeSync = null;
      if (rerunRequested) {
        rerunRequested = false;
        if (corpusId && isSyncCurrent(gen, corpusId)) {
          void requestFolderSync().catch(() => undefined);
        }
      }
    });
  return activeSync;
}

export async function suspendFolderWatcher(): Promise<void> {
  syncGeneration += 1;
  clearTimer();
  boundCorpusId = null;
  rerunRequested = false;
  ignoredAudioPackPaths.clear();
  if (activeSync) await activeSync.catch(() => 0);
}

export function folderWatchingSupported(): boolean {
  return typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';
}

/**
 * Re-arms watching for whichever corpus is now active. Resolves once the watch
 * STATE is published and monitoring is re-armed — the catch-up scan is kicked
 * off but deliberately not awaited, because that scan reaches
 * `reconcileWatchedFiles`, which enqueues onto the same FIFO run queue. Awaiting
 * it from inside an `enqueueRun` callback (corpus switch, delete, snapshot
 * restore) would wait on a run that cannot start until the current one ends:
 * a permanent deadlock. Fire-and-forget keeps this function safe to call from
 * inside the queue; the diff lands as a normal queued run right afterwards.
 *
 * Invariant for queued callers: suspend the watcher BEFORE entering the queue
 * (every current caller does), so the `suspendFolderWatcher` drain below can
 * never await a sync that is itself waiting on the queue.
 */
export async function bindFolderWatcherToActiveCorpus(
  options: { isCurrent?: () => boolean } = {},
): Promise<void> {
  if (options.isCurrent && !options.isCurrent()) return;
  await suspendFolderWatcher();
  if (options.isCurrent && !options.isCurrent()) return;
  const corpusId = useCorpusStore.getState().activeCorpusId;
  if (!corpusId || useCorpusStore.getState().mode !== 'local') {
    setWatchState({ status: 'idle', folderName: null, error: null });
    return;
  }
  const stillCurrent = () => (!options.isCurrent || options.isCurrent()) &&
    useCorpusStore.getState().mode === 'local' && useCorpusStore.getState().activeCorpusId === corpusId;
  const record = await getCorpusRecord(corpusId);
  if (!stillCurrent()) return;
  const watch = record?.watch;
  if (!watch) {
    setWatchState({ status: folderWatchingSupported() ? 'idle' : 'unsupported', folderName: null });
    return;
  }
  if (watch.paused) {
    setWatchState({ status: 'paused', folderName: watch.rootName, error: null });
    return;
  }
  const permission = watch.handle.queryPermission
    ? await watch.handle.queryPermission({ mode: 'read' })
    : 'prompt';
  if (!stillCurrent()) return;
  if (permission !== 'granted') {
    setWatchState({ status: 'reconnect', folderName: watch.rootName, error: null });
    return;
  }
  beginMonitoring(corpusId, watch.rootName);
  void requestFolderSync().catch(() => undefined);
}

/**
 * Queued cancellation recovery must not await a scan queued behind itself.
 * Return false so the caller can release the queue, drain outside, and retry.
 * The caller still checks its import generation before every external drain.
 */
export async function tryResumeFolderWatcher(isCurrent: () => boolean): Promise<boolean> {
  if (!isCurrent()) return true;
  if (activeSync) return false;
  await bindFolderWatcherToActiveCorpus({ isCurrent });
  return true;
}

export async function chooseFolderToWatch(): Promise<void> {
  if (!folderWatchingSupported()) {
    setWatchState({ status: 'unsupported' });
    throw new Error('Folder watching is not supported in this browser. You can still drag in a folder once.');
  }
  const corpusId = useCorpusStore.getState().activeCorpusId;
  if (!corpusId) throw new Error('Create a local corpus before watching a folder.');
  const handle = await window.showDirectoryPicker!({ id: 'knowledge-nebula-source', mode: 'read' });
  // Drain AFTER the picker, never before: showDirectoryPicker needs the user
  // activation from this click, and awaiting a scan first can outlive it. An
  // in-flight sync captured the OLD watch record and finishes by writing
  // `{...oldWatch, files, paused:false}` — draining here forces that write to
  // land before the new handle is stored, instead of clobbering it afterwards.
  await suspendFolderWatcher();
  const watch: WatchedFolderRecord = {
    handle,
    rootName: handle.name,
    files: {},
    paused: false,
  };
  await updateCorpusWatch(corpusId, watch);
  beginMonitoring(corpusId, handle.name);
  await requestFolderSync();
}

export async function reconnectFolderWatcher(): Promise<void> {
  const corpusId = useCorpusStore.getState().activeCorpusId;
  if (!corpusId) return;
  const record = await getCorpusRecord(corpusId);
  const watch = record?.watch;
  if (!watch) return;
  const permission = watch.handle.requestPermission
    ? await watch.handle.requestPermission({ mode: 'read' })
    : 'denied';
  if (permission !== 'granted') {
    setWatchState({ status: 'reconnect', folderName: watch.rootName });
    return;
  }
  watch.paused = false;
  await updateCorpusWatch(corpusId, watch);
  beginMonitoring(corpusId, watch.rootName);
  await requestFolderSync();
}

export async function pauseFolderWatcher(): Promise<void> {
  const corpusId = useCorpusStore.getState().activeCorpusId;
  if (!corpusId) return;
  // Drain any in-flight scan first; otherwise its stale paused=false record
  // can land after this write and silently resume the source on next launch.
  await suspendFolderWatcher();
  const record = await getCorpusRecord(corpusId);
  if (!record?.watch) return;
  record.watch.paused = true;
  await updateCorpusWatch(corpusId, record.watch);
  setWatchState({ status: 'paused', folderName: record.watch.rootName });
}

export async function forgetFolderWatcher(): Promise<void> {
  const corpusId = useCorpusStore.getState().activeCorpusId;
  if (!corpusId) return;
  await suspendFolderWatcher();
  await updateCorpusWatch(corpusId, undefined);
  setWatchState({ status: 'idle', folderName: null, lastSyncAt: null, lastChangeCount: 0 });
}
