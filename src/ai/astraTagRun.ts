import type { DocNode } from '../model/types';
import type { MusicAnalysis } from '../audio/musicTypes';
import { AIRGAP } from '../airgap';
import { getOriginal } from '../persistence/originals';
import { documentContentId } from '../pipeline/documentId';
import { sha256Hex } from '../pipeline/hash';
import { displayedSounds } from '../audio/soundFilterTags';
import { soundFixPermission, soundTagFixState } from '../audio/soundTagFixes';
import { soundReviewKey } from '../audio/soundReviewIdentity';
import { DJ_HIDDEN_LABELS, DJ_PICKER_LABELS } from '../audio/djTags';
import { ASTRA_MODEL, ASTRA_SAMPLE_RATE, ASTRA_SECONDS, astraClip, checkTagsWithAstra } from './astraTagCheck';
import { useAstraTags, type AstraResult } from '../store/astraTags';
import { useGraphStore } from '../store/graphStore';
import { useSettingsStore } from '../store/settingsStore';

/** Every tag a person can pick, minus hidden ones: the only words Astra may add. */
export const ASTRA_CANDIDATES: readonly string[] = [...new Set((Object.entries(DJ_PICKER_LABELS) as [string, readonly string[]][])
  .flatMap(([group, labels]) => labels.filter(label => !DJ_HIDDEN_LABELS.has(`${group}:${label}`))))];

/** The tags the local models show for this file (before Astra): what Astra is asked to keep or drop. */
export function localShownTags(audio: MusicAnalysis, node: Pick<DocNode, 'path' | 'title'>): string[] {
  const { scored, hints } = displayedSounds(audio, node);
  return [...new Set([...scored, ...hints].map(s => s.label))];
}

type AudioNode = Pick<DocNode, 'id' | 'path' | 'title' | 'audio'>;

/** Check again just before sending. A decoder can finish after the clip, key or consent changed. */
function currentNode(node: AudioNode, apiKey: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const settings = useSettingsStore.getState();
  if (AIRGAP || settings.offlineMode || useAstraTags.getState().consent !== 'on' ||
      !apiKey.trim() || settings.openRouterKey !== apiKey) throw Error('Astra tagging is disabled or the key changed.');
  const { phase, nodes, nodeIndex } = useGraphStore.getState();
  const live = nodes[nodeIndex[node.id]];
  if (phase !== 'ready' || !node.audio || !live?.audio || live.fileType !== 'audio' || live.audio.stage === 'preview' ||
      live.audio.recognition?.audioFingerprint !== node.audio.recognition?.audioFingerprint) {
    throw Error('This file has changed or is not ready for Astra.');
  }
  return { node: live, audio: live.audio };
}

async function checkFile(node: AudioNode, apiKey: string, signal: AbortSignal): Promise<AstraResult> {
  const original = await getOriginal(node.id);
  if (!original || original.hash !== node.id) throw Error('Add the original audio file again before Astra can hear it.');
  const audioFingerprint = node.audio?.recognition?.audioFingerprint;
  const bytes = await original.blob.arrayBuffer();
  if (audioFingerprint ? await sha256Hex(bytes) !== audioFingerprint
    : await documentContentId(node.path ?? original.name, bytes) !== node.id) {
    throw Error('The saved audio does not match this file. Add the original again.');
  }
  signal.throwIfAborted();
  const { openMusicDecoder } = await import('../audio/decodeMusic');
  const decoder = await openMusicDecoder(original.blob, original.name, signal);
  let wav: string;
  try { wav = astraClip(await decoder.read(0, ASTRA_SECONDS, ASTRA_SAMPLE_RATE)); } finally { decoder.close(); }
  const live = currentNode(node, apiKey, signal);
  const tags = localShownTags(live.audio, live.node);
  const allowed = soundFixPermission(live.audio);
  const fixed = soundTagFixState(live.audio.soundTagFixes);
  const candidates = ASTRA_CANDIDATES.filter(label => {
    const dimension = DJ_PICKER_LABELS.source.includes(label) ? 'source'
      : DJ_PICKER_LABELS.production.includes(label) ? 'effect' : 'character';
    return !tags.includes(label) && allowed({ dimension, label }) && !fixed.has(soundReviewKey(dimension, label));
  });
  const verdict = await checkTagsWithAstra({ apiKey, wavBase64: wav, tags, candidates, signal });
  currentNode(node, apiKey, signal);
  return { ...verdict, at: Date.now(), model: ASTRA_MODEL, audioFingerprint };
}

interface Flight {
  controller: AbortController; promise: Promise<AstraResult>; users: number;
  apiKey: string; fingerprint?: string;
}
const inFlight = new Map<string, Flight>();

/** An automatic request and a manual check of the same file share one upload.
 * Closing one of the views must not cancel the other caller's request. */
export async function runAstraForNode(node: AudioNode, apiKey: string, signal?: AbortSignal): Promise<AstraResult> {
  const { audio } = currentNode(node, apiKey, signal);
  const fingerprint = audio.recognition?.audioFingerprint;
  let flight = inFlight.get(node.id);
  if (!flight || flight.apiKey !== apiKey || flight.fingerprint !== fingerprint) {
    flight?.controller.abort();
    const controller = new AbortController();
    const promise = checkFile(node, apiKey, controller.signal).finally(() => {
      if (inFlight.get(node.id)?.controller === controller) inFlight.delete(node.id);
    });
    flight = { controller, promise, apiKey, fingerprint, users: 0 };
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
