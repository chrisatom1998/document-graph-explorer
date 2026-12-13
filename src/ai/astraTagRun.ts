import type { DocNode } from '../model/types';
import type { MusicAnalysis } from '../audio/musicTypes';
import { AIRGAP } from '../airgap';
import { getOriginal } from '../persistence/originals';
import { documentContentId } from '../pipeline/documentId';
import { sha256Hex } from '../pipeline/hash';
import { displayedSounds } from '../audio/soundFilterTags';
import { HIDDEN_UNTIL_TESTED } from '../audio/confidentSoundSummary';
import { isRuleDescribedLabel } from '../audio/timbreDescriptions';
import { isAstraEligible } from '../audio/astraEligibility';
import { listenerSoundNames, soundFixPermission, soundTagFixState } from '../audio/soundTagFixes';
import { soundReviewKey } from '../audio/soundReviewIdentity';
import { DJ_HIDDEN_LABELS, DJ_PICKER_LABELS } from '../audio/djTags';
import { ASTRA_MODEL, ASTRA_SAMPLE_RATE, ASTRA_SECONDS, AstraDailyLimitError, AstraSignedOutError, AstraValidationError, astraClip, checkTagsWithAstra } from './astraTagCheck';
import { ASTRA_PRIMARY_RATE } from './astraPrimary';
import { ASTRA_STORAGE_WARNING, astraSlot, directFingerprint, refreshAstraStorage, useAstraTags, type AstraMode, type AstraResult } from '../store/astraTags';
import { useGraphStore } from '../store/graphStore';
import { refreshOfflineRestriction, useSettingsStore } from '../store/settingsStore';

/** Only automatic, visible tags may become assisted review suggestions. */
export const ASTRA_CANDIDATES: readonly string[] = [...new Set((Object.entries(DJ_PICKER_LABELS) as [string, readonly string[]][])
  .flatMap(([group, labels]) => labels.filter(label => !DJ_HIDDEN_LABELS.has(`${group}:${label}`) &&
    !HIDDEN_UNTIL_TESTED.has(label) && !isRuleDescribedLabel(label))))];

/** The tags the local models show for this file (before Astra): what Astra is asked to keep or drop. */
export function localShownTags(audio: MusicAnalysis, node: Pick<DocNode, 'path' | 'title'>): string[] {
  const { scored, hints } = displayedSounds(audio, node);
  return [...new Set([...scored, ...hints].map(s => s.label))];
}

type AudioNode = Pick<DocNode, 'id' | 'path' | 'title' | 'audio'>;

/** Check again just before sending. A decoder can finish after the clip, session or consent changed. */
function currentNode(node: AudioNode, mode: AstraMode, signal?: AbortSignal, sent = false) {
  signal?.throwIfAborted();
  refreshOfflineRestriction();
  const settings = useSettingsStore.getState();
  const astra = useAstraTags.getState();
  if (AIRGAP || settings.offlineMode || astra.consent !== 'on' || astra.mode !== mode ||
      !astra.session?.available || !astra.session.signedIn) throw Error('Astra tagging is disabled or the session changed.');
  if (!sent && astra.session.remaining === 0) throw new AstraDailyLimitError("Astra's daily limit is used up.");
  const { phase, nodes, nodeIndex } = useGraphStore.getState();
  const live = nodes[nodeIndex[node.id]];
  if ((!sent && phase !== 'ready') || !node.audio || !live?.audio || live.fileType !== 'audio' || live.audio.stage === 'preview' ||
      !isAstraEligible(live.audio.durationSeconds, mode, astra.localShort) ||
      live.audio.recognition?.audioFingerprint !== node.audio.recognition?.audioFingerprint) {
    throw Error('This file has changed or is not ready for Astra.');
  }
  return { node: live, audio: live.audio };
}

