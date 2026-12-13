import type { Dimension } from './recognition';
import { DJ_PICKER_LABELS, type DjGroup } from './djTags';
import { ASTRA_YES } from '../ai/astraTagCheck';
import type { AstraResult } from '../store/astraTags';

export const ASTRA_SCORE = 'Astra (gpt-6.3-astra)';
const DIMENSION_OF: Record<DjGroup, Dimension> = { source: 'source', production: 'effect', character: 'character' };
const GROUP_OF_LABEL = new Map<string, DjGroup>();
for (const group of ['source', 'production', 'character'] as const) for (const label of DJ_PICKER_LABELS[group]) if (!GROUP_OF_LABEL.has(label)) GROUP_OF_LABEL.set(label, group);

interface Row { dimension: string; label: string; origin: string; scores?: { model: string; score: number }[] }
export type AstraRow<T extends Row> = T & { astra?: number };

/**
 * Optional review of local suggestions. Preserve the listener's confirmations
 * and any unanswered tags. Direct audio-only tagging is handled by primarySounds.
 */
export function applyAstraTags<T extends Row>(labels: T[], result: AstraResult | undefined): AstraRow<T>[] {
  if (!result || result.primary !== undefined) return labels;
  const kept: AstraRow<T>[] = labels.flatMap(row => {
    if (row.origin === 'confirmed by you') return [row];
    const p = result.checked[row.label];
    if (p === undefined) return [row];
    return p >= ASTRA_YES ? [{ ...row, astra: p, scores: [{ model: ASTRA_SCORE, score: p }, ...(row.scores ?? [])] }] : [];
  });
  const present = new Set(labels.map(l => l.label));
  const added = Object.entries(result.extras)
    .filter(([label, p]) => p >= ASTRA_YES && !present.has(label) && GROUP_OF_LABEL.has(label))
    .sort((a, b) => b[1] - a[1])
    .map(([label, p]) => ({ dimension: DIMENSION_OF[GROUP_OF_LABEL.get(label)!], label, origin: 'model estimate', astra: p,
      scores: [{ model: ASTRA_SCORE, score: p }] }) as unknown as AstraRow<T>);
  return [...kept, ...added];
}
