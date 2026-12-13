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
import { ASTRA_MODEL, ASTRA_SAMPLE_RATE, ASTRA_SECONDS, astraClip, checkTagsWithAstra } from './astraTagCheck';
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

/** Check again just before sending. A decoder can finish after the clip, key or consent changed. */
function currentNode(node: AudioNode, apiKey: string, mode: AstraMode, signal?: AbortSignal, sent = false) {
  signal?.throwIfAborted();
  refreshOfflineRestriction();
  const settings = useSettingsStore.getState();
  const astra = useAstraTags.getState();
  if (AIRGAP || settings.offlineMode || astra.consent !== 'on' || astra.mode !== mode ||
      !apiKey.trim() || settings.openRouterKey !== apiKey) throw Error('Astra tagging is disabled or the key changed.');
  const { phase, nodes, nodeIndex } = useGraphStore.getState();
  const live = nodes[nodeIndex[node.id]];
  if ((!sent && phase !== 'ready') || !node.audio || !live?.audio || live.fileType !== 'audio' || live.audio.stage === 'preview' ||
      !isAstraEligible(live.audio.durationSeconds, mode, astra.localShort) ||
      live.audio.recognition?.audioFingerprint !== node.audio.recognition?.audioFingerprint) {
    throw Error('This file has changed or is not ready for Astra.');
  }
  return { node: live, audio: live.audio };
}

async function checkFile(node: AudioNode, apiKey: string, mode: AstraMode, signal: AbortSignal, recheck: boolean): Promise<AstraResult> {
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
  currentNode(node, apiKey, mode, signal);
  const decoder = await openMusicDecoder(original.blob, original.name, signal);
  let samples: Float32Array;
  try {
    if (primary && !isAstraEligible(decoder.durationSeconds, mode, useAstraTags.getState().localShort)) {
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
    const live = currentNode(node, apiKey, mode, signal);
    const state = useAstraTags.getState();
    // Recheck both duration bounds against the actual samples before reserving a slot.
    if (primary && !isAstraEligible(samples.length / ASTRA_PRIMARY_RATE, mode, state.localShort)) {
      throw Error('The decoded audio is outside the selected Astra range.');
    }
    if (astraSlot(state.results, mode, node.id, live.audio)) {
      if (!recheck) throw Error('Astra already checked this file in another tab.');
    } else {
      // Reserve the slot before the POST. A reload, timeout or interrupted
      // response cannot tell us whether the provider already charged for it.
      state.saveResult(node.id, { at: Date.now(), model: ASTRA_MODEL, audioFingerprint,
        checked: {}, extras: {}, invalid: true, attempted: true });
      if (!useAstraTags.getState().results[node.id]?.attempted) throw Error(ASTRA_STORAGE_WARNING);
      currentNode(node, apiKey, mode, signal);
    }
    // Direct recognition receives no file identity, hints, reviews or local predictions.
    // A failed request never falls through to another remote mode.
    const verdict = primary
      ? { [mode]: await primary.tagAudioWithAstra({ apiKey, samples, signal, catalog: mode === 'catalog' }), checked: {}, extras: {} }
      : await reviewTags(live.node, live.audio, samples, apiKey, signal);
    refreshAstraStorage();
    currentNode(node, apiKey, mode, signal, true);
    return { ...verdict, at: Date.now(), model: ASTRA_MODEL, audioFingerprint };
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

function reviewTags(node: AudioNode, audio: MusicAnalysis, samples: Float32Array, apiKey: string, signal: AbortSignal) {
  const tags = localShownTags(audio, node);
  const allowed = soundFixPermission(audio);
  const fixed = soundTagFixState(audio.soundTagFixes);
  const reserved = listenerSoundNames(audio, fixed);
  const candidates = ASTRA_CANDIDATES.filter(label => {
    const dimension = DJ_PICKER_LABELS.source.includes(label) ? 'source'
      : DJ_PICKER_LABELS.production.includes(label) ? 'effect' : 'character';
    return !tags.includes(label) && !reserved.has(label) && allowed({ dimension, label }) && !fixed.has(soundReviewKey(dimension, label));
  });
  return checkTagsWithAstra({ apiKey, wavBase64: astraClip(samples), tags, candidates, signal });
}

interface Flight {
  controller: AbortController; promise: Promise<AstraResult>; users: number;
  apiKey: string; fingerprint?: string; mode: AstraMode;
}
const inFlight = new Map<string, Flight>();

/** An automatic request and a manual check of the same file share one upload.
 * Closing one of the views must not cancel the other caller's request. */
export async function runAstraForNode(node: AudioNode, apiKey: string, signal?: AbortSignal,
  intent: 'manual' | 'automatic' = 'manual'): Promise<AstraResult> {
  const { mode } = useAstraTags.getState();
  const { audio } = currentNode(node, apiKey, mode, signal);
  const fingerprint = audio.recognition?.audioFingerprint;
  let flight = inFlight.get(node.id);
  if (!flight || flight.apiKey !== apiKey || flight.fingerprint !== fingerprint || flight.mode !== mode) {
    flight?.controller.abort();
    const controller = new AbortController();
    const recheck = intent === 'manual' && !!astraSlot(useAstraTags.getState().results, mode, node.id, audio);
    const promise = checkFile(node, apiKey, mode, controller.signal, recheck).finally(() => {
      if (inFlight.get(node.id)?.controller === controller) inFlight.delete(node.id);
    });
    flight = { controller, promise, apiKey, fingerprint, mode, users: 0 };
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
