/**
 * The coordinator can cancel a sound workspace warmup without importing the
 * analysis chunk. A token reserves the slot while the pack and chunk load.
 * The worker pool then takes over with its stop callback, or a real audio
 * import clears the slot and claims the workers.
 */
let stop: (() => void) | symbol | null = null;

export async function prepareSpeculativeAudioPreload(
  prepare: (current: () => boolean) => Promise<void>,
): Promise<void> {
  if (stop) return;
  const token = Symbol();
  stop = token;
  const current = () => stop === token;
  try {
    await prepare(current);
  } catch {
    // The normal import path can retry without interrupting the picker.
  } finally {
    if (current()) stop = null;
  }
}

export function setSpeculativePreloadStop(next: (() => void) | null): void {
  stop = next;
}

/** A document-only ingest is starting: free the CPU, memory and bandwidth the warmup holds. */
export function stopSpeculativeAudioPreload(): void {
  const current = stop;
  stop = null;
  if (typeof current === 'function') current();
}

const AUDIO_USED_KEY = 'dge-audio-analysis-used';

/** Audio has been analysed in this browser before, so the app-open warmup is likely to pay off. */
export function rememberAudioAnalysisUsed(): void {
  try { localStorage.setItem(AUDIO_USED_KEY, '1'); } catch { /* storage unavailable: no warmup next time */ }
}

export function audioAnalysisUsedBefore(): boolean {
  try { return localStorage.getItem(AUDIO_USED_KEY) === '1'; } catch { return false; }
}