async function checkFile(node: AudioNode, mode: AstraMode, signal: AbortSignal, recheck: boolean): Promise<AstraResult> {
  const original = await getOriginal(node.id);
  signal.throwIfAborted();
  if (!original || original.hash !== node.id) throw Error('Add the original audio file again before Astra can hear it.');
  const audioFingerprint = node.audio?.recognition?.audioFingerprint;
  const bytes = await original.blob.arrayBuffer();
  if (audioFingerprint ? await sha256Hex(bytes) !== audioFingerprint
    : await documentContentId(node.path ?? original.name, bytes) !== node.id) {
    throw Error('The saved audio does not match this file. Add the original again.');
  }
  signal.throwIfAborted();
  const { openMusicDecoder } = await import('../audio/decodeMusic');
  const primary = mode !== 'review' ? await import('./astraPrimaryRequest') : undefined;
  currentNode(node, mode, signal);
  const decoder = await openMusicDecoder(original.blob, original.name, signal);
  const duration = decoder.durationSeconds;
  let samples: Float32Array;
  try {
    if (primary && !isAstraEligible(duration, mode, useAstraTags.getState().localShort)) {
      throw Error('The original duration is outside the selected Astra range.');
    }
    // A rounded container duration can hide a longer file. Read one frame
    // past the direct limit so a truncated excerpt cannot pass as a full clip.
    samples = primary
      ? await decoder.read(0, ASTRA_SECONDS + 1 / ASTRA_PRIMARY_RATE, ASTRA_PRIMARY_RATE)
      : await decoder.read(0, ASTRA_SECONDS, ASTRA_SAMPLE_RATE);
  } finally { decoder.close(); }
  const send = async (): Promise<AstraResult> => {
    refreshAstraStorage();
    const live = currentNode(node, mode, signal);
    const state = useAstraTags.getState();
    // Recheck both duration bounds against the actual samples before reserving a slot.
    if (primary && !isAstraEligible(samples.length / ASTRA_PRIMARY_RATE, mode, state.localShort)) {
      throw Error('The decoded audio is outside the selected Astra range.');
    }
    const review = primary ? undefined : reviewInput(live.node, live.audio);
    let slot: AstraResult | undefined;
    const beforeSend = () => {
      // The session queue can have waited behind another tab. Check the grant,
      // the exact file, and the current quota again just before dispatch.
      refreshAstraStorage();
      const ready = currentNode(node, mode, signal);
      const state = useAstraTags.getState();
      if (primary && (!isAstraEligible(duration, mode, state.localShort) ||
          !isAstraEligible(samples.length / ASTRA_PRIMARY_RATE, mode, state.localShort))) {
        throw Error('The decoded audio is outside the selected Astra range.');
      }
      if (review && JSON.stringify(reviewInput(ready.node, ready.audio)) !== JSON.stringify(review)) {
        throw Error('The tags changed while waiting for Astra. Try again.');
      }
      if (astraSlot(state.results, mode, node.id, ready.audio)) {
        if (!recheck) throw Error('Astra already checked this file in another tab.');
        return;
      }
      // Protect against a reload or timeout after a paid POST.
      slot = { at: Date.now(), model: ASTRA_MODEL, audioFingerprint,
        checked: {}, extras: {}, invalid: true, attempted: true };
      state.saveResult(node.id, slot);
      if (!useAstraTags.getState().results[node.id]?.attempted) throw Error(ASTRA_STORAGE_WARNING);
      currentNode(node, mode, signal);
    };
    try {
      // A direct answer never receives filenames, hints or local guesses.
      // One failure cannot fall through to another paid method.
      const answer = primary
        ? await primary.tagAudioWithAstra({ samples, signal, beforeSend, catalog: mode === 'catalog' })
        : await checkTagsWithAstra({ ...review!, wavBase64: astraClip(samples), beforeSend, signal });
      refreshAstraStorage();
      currentNode(node, mode, signal, true);
      const { session, setSession } = useAstraTags.getState();
      if (session?.signedIn && answer.remaining !== undefined) {
        setSession({ ...session, remaining: answer.remaining, limit: answer.limit ?? session.limit });
      }
      const verdict = 'tags' in answer
        ? { [mode]: answer.tags, checked: {}, extras: {} }
        : { checked: answer.checked, extras: answer.extras };
      return { ...verdict, at: Date.now(), model: answer.model, audioFingerprint };
    } catch (error) {
      const state = useAstraTags.getState();
      if (error instanceof AstraSignedOutError) state.setSession({ available: true, signedIn: false });
      if (error instanceof AstraDailyLimitError) {
        if (state.session?.signedIn) state.setSession({ ...state.session, remaining: 0 });
      }
      if (slot && (error instanceof AstraDailyLimitError || error instanceof AstraSignedOutError || error instanceof AstraValidationError)) {
        state.cancelReservation(node.id, slot);
      }
      throw error;
    }
  };
  // A per-file Web Lock covers concurrent tabs, including explicit rechecks.
  // Don't queue a second paid upload behind an unfinished one.
  if (typeof navigator === 'undefined' || !navigator.locks) return send();
  const identity = directFingerprint(mode, node.audio) ?? node.id;
  return navigator.locks.request('dge:astra:' + identity, { ifAvailable: true }, lock => {
    if (!lock) throw Error('Astra is checking this file in another tab.');
    return send();
  });
}

function reviewInput(node: AudioNode, audio: MusicAnalysis) {
  const tags = localShownTags(audio, node);
  const allowed = soundFixPermission(audio);
  const fixed = soundTagFixState(audio.soundTagFixes);
  const reserved = listenerSoundNames(audio, fixed);
  const candidates = ASTRA_CANDIDATES.filter(label => {
    const dimension = DJ_PICKER_LABELS.source.includes(label) ? 'source'
      : DJ_PICKER_LABELS.production.includes(label) ? 'effect' : 'character';
    return !tags.includes(label) && !reserved.has(label) && allowed({ dimension, label }) && !fixed.has(soundReviewKey(dimension, label));
  });
  return { tags, candidates };
}

interface Flight {
  controller: AbortController; promise: Promise<AstraResult>; users: number;
  fingerprint?: string; mode: AstraMode;
}
const inFlight = new Map<string, Flight>();

/** An automatic request and a manual check of the same file share one upload.
 * Closing one of the views must not cancel the other caller's request. */
export async function runAstraForNode(node: AudioNode, signal?: AbortSignal,
  intent: 'manual' | 'automatic' = 'manual'): Promise<AstraResult> {
  const { mode } = useAstraTags.getState();
  const { audio } = currentNode(node, mode, signal);
  const fingerprint = audio.recognition?.audioFingerprint;
  let flight = inFlight.get(node.id);
  if (!flight || flight.fingerprint !== fingerprint || flight.mode !== mode) {
    flight?.controller.abort();
    const controller = new AbortController();
    const recheck = intent === 'manual' && !!astraSlot(useAstraTags.getState().results, mode, node.id, audio);
    const promise = checkFile(node, mode, controller.signal, recheck).finally(() => {
      if (inFlight.get(node.id)?.controller === controller) inFlight.delete(node.id);
    });
    flight = { controller, promise, fingerprint, mode, users: 0 };
    inFlight.set(node.id, flight);
  }
  const shared = flight;
  shared.users++;
  const release = () => {
    if (--shared.users === 0 && inFlight.get(node.id) === shared) {
      inFlight.delete(node.id);
      shared.controller.abort();
    }
  };
  signal?.addEventListener('abort', release, { once: true });
  try {
    const result = await shared.promise;
    signal?.throwIfAborted();
    return result;
  } finally {
    signal?.removeEventListener('abort', release);
    if (!signal?.aborted) release();
  }
}
