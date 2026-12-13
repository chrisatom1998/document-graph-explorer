import { create } from 'zustand';
import { useGraphStore } from '../../store/graphStore';
import { useUiStore } from '../../store/uiStore';
import { openFilePicker } from '../../ingest/DropZone';
import { openFolderPicker } from '../../ingest/folderPicker';
import { applyComparePick } from '../../ui/openCompare';
import { rememberCenterOrigin } from '../../scene/ingestGesture';

interface PlayerState {
  currentId: string | null;
  playing: boolean;
  repeat: boolean;
  volume: number;
  duration: number | null;
  /** 0..1 through the current clip. */
  progress: number;
  /** Bumped to ask the audio element to (re)start, pause or seek. */
  command: { kind: 'play' | 'pause' | 'seek'; at?: number; nonce: number } | null;
}

export const usePlayerStore = create<PlayerState>(() => ({ currentId: null, playing: false, progress: 0, duration: null, command: null, repeat: false, volume: 1 }));

/** Stop and forget the current clip, e.g. when it is no longer in the open workspace. */
export function resetPlayer(): void {
  usePlayerStore.setState({ currentId: null, playing: false, progress: 0, duration: null, command: null });
}

let nonce = 0;
const send = (kind: 'play' | 'pause' | 'seek', at?: number) => usePlayerStore.setState({ command: { kind, at, nonce: ++nonce } });

/** Select a clip the way the inspector's Select does: highlight it and frame it in the graph. */
export function selectClip(id: string): void {
  const state = useUiStore.getState();
  state.setSelected(id);
  state.sendCamera('frameNode', [id]);
}

/**
 * A library row click, matching the graph and the document list: while a comparison
 * slot or a path endpoint is being picked the row fills it; otherwise it opens the sound.
 */
export function activateClip(id: string): void {
  const state = useUiStore.getState();
  if (state.comparePick) { applyComparePick(id); return; }
  if (state.pathMode) { state.addPathEndpoint(id); return; }
  selectClip(id);
}

function startClip(id: string, at = 0): void {
  // Publish the new source and its requested position together. Otherwise a
  // listener can briefly apply the previous clip's command to this one.
  usePlayerStore.setState({
    currentId: id, playing: false, progress: at, duration: null,
    command: { kind: 'play', at, nonce: ++nonce },
  });
}

export function playClip(id: string): void {
  const { currentId, playing } = usePlayerStore.getState();
  if (currentId === id) {
    send(playing ? 'pause' : 'play');
    return;
  }
  startClip(id);
}

export function togglePlayback(firstMatchingId?: string): void {
  const { currentId } = usePlayerStore.getState();
  // A selected document is not playable: only a selected sample is a fallback.
  const clips = audioClips();
  const selectedId = useUiStore.getState().selectedId;
  const fallback = currentId ?? clips.find(c => c.id === selectedId)?.id ?? firstMatchingId ?? clips[0]?.id;
  if (fallback) playClip(fallback);
}

/** A new waveform starts at the chosen point. The current one keeps its pause state. */
export function seekTo(id: string, fraction: number): void {
  const at = Math.min(1, Math.max(0, fraction));
  if (usePlayerStore.getState().currentId !== id) return startClip(id, at);
  usePlayerStore.setState({ progress: at, command: { kind: 'seek', at, nonce: ++nonce } });
}

export function audioClips() {
  return useGraphStore.getState().nodes.filter(n => n.kind === 'document' && n.fileType === 'audio');
}

/** Step through visible samples. Map previews leave the selection and camera in place. */
export function skip(step: 1 | -1, clips = audioClips(), options?: { previewFrom: string }): void {
  if (!clips.length) return;
  const from = options?.previewFrom ?? usePlayerStore.getState().currentId ?? useUiStore.getState().selectedId;
  // With no selection, the footer already displays the first sample.
  // If the current clip is outside the results, start at the first or last match.
  const index = from === null ? 0 : clips.findIndex(c => c.id === from);
  const start = index < 0 && step < 0 ? 0 : index;
  const next = clips[(start + step + clips.length) % clips.length];
  if (!options) selectClip(next.id);
  if (next.id === usePlayerStore.getState().currentId) send('play', 0);
  else startClip(next.id);
}

let demoBusy = false;
/** Same entry points as the welcome card: the generated audio demo or the 100-document demo. */
export function loadDemo(kind: 'audio' | 'docs', onBusy?: (busy: boolean) => void): void {
  if (demoBusy) return;
  demoBusy = true;
  onBusy?.(true);
  rememberCenterOrigin();
  import('../../pipeline/coordinatorLazy')
    .then(mod => (kind === 'docs' ? mod.loadDemoCorpus() : mod.loadDemoAudio()))
    .catch(error => {
      console.warn(kind === 'docs' ? 'demo corpus load failed' : 'audio demo load failed', error);
      useUiStore.getState().pushToast(kind === 'docs' ? "Couldn't load the demo corpus." : "Couldn't load the audio demo.");
    })
    .finally(() => { demoBusy = false; onBusy?.(false); });
}

export const addFiles = openFilePicker;
export const addFolder = openFolderPicker;
export function openSearch(): void { const s = useUiStore.getState(); s.setSearchResults(null); s.setSearchOpen(true); }
export function openSettings(): void { useUiStore.getState().setSettingsOpen(true); }
export function fitGraph(): void { useUiStore.getState().sendCamera('fitAll'); }
