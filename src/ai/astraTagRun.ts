import type { DocNode } from '../model/types';
import type { MusicAnalysis } from '../audio/musicTypes';
import { getOriginal } from '../persistence/originals';
import { confidentSoundSummary } from '../audio/confidentSoundSummary';
import { applySoundTagFixes } from '../audio/soundTagFixes';
import { filenameSoundFallback } from '../audio/filenameSoundFallback';
import { DJ_HIDDEN_LABELS, DJ_PICKER_LABELS } from '../audio/djTags';
import { ASTRA_SAMPLE_RATE, ASTRA_SECONDS, astraClip, checkTagsWithAstra } from './astraTagCheck';
import type { AstraResult } from '../store/astraTags';

/** Every tag a person can pick, minus hidden ones: the only words Astra may add. */
export const ASTRA_CANDIDATES: readonly string[] = [...new Set((Object.entries(DJ_PICKER_LABELS) as [string, readonly string[]][])
  .flatMap(([group, labels]) => labels.filter(label => !DJ_HIDDEN_LABELS.has(`${group}:${label}`))))];

/** The tags the local models show for this file (before Astra): what Astra is asked to keep or drop. */
export function localShownTags(audio: MusicAnalysis, node: Pick<DocNode, 'path' | 'title'>): string[] {
  const scored = applySoundTagFixes(confidentSoundSummary(audio), audio.soundTagFixes);
  return [...new Set([...scored, ...filenameSoundFallback(audio, node, scored)].map(s => s.label))];
}

export interface AstraClip { tags: string[]; candidates: string[]; wav: string }

/** Read the first 30 s of one file and work out which tags to ask about. Nothing leaves the device here. */
export async function prepareAstraClip(node: Pick<DocNode, 'id' | 'path' | 'title'> & { audio?: MusicAnalysis }, signal?: AbortSignal): Promise<AstraClip> {
  if (!node.audio) throw Error('This file has not been analysed yet.');
  const tags = localShownTags(node.audio, node);
  const original = await getOriginal(node.id);
  if (!original) throw Error('Add the original audio file again before Astra can hear it.');
  const { openMusicDecoder } = await import('../audio/decodeMusic');
  const decoder = await openMusicDecoder(original.blob, original.name, signal);
  let wav: string;
  try { wav = astraClip(await decoder.read(0, ASTRA_SECONDS, ASTRA_SAMPLE_RATE)); } finally { decoder.close(); }
  signal?.throwIfAborted();
  return { tags, candidates: ASTRA_CANDIDATES.filter(label => !tags.includes(label)), wav };
}

/** Send a prepared clip to Astra (through this site's server) and return its tags, plus how many files are left today. */
export async function sendAstraClip(clip: AstraClip, signal?: AbortSignal, group?: { size: number; id: string }): Promise<{ result: AstraResult; remaining?: number; limit?: number }> {
  const { checked, extras, model, remaining, limit } = await checkTagsWithAstra({ wavBase64: clip.wav, tags: clip.tags, candidates: clip.candidates, signal, group });
  return { result: { checked, extras, at: Date.now(), model }, remaining, limit };
}

/** Send the first 30 s of one file to Astra and return its tags, plus how many files are left today. */
export async function runAstraForNode(node: Pick<DocNode, 'id' | 'path' | 'title'> & { audio?: MusicAnalysis }, signal?: AbortSignal): Promise<{ result: AstraResult; remaining?: number; limit?: number }> {
  return sendAstraClip(await prepareAstraClip(node, signal), signal);
}
