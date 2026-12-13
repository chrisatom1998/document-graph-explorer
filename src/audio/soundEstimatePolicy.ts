import type { DjTag } from './djTags';
import unverifiedBlocked from './unverifiedBlocked.json';

/** Labels whose fallback tags were measured as almost always wrong (>= 15 firings, < 10% agreement): never shown. */
export const UNVERIFIED_BLOCKED: ReadonlySet<string> = new Set(unverifiedBlocked.blocked);
/** Labels hidden from every model until a detector passes held-out REAL clips (Chris, 2026-10-10). On 2,927 free-tag-set
 * test clips the shipped tagger scored distorted 4% precision and reverse effect 0 of 76 found; its high scores came from
 * code-made renders. A listener's own confirmation still shows. Remove a label once a run passes 50/50 on real clips. */
export const HIDDEN_UNTIL_TESTED: ReadonlySet<string> = new Set(['distorted', 'reverse effect']);

/** Screen the original prompt before aliases compete for the same choice.
 * A high raw texture similarity cannot displace a tested atmospheric pad. */
export function blockedEstimate(raw: string, label: string, model?: DjTag['model']): boolean {
  return HIDDEN_UNTIL_TESTED.has(label) || ((!model || model === 'Music CLAP') && UNVERIFIED_BLOCKED.has(raw));
}
