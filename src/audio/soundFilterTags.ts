import type { DocNode } from '../model/types';
import type { MusicAnalysis } from './musicTypes';
import { confidentSoundSummary, isReliableSound, type DisplaySound } from './confidentSoundSummary';
import { DJ_PICKER_LABELS, MERGED_DJ_LABELS } from './djTags';
import { filenameSoundFallback } from './filenameSoundFallback';
import { areHiddenSoundTagsShown } from './hiddenSoundTagsSwitch';
import { applySoundTagFixes, listenerSoundNames, soundTagFixState } from './soundTagFixes';
import { soundReviewKey } from './soundReviewIdentity';
import { djReviewAllows, resolvedNonSourceLabels } from './soundReviewPolicy';
import { timbreDescriptions, type TimbreWord } from './timbreDescriptions';
import { primaryAstraFor } from './activeAstra';
import { inPrimaryScope, primarySounds } from './primarySounds';

export type SoundConfidence = 'confirmed' | 'likely' | 'possible' | 'maybe' | 'unverified' | 'filename' | 'folder';
export interface SoundTag { label: string; fromName: boolean; confidence: SoundConfidence }

export function soundConfidence(sound: DisplaySound): SoundConfidence {
  if (sound.origin === 'confirmed by you') return 'confirmed';
  if (isReliableSound(sound)) return 'likely';
  if (sound.uncalibrated) return 'unverified';
  return sound.maybe ? 'maybe' : 'possible';
}

/** One presentation for the inspector, filters and tag exports. Display fixes never change graph links or scores. */
export function displayedSounds(audio: MusicAnalysis, node?: Pick<DocNode, 'path' | 'title'>, mode?: string,
  primary?: string[], allLabels = false) {
  // A listener can decide on hi-hat as an instrument while the local
  // detector uses the production label. Respect the name in either place,
  // without merging the saved dimensions or treating a role as a sound.
  const fixed = audio.soundTagFixes?.length ? soundTagFixState(audio.soundTagFixes) : undefined;
  const decided = fixed || audio.soundReviews?.length || audio.confirmedInstruments?.length
    ? listenerSoundNames(audio, fixed) : undefined;
  const duplicate = (label: string) => decided?.has(label) && DJ_PICKER_LABELS.production.includes(label);
  const local = applySoundTagFixes(confidentSoundSummary(audio, mode), audio.soundTagFixes, audio);
  const visible = decided ? local.filter(s => s.origin === 'confirmed by you' || !duplicate(s.label)) : local;
  const scored = primarySounds(audio, visible, primary, allLabels);
  const hints = node ? filenameSoundFallback(audio, node, scored)
    .filter(h => !duplicate(h.label) && !fixed?.has(soundReviewKey(h.dimension, h.label)) &&
      (!primary || !inPrimaryScope(h.dimension, h.label, allLabels))) : [];
  return { scored, hints };
}

/** A measured character word should not bring a removed tag back in the inspector or library. */
export function displayedCharacterWords(audio: MusicAnalysis, exclude: Iterable<string> = []): TimbreWord[] {
  const words = timbreDescriptions(audio.timbre);
  if (!words.length) return [];
  const shown = new Set(exclude);
  const fixed = soundTagFixState(audio.soundTagFixes);
  const confirmed = audio.confirmedDjTags === undefined ? undefined :
    new Set(resolvedNonSourceLabels(audio).filter(t => t.group === 'character').map(t => t.label));
  return words.filter(word => !shown.has(word) && (!confirmed || confirmed.has(word))
    && !fixed.has(soundReviewKey('character', word)) && djReviewAllows(audio, 'character', word));
}

let mergedPicks: Map<string, string> | undefined;
/** Saved picks have no dimension. Use explicit catalog merges and equivalent spellings,
 * retaining the actual label on each clip and keeping family members independently selectable. */
export function soundFilterKey(label: string): string {
  if (label === 'cymbals' || label === 'cymbal hit') return 'cymbal';
  if (label === 'violin / fiddle' || label === 'fiddle') return 'violin';
  mergedPicks ??= new Map(Object.entries(MERGED_DJ_LABELS).map(([key, to]) => [key.slice(key.indexOf(':') + 1), to.label]));
  return mergedPicks.get(label) ?? label;
}

function filterKeys(labels: string[]): string[] {
  if (labels.every(label => soundFilterKey(label) === label)) return labels;
  return [...new Set(labels.map(soundFilterKey))];
}

interface SoundIndex {
  tags: SoundTag[]; labels: string[]; keys: string[];
  reliableTags: SoundTag[]; reliable: string[]; reliableKeys: string[];
  showHidden: boolean;
  primary?: ReturnType<typeof primaryAstraFor>;
}
const cache = new WeakMap<DocNode, SoundIndex>();

function compute(node: DocNode): SoundIndex {
  const hit = cache.get(node);
  const showHidden = areHiddenSoundTagsShown();
  const primary = primaryAstraFor(node.id, node.audio!);
  if (hit?.showHidden === showHidden && hit.primary === primary) return hit;
  const { scored, hints } = displayedSounds(node.audio!, node, undefined, primary?.primary, primary?.allLabels);
  const byLabel = new Map<string, SoundTag>();
  for (const s of scored) {
    const old = byLabel.get(s.label);
    if (!old || (old.confidence !== 'confirmed' && isReliableSound(s))) {
      byLabel.set(s.label, { label: s.label, fromName: false, confidence: soundConfidence(s) });
    }
  }
  for (const hint of hints) if (!byLabel.has(hint.label)) {
    byLabel.set(hint.label, { label: hint.label, fromName: true, confidence: hint.origin === 'From filename' ? 'filename' : 'folder' });
  }
  const tags = [...byLabel.values()];
  const reliableTags = tags.filter(t => t.confidence === 'confirmed' || t.confidence === 'likely');
  const labels = [...byLabel.keys()], reliable = reliableTags.map(t => t.label);
  const result = { tags, labels, keys: filterKeys(labels), reliable, reliableKeys: filterKeys(reliable), reliableTags, showHidden, primary };
  cache.set(node, result);
  return result;
}

/** The Sounds row, excluding display-only extras. Nodes are replaced on every patch. */
export function nodeSoundTags(node: DocNode, reliableOnly = false): string[] {
  if (!node.audio) return [];
  const index = compute(node);
  return reliableOnly ? index.reliable : index.labels;
}

export function nodeSoundTagsWithOrigin(node: DocNode, reliableOnly = false): SoundTag[] {
  if (!node.audio) return [];
  const index = compute(node);
  return reliableOnly ? index.reliableTags : index.tags;
}

/** One entry per equivalent sound, for clip counts and matching only. */
export function nodeSoundFilterKeys(node: DocNode, reliableOnly = false): string[] {
  if (!node.audio) return [];
  const index = compute(node);
  return reliableOnly ? index.reliableKeys : index.keys;
}

/** With no picks the strict filter still requires at least one reliable sound. */
export function matchesSounds(node: DocNode, selected: readonly string[] | null, reliableOnly = false): boolean {
  if (!selected?.length && !reliableOnly) return true;
  const keys = nodeSoundFilterKeys(node, reliableOnly);
  return selected?.length ? selected.some(s => keys.includes(soundFilterKey(s))) : keys.length > 0;
}
