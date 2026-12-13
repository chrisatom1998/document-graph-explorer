import type { DocNode } from '../model/types';
import { validAstraPrimary } from '../ai/astraPrimary';
import type { MusicAnalysis } from './musicTypes';
import { confidentSoundSummary, isReliableSound, type DisplaySound } from './confidentSoundSummary';
import { blockedEstimate, HIDDEN_UNTIL_TESTED } from './soundEstimatePolicy';
import { AMBIENCE_KIDS, AMBIENCE_UMBRELLA, DJ_PICKER_LABELS, DRUM_KIT_LABELS, DRUMS_UMBRELLA, MERGED_DJ_LABELS } from './djTags';
import { filenameSoundFallback } from './filenameSoundFallback';
import { areHiddenSoundTagsShown } from './hiddenSoundTagsSwitch';
import { applySoundTagFixes, listenerSoundNames, soundTagFixState } from './soundTagFixes';
import { soundReviewKey } from './soundReviewIdentity';
import { djReviewAllows, resolvedNonSourceLabels } from './soundReviewPolicy';
import { timbreDescriptions, type TimbreWord } from './timbreDescriptions';
import { primaryAstraFor } from './activeAstra';
import { inPrimaryScope, primarySounds } from './primarySounds';
import { requiresKeyboardAgreement, TAGGER_POLICY, taggerClearlyAbsent, taggerDecisions } from './tagger';
import { SHORT_CLIP_MAX_SECONDS } from './shortClipModel';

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
  // An older snapshot can explicitly list the same production sound twice.
  const confirmed = new Set<string>();
  const visible = decided ? local.filter(s => {
    if (!duplicate(s.label)) return true;
    if (s.origin !== 'confirmed by you' || confirmed.has(s.label)) return false;
    confirmed.add(s.label);
    return true;
  }) : local;
  const scored = primarySounds(audio, visible, primary, allLabels);
  const direct = node && primary && validAstraPrimary(primary);
  const hints = node ? filenameSoundFallback(audio, node, scored)
    .filter(h => !duplicate(h.label) && !fixed?.has(soundReviewKey(h.dimension, h.label)) &&
      (!direct || !inPrimaryScope(h.dimension, h.label, allLabels, audio.durationSeconds))) : [];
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

const durationGated = TAGGER_POLICY.tags.filter(tag => tag.minSeconds !== undefined);

/**
 * A negative detector decision also rules out an AI draft. A disabled prompt
 * only suppresses that raw estimate. Both consult the main list for the
 * active detector, an umbrella tag, or the listener's own correction.
 */
export function localDecisionLabels(a: MusicAnalysis) {
  const affected = new Set<string>(), profileOnly = new Set<string>();
  // Read each parent from the displayed decisions. A raw child alone cannot
  // establish a parent, and a direct drums decision can veto the kit fallback.
  const includeParent = (label: string) => {
    const child = `production:${label}`;
    if (AMBIENCE_KIDS.has(child)) profileOnly.add(AMBIENCE_UMBRELLA.label);
    if (DRUM_KIT_LABELS.has(child)) profileOnly.add(DRUMS_UMBRELLA.label);
  };
  for (const { tag, shown } of taggerDecisions(a.tagger, a.durationSeconds) ?? []) {
    // A disabled output cannot decide a label, even if its score was high.
    const decisions = HIDDEN_UNTIL_TESTED.has(soundFilterKey(tag.label)) ? profileOnly : affected;
    for (const label of tag.decides) decisions.add(soundFilterKey(label));
    for (const alias of tag.alsoDecides ?? []) decisions.add(soundFilterKey(alias.label));
    if (shown && tag.dimension === 'effect') includeParent(tag.label);
  }
  // A short keyboard veto still rules out a name hint when the trained head
  // is absent and the tagger is below its independent minimum duration.
  if (a.tagger) for (const tag of durationGated) {
    if (requiresKeyboardAgreement(tag, a.durationSeconds) &&
        taggerClearlyAbsent(a.tagger, a.durationSeconds, 'source', tag.label)) affected.add(soundFilterKey(tag.label));
  }
  // Some short-clip heads also require agreement when the tagger does not
  // independently decide their label. Read the displayed result in that case.
  for (const head of a.soundProfile?.djTags ?? []) {
    const label = soundFilterKey(head.label);
    // Prompt restrictions apply to the original name (texture), while the
    // listener sees the merged choice (atmospheric pad). Tested heads survive.
    if (blockedEstimate(head.label, label, head.model)) profileOnly.add(label);
    if (head.group === 'production') includeParent(label);
    if (head.group !== 'source' || (head.model !== 'Trained head' && head.model !== 'Trained head (maybe)')) continue;
    if (a.durationSeconds <= SHORT_CLIP_MAX_SECONDS ||
      TAGGER_POLICY.tags.some(t => t.label === head.label && requiresKeyboardAgreement(t, a.durationSeconds))) {
      affected.add(label);
    }
  }
  for (const word of a.soundProfile?.character ?? []) {
    const label = soundFilterKey(word);
    if (blockedEstimate(word, label)) profileOnly.add(label);
  }
  // A source review can also suppress a same-name production estimate, even
  // on an older upload with no active tagger decision (for example hi-hat).
  for (const review of a.soundReviews ?? []) {
    if (review.dimension === 'source' && DJ_PICKER_LABELS.production.includes(review.labelId)) {
      affected.add(soundFilterKey(review.labelId));
    }
  }
  return { affected, profileOnly };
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
