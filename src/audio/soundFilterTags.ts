import type { DocNode } from '../model/types';
import { confidentSoundSummary } from './confidentSoundSummary';
import { filenameSoundFallback } from './filenameSoundFallback';

export interface SoundTag { label: string; fromName: boolean }

const cache = new WeakMap<DocNode, { tags: SoundTag[]; labels: string[] }>();

function compute(node: DocNode): { tags: SoundTag[]; labels: string[] } {
  const hit = cache.get(node);
  if (hit) return hit;
  const scored = confidentSoundSummary(node.audio!);
  const heard = new Set(scored.map((s) => s.label));
  const labels = [...new Set([...scored, ...filenameSoundFallback(node.audio!, node, scored)].map((s) => s.label))];
  const result = { labels, tags: labels.map((label) => ({ label, fromName: !heard.has(label) })) };
  cache.set(node, result);
  return result;
}

/**
 * The labels a clip's Sounds row shows (confirmed, model estimates including
 * maybe/possible/unverified ones, and file-name fallbacks), for the Sounds
 * filter. The dimmed "likely" extras are display only and are left out.
 * Nodes are replaced on every patch, so caching on the node object is safe.
 */
export function nodeSoundTags(node: DocNode): string[] {
  return node.audio ? compute(node).labels : [];
}

/** The same labels as nodeSoundTags, each marked when it came only from the file or folder name, so the UI can
 * show name hints apart from what the audio models heard. */
export function nodeSoundTagsWithOrigin(node: DocNode): SoundTag[] {
  return node.audio ? compute(node).tags : [];
}
