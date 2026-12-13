import type { Dimension } from './recognition';
import type { MusicAnalysis } from './musicTypes';
import { HIDDEN_UNTIL_TESTED } from './confidentSoundSummary';
import { DJ_HIDDEN_LABELS, DJ_PICKER_LABELS, type DjGroup } from './djTags';
import { soundReviewKey } from './soundReviewIdentity';
import { listenerSoundNames, soundFixPermission, soundTagFixState } from './soundTagFixes';
import { ASTRA_YES } from '../ai/astraTagCheck';
import { isRuleDescribedLabel } from './timbreDescriptions';
import type { AstraResult } from '../store/astraTags';

export const ASTRA_SCORE = 'Astra (gpt-6.3-astra)';
const DIMENSION_OF: Record<DjGroup, Dimension> = { source: 'source', production: 'effect', character: 'character' };
const GROUP_OF_LABEL = new Map<string, DjGroup>();
for (const group of ['source', 'production', 'character'] as const) for (const label of DJ_PICKER_LABELS[group]) if (!GROUP_OF_LABEL.has(label)) GROUP_OF_LABEL.set(label, group);

interface Row { dimension: Dimension; label: string; origin: string; scores?: { model: string; score: number }[] }
export type AstraRow<T extends Row> = T & { astra?: number };

/** A catalog answer is a list of suggestions for manual review. Do not turn a
 * missing suggestion into a rejection or add an unverified tag to filters. */
export function catalogSuggestions(audio: MusicAnalysis, answer: string[] | undefined,
  seen: ReadonlySet<string>, showHidden: boolean) {
  if (!answer?.length) return [];
  const allowed = soundFixPermission(audio);
  const fixed = soundTagFixState(audio.soundTagFixes);
  const present = new Set(seen);
  for (const label of listenerSoundNames(audio, fixed)) present.add(label);
  return answer.flatMap(label => {
    const group = GROUP_OF_LABEL.get(label);
    if (!group || isRuleDescribedLabel(label) || HIDDEN_UNTIL_TESTED.has(label) ||
      (!showHidden && DJ_HIDDEN_LABELS.has(`${group}:${label}`))) return [];
    const dimension = DIMENSION_OF[group];
    const key = soundReviewKey(dimension, label);
    if (present.has(key) || present.has(label) || fixed.has(key) || !allowed({ dimension, label })) return [];
    present.add(key);
    return [{ dimension, label }];
  });
}

/**
 * Optional review of local suggestions. Preserve the listener's confirmations
 * and any unanswered tags. Direct audio-only tagging is handled by primarySounds.
 */
export function applyAstraTags<T extends Row>(labels: T[], result: AstraResult | undefined,
  options?: { audio: MusicAnalysis; showHidden: boolean }): AstraRow<T>[] {
  if (!result || result.primary !== undefined || result.catalog !== undefined) return labels;
  const kept: AstraRow<T>[] = labels.flatMap(row => {
    if (row.origin === 'confirmed by you') return [row];
    const p = result.checked[row.label];
    if (p === undefined) return [row];
    return p >= ASTRA_YES ? [{ ...row, astra: p, scores: [{ model: ASTRA_SCORE, score: p }, ...(row.scores ?? [])] }] : [];
  });
  // Even a dropped tag reserves its identity. An extra cannot restore it
  // through an alias, and edits made after Astra listened still apply.
  const present = new Set(labels.flatMap(l => [l.label, soundReviewKey(l.dimension, l.label)]));
  const canAdd = options && soundFixPermission(options.audio);
  const fixed = soundTagFixState(options?.audio.soundTagFixes);
  if (options) for (const label of listenerSoundNames(options.audio, fixed)) present.add(label);
  const added = Object.entries(result.extras)
    .filter(([label, p]) => p >= ASTRA_YES && !present.has(label) && GROUP_OF_LABEL.has(label))
    .sort((a, b) => b[1] - a[1])
    .flatMap(([label, p]) => {
      const group = GROUP_OF_LABEL.get(label)!;
      const dimension = DIMENSION_OF[group];
      const key = soundReviewKey(dimension, label);
      if (present.has(key) || fixed.has(key) || (canAdd && !canAdd({ dimension, label })) || HIDDEN_UNTIL_TESTED.has(label) || isRuleDescribedLabel(label)
        || (options?.showHidden === false && DJ_HIDDEN_LABELS.has(`${group}:${label}`))) return [];
      present.add(key);
      return [{ dimension, label, origin: 'model estimate', astra: p,
        scores: [{ model: ASTRA_SCORE, score: p }] } as unknown as AstraRow<T>];
    });
  return [...kept, ...added];
}
