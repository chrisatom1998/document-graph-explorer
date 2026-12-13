import { ASTRA_PRIMARY_LABELS, validAstraPrimary } from '../ai/astraPrimary';
import policy from './astraPolicy.json';
import { isReliableSound, type DisplaySound } from './confidentSoundSummary';
import { DJ_HIDDEN_LABELS, DJ_PICKER_LABELS } from './djTags';
import { areHiddenSoundTagsShown } from './hiddenSoundTagsSwitch';
import type { MusicAnalysis } from './musicTypes';
import type { Dimension } from './recognition';
import { soundReviewKey } from './soundReviewIdentity';
import { listenerSoundNames, soundFixPermission, soundTagFixState } from './soundTagFixes';

export type ScoredSound = DisplaySound & { astraPrimary?: true };

// The listening prompt always covers the same 44 labels. The evidence in
// scripts/upload-tags/verify_routing.py decides which ones replace local tags.
export const DEFAULT_ASTRA_LABELS: readonly string[] =
  policy.method === 'bySound' ? policy.labels : ASTRA_PRIMARY_LABELS;

// Use the same identity for a saved correction, an older spelling and the
// measured catalog label. In particular, cymbals can be a source or an effect.
const catalog = new Map(ASTRA_PRIMARY_LABELS.map(label => {
  const dimension = DJ_PICKER_LABELS.source.includes(label) ? 'source' : 'effect';
  return [label, { dimension, label, key: soundReviewKey(dimension, label) }] as const;
}));
const allKeys = new Set([...catalog.values()].map(s => s.key));
const defaultKeys = new Set(DEFAULT_ASTRA_LABELS.map(label => catalog.get(label)!.key));

export function inPrimaryScope(dimension: Dimension, label: string, allLabels = false): boolean {
  return (allLabels ? allKeys : defaultKeys).has(soundReviewKey(dimension, label));
}

/**
 * Replace only the selected estimates from the blind test. A valid empty array
 * means nothing was heard. A missing or invalid answer leaves local tags intact.
 * Direct answers are unscored. Require independent local support for the
 * reliable-only view, without turning Astra's presence into a probability.
 */
export function primarySounds(audio: MusicAnalysis, local: DisplaySound[], labels?: string[], allLabels = false): ScoredSound[] {
  if (!validAstraPrimary(labels)) return local;
  const keys = allLabels ? allKeys : defaultKeys;
  const allowed = soundFixPermission(audio);
  const fixed = soundTagFixState(audio.soundTagFixes);
  const protectedKeys = new Set(fixed.keys());
  const protectedNames = listenerSoundNames(audio, fixed);
  const reliable = new Map<string, DisplaySound>();
  const result: ScoredSound[] = [];
  for (const sound of local) {
    const key = soundReviewKey(sound.dimension, sound.label);
    if (!keys.has(key) || sound.origin === 'confirmed by you' || !allowed(sound)) {
      result.push(sound);
      protectedKeys.add(key);
      if (sound.origin === 'confirmed by you') protectedNames.add(sound.label);
    } else if (isReliableSound(sound)) {
      reliable.set(key, sound);
    }
  }
  for (const label of labels) {
    const item = catalog.get(label)!;
    if (!keys.has(item.key) || protectedKeys.has(item.key) || protectedNames.has(label) || !allowed(item)) continue;
    const group = item.dimension === 'source' ? 'source' : 'production';
    if (!areHiddenSoundTagsShown() && DJ_HIDDEN_LABELS.has(`${group}:${label}`)) continue;
    const evidence = reliable.get(item.key);
    result.push({
      dimension: item.dimension, label, origin: 'model estimate', astraPrimary: true,
      tier: evidence ? 'likely' : 'possible',
      ...(evidence?.scores && { scores: evidence.scores }),
    });
    protectedKeys.add(item.key);
  }
  return result;
}
