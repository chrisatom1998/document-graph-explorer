import type { DescriptionScore } from './profileDescriptions';
import { appendNativeWindow, sanitizeNativeWindowEvidence, sustainedHeadMissing, type NativeWindowEvidence } from './nativeWindowEvidence';

import catalog from './djCatalog.json';

export type DjGroup = 'source' | 'production' | 'character';
export const DJ_CATALOG = catalog.categories;
export const DJ_LABELS: Record<DjGroup, readonly string[]> = {
  source: DJ_CATALOG.filter(c => c.group === 'source').map(c => c.label),
  production: DJ_CATALOG.filter(c => c.group === 'production').map(c => c.label),
  character: DJ_CATALOG.filter(c => c.group === 'character').map(c => c.label),
};
export type ConfirmedDjTags = Record<DjGroup, string[]>;
/** Look-alike tags shown and confirmed under one name (Chris, 2026-10-10): the models could not tell each pair apart
 * (breath and vocal breath are taught by the same labels; static noise already covers white noise; turntable and vinyl
 * scratch both come from FSD50K's one Scratching class; vocal harmony has no tagger output and too little audio to tell
 * apart from choir; acid bass and acid synth are the same 303 squelch). The old labels stay
 * in the catalog because trained heads, prompts and saved analyses use them; only what people see and confirm merges. */
export const MERGED_DJ_LABELS: Readonly<Record<string, { group: DjGroup; label: string }>> = {
  'production:vocal breath': { group: 'source', label: 'breath' },
  'source:noise': { group: 'production', label: 'static noise' },
  'production:synth stab': { group: 'production', label: 'synth hit' },
  'production:downlifter': { group: 'character', label: 'falling' },
  // A foley hit is a one-shot foley sound; the tested foley tagger decides both (Chris, 2026-10-11).
  'production:foley hit': { group: 'source', label: 'foley' },
  'source:turntable': { group: 'production', label: 'vinyl scratch' },
  'production:vocal harmony': { group: 'production', label: 'choir' },
  'production:acid bass': { group: 'production', label: 'acid synth' },
  // Seven more look-alikes Chris picked on 2026-10-11 ("Obvious 7", reports/dj-tag-review-2026-10-10/held-merges-for-chris.md).
  'production:closed hi-hat': { group: 'production', label: 'hi-hat' },
  'production:noise sweep': { group: 'production', label: 'filter sweep' },
  'production:stutter effect': { group: 'production', label: 'glitch effect' },
  'production:synth drone': { group: 'production', label: 'atmospheric pad' },
  'production:synth sequence': { group: 'production', label: 'synth arpeggio' },
  'production:reverse impact': { group: 'production', label: 'reverse effect' },
  'character:saturated': { group: 'character', label: 'distorted' },
  // Tag keep list Chris picked on 2026-10-11 ("Skip 2 passers", reports/tag-keep-list-2026-10-11): sample libraries
  // (Splice, Loopmasters, NKS) file each of these under the broader tag, and most score near 0 or were never tested alone.
  'source:viola': { group: 'source', label: 'strings' },
  'source:trombone': { group: 'source', label: 'horn' },
  'source:tuba': { group: 'source', label: 'horn' },
  'source:hand percussion': { group: 'source', label: 'percussion' },
  'source:djembe': { group: 'source', label: 'percussion' },
  'source:cajon': { group: 'source', label: 'percussion' },
  'source:triangle': { group: 'source', label: 'percussion' },
  'source:xylophone': { group: 'source', label: 'mallet instrument' },
  'source:tuned percussion': { group: 'source', label: 'mallet instrument' },
  'production:vocal vowel': { group: 'production', label: 'vocal hum' },
  'production:vocal gasp': { group: 'source', label: 'breath' },
  'production:reversed vocal': { group: 'production', label: 'reverse effect' },
  'production:vocal pad': { group: 'production', label: 'choir' },
  'production:bell synth': { group: 'source', label: 'bell' },
  'production:organ synth': { group: 'source', label: 'organ' },
  'production:bass pluck': { group: 'production', label: 'synth bass' },
  'production:rubbery bass': { group: 'production', label: 'synth bass' },
  'production:bass hit': { group: 'production', label: 'synth bass' },
  'production:woodblock': { group: 'production', label: 'clave' },
  'production:hi-hat loop': { group: 'production', label: 'top loop' },
  'production:shaker loop': { group: 'production', label: 'percussion loop' },
  'production:texture': { group: 'production', label: 'atmospheric pad' },
  'character:echoing': { group: 'character', label: 'reverberant' },
  'character:rising': { group: 'production', label: 'riser' },
  // Chris, 2026-11-02 ("Guitar + test 3 more", reports/tag-merge-2026-11-02): every acoustic and electric guitar test clip
  // is already labelled guitar, and the tested guitar tagger decides the merged names inside its excerpt, so the guitar
  // score does not change. The two heads failed alone, mostly on bass guitar notes.
  'source:acoustic guitar': { group: 'source', label: 'guitar' },
  'source:electric guitar': { group: 'source', label: 'guitar' },
  // Same pick, measured before shipping ($0, reports/tag-merge-2026-11-02). Tested taggers decide hi-hat and percussion
  // inside their excerpt, so those rows only gain the Listen clips of the old names (hi-hat 4 of 6 found, percussion 4 of
  // 5, no false alarms). Atmospheric pad with ambient drone folded in: free-tag-set P 0.96 R 0.41 (was P 0.92 R 0.57).
  // Synth drone and texture point straight at atmospheric pad because merges are looked up one step only.
  'production:open hi-hat': { group: 'production', label: 'hi-hat' },
  'production:percussion hit': { group: 'source', label: 'percussion' },
  'production:ambient drone': { group: 'production', label: 'atmospheric pad' },
};
/** Drum-kit tags that also show the umbrella "drums" tag (Chris, 2026-10-31: "merge them all into one tag drums"; he
 * chose the umbrella so kick, snare and the rest keep showing and keep their own tested scores). Hand percussion
 * (shaker, tambourine, conga, bongo, cowbell, clave, finger snap), percussion hits/loops, top loops and reverse cymbal
 * stay separate: they are not drum-kit sounds. closed hi-hat already merges into hi-hat. */
export const DRUM_KIT_LABELS: ReadonlySet<string> = new Set(['kick', 'snare', 'clap', 'hi-hat', 'closed hi-hat', 'open hi-hat',
  'ride cymbal', 'crash cymbal', 'cymbal', 'rimshot', 'tom', 'drum fill', 'snare roll', 'breakbeat', 'drum loop'].map(l => `production:${l}`));
export const DRUMS_UMBRELLA = { group: 'source', label: 'drums' } as const;
/** Background-ambience tags that also show the umbrella "ambience" tag (Chris, 2026-11-01: Splice, Beatport Sounds and
 * Cymatics all file these under one "ambience" word). The child tags stay and keep their own tested scores. On the full
 * FSD50K eval set (10,231 clips, rule fixed before scoring) the umbrella measured P 0.675 / R 0.688, and it false-alarms
 * on 0.17% of NSynth test notes (reports/dj-tags-plan-2026-11-01). */
export const AMBIENCE_KIDS: ReadonlySet<string> = new Set(['rain ambience', 'water ambience', 'bird ambience', 'crowd ambience',
  'machine ambience', 'wind ambience'].map(l => `production:${l}`));
export const AMBIENCE_UMBRELLA = { group: 'production', label: 'ambience' } as const;
export const mergedDjLabel = (group: DjGroup, label: string): { group: DjGroup; label: string } => MERGED_DJ_LABELS[`${group}:${label}`] ?? { group, label };
/** Labels people can pick: the catalog minus the merged names. */
const pickable = (group: DjGroup) => DJ_LABELS[group].filter(label => !MERGED_DJ_LABELS[`${group}:${label}`]);
export const DJ_PICKER_LABELS: Record<DjGroup, readonly string[]> = { source: pickable('source'), production: pickable('production'), character: pickable('character') };
/** Tags DJs and mixers rarely browse by (orchestral and folk detail, feel words and vague catch-alls; Chris,
 * 2026-10-10, reports/dj-tag-review-2026-10-10). They still run, show on clips and can be found by searching the
 * picker; they just aren't listed until searched for. On 2026-10-11 Chris brought back eleven of them, then the tag keep
 * list (reports/tag-keep-list-2026-10-11) hid syncopated, chorused and flanged again and merged rising and foley hit
 * away, leaving sound effect, percussion hit, staccato, plucked, pulsing and wobbling listed. On 2026-11-01 Chris hid four
 * failing tags we have no realistic training data for (wobbling among them), and on 2026-11-02 he hid cowbell and unhid
 * bassoon (its RWC refit passes 60/60 on both held-out judges, docs/evaluations/rwc-woodwind-heads-2026-10-30). */
export const DJ_HIDDEN_LABELS: ReadonlySet<string> = new Set([
  ...['oboe', 'clarinet', 'cello', 'double bass', 'banjo', 'mandolin', 'sitar', 'jaw harp',
    'singing bowl', 'waterphone', 'kalimba', 'environmental sound',
    // Tag keep list (Chris, 2026-10-11): rare in DJ sample libraries and untested or unlearnable here.
    'ukulele', 'steel guitar', 'steel drum', 'tabla'].map(l => `source:${l}`),
  ...['brass synth', 'string synth', 'fm synth', 'wind ambience',
    // No realistic training data (Chris, 2026-11-01; supply from docs/evaluations/data-gaps-2026-10-31/per-tag.csv):
    // pitched vocal and vocal-like synth have 0 staged and 0 open Freesound clips, wobbling 7 and 3, and the only
    // other "foghorn" clips are literal ship horns. Filter sweep, synth hit and vocal ad-lib wait for Splice credits.
    'pitched vocal', 'vocal-like synth', 'foghorn bass',
    // Cowbell (Chris, 2026-11-02): 4/17 on the app path and no realistic way to fix it, so it stops counting.
    'cowbell'].map(l => `production:${l}`),
  ...['sustained', 'rhythmic', 'rolling', 'gliding', 'percussive', 'swelling', 'syncopated', 'chorused', 'flanged',
    'wobbling'].map(l => `character:${l}`),
]);
export interface DjTag { group: DjGroup; label: string; score: number; model?: 'AudioSet AST' | 'MTG-Jamendo' | 'Music CLAP' | 'Reviewed examples' | 'Trained head' | 'Trained head (maybe)'; segments?: { start: number; end: number }[]; windowEvidence?: NativeWindowEvidence; /** From a sustained-sound head: see LearnedDjHead.minWindows. */ minWindows?: number }
export const DJ_TYPE_SOURCE: Record<string, string> = Object.fromEntries(
  DJ_CATALOG.filter(c => c.group === 'production' && c.source).map(c => [c.label, c.source!]),
);
/** On-screen name for a label. The stored label stays the same so trained heads and saved corrections keep working. */
// downlifter, wet and brass are the words sample libraries use for these (tag keep list, 2026-10-11).
const DISPLAY_NAMES: Record<string, string> = { plucked: 'one shot', falling: 'downlifter', reverberant: 'wet', horn: 'brass' };
export function soundLabelText(label: string): string { return DISPLAY_NAMES[label] ?? label.replaceAll('_', ' '); }
export function canonicalDjLabel(group: DjGroup, raw: unknown): string | undefined {
  if (typeof raw !== 'string') return;
  const label = raw.trim().toLowerCase();
  // Exact canonical labels take priority over aliases (e.g. synth bass / 808).
  return DJ_CATALOG.find(c => c.group === group && c.label === label)?.label
    ?? DJ_CATALOG.find(c => c.group === group && c.aliases.includes(label))?.label;
}
const allowed = (group: DjGroup, value: unknown): value is string => typeof value === 'string' && (DJ_LABELS[group] as readonly string[]).includes(value);
export function sanitizeConfirmedDjTags(raw: unknown): ConfirmedDjTags | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
  const input = raw as Record<string, unknown>;
  if (!['source','production','character'].every(g => Array.isArray(input[g]))) return;
  const groups = Object.keys(DJ_LABELS) as DjGroup[];
  const out = Object.fromEntries(groups.map(group => [group, [] as string[]])) as ConfirmedDjTags;
  for (const group of groups) for (const v of (input[group] as unknown[]).slice(0, DJ_LABELS[group].length * 2)) {
    const label = canonicalDjLabel(group, v);
    if (label) { const m = mergedDjLabel(group, label); out[m.group].push(m.label); }
  }
  return Object.fromEntries(groups.map(group => [group, [...new Set(out[group])].slice(0, DJ_LABELS[group].length)])) as ConfirmedDjTags;
}
export function sanitizeDjTags(raw: unknown, durationSeconds = 86400): DjTag[] {
  if (!Array.isArray(raw)) return [];
  const tags = new Map<string,DjTag>();
  for (const v of raw.slice(0,DJ_CATALOG.length * 2)) {
    if (!v || typeof v !== 'object') continue;
    const group = v.group as DjGroup;
    if (!Object.hasOwn(DJ_LABELS, group) || !allowed(group,v.label) || !Number.isFinite(v.score) || v.score < 0 || v.score > 1) continue;
    const tag: DjTag = {group,label:v.label,score:v.score};
    if (['AudioSet AST','MTG-Jamendo','Music CLAP','Reviewed examples','Trained head','Trained head (maybe)'].includes(v.model)) tag.model=v.model;
    if (Array.isArray(v.segments)) tag.segments = v.segments.slice(0,3).filter((s: {start:number;end:number}) => s && Number.isFinite(s.start) && Number.isFinite(s.end) && s.start >= 0 && s.end > s.start && s.end <= 86400).map((s: {start:number;end:number})=>({start:s.start,end:s.end}));
    const windowEvidence = sanitizeNativeWindowEvidence(v.windowEvidence, durationSeconds);
    if (windowEvidence) tag.windowEvidence = windowEvidence;
    tags.set(`${group}:${tag.label}`,tag);
  }
  return [...tags.values()];
}
/** A winner is not enough: explicitly compare against confusing alternatives. */
export function selectDjTags(scores: DescriptionScore[]): DjTag[] {
  const tags: DjTag[] = [];
  for (const axis of ['dj-type','breath','dj-tone','dj-rhythm'] as const) {
    const ranked = scores.filter(s=>s.group===axis && Number.isFinite(s.score)).sort((a,b)=>b.score-a.score);
    const top = ranked[0]; const group: DjGroup = axis==='dj-tone'||axis==='dj-rhythm' ? 'character':'production';
    if (!top?.label || !allowed(group,top.label)) continue;
    // Breath must also beat its dedicated noise/instrument alternatives.
    if (axis==='dj-type' && top.label==='vocal breath') continue;
    const threshold = top.label==='vocal breath' ? .45 : group==='character' ? .30:.35;
    const margin = axis==='breath' ? .05:.04;
    if (top.score >= threshold && top.score-(ranked[1]?.score ?? 0) >= margin) tags.push({group,label:top.label,score:top.score,model:'Music CLAP'});
  }
  // Each new family competes independently, so a vocal, drum and effect
  // can coexist. Never accept an isolated score without competing prompts.
  const axes = [...new Set(DJ_CATALOG.map(c => c.axis))].filter(axis => !['dj-type','breath','dj-tone','dj-rhythm'].includes(axis));
  for (const axis of axes) {
    const ranked = scores.filter(s => s.group === axis && Number.isFinite(s.score)).sort((a,b) => b.score-a.score);
    const top = ranked[0];
    const category = DJ_CATALOG.find(c => c.axis === axis && c.label === top?.label);
    if (!category || ranked.length < 2 || !top) continue;
    const threshold = category.group === 'character' ? .35 : .40;
    if (top.score >= threshold && top.score - ranked[1].score >= .05) {
      tags.push({group: category.group as DjGroup, label: category.label, score: top.score, model: 'Music CLAP'});
    }
  }
  return applyReviewedDecisions(tags, scores);
}
/** Store bounded examples of accepted tags instead of averaging brief sounds away. */
export class DjTagEvidence {
  private tags = new Map<string,DjTag>();
  private windows = 0;
  add(tags: DjTag[], start: number, end: number) {
    this.windows++;
    for (const tag of tags) {
      const key=`${tag.group}:${tag.label}`; const existing=this.tags.get(key);
      if (!existing) {
        this.tags.set(key,{...tag,segments:[{start,end}],windowEvidence:{windows:[{start,end,score:tag.score}],complete:true}});
        continue;
      }
      if (existing.model === tag.model) {
        existing.score=Math.max(existing.score,tag.score);
        if (tag.minWindows !== undefined) existing.minWindows=Math.max(existing.minWindows ?? 0, tag.minWindows);
        appendNativeWindow(existing.windowEvidence!, { start, end, score: tag.score });
        if (existing.segments && existing.segments.length<3 && !existing.segments.some(s=>s.start===start)) existing.segments.push({start,end});
        continue;
      }
      // Different detectors have incompatible score scales and provenance: a higher-ranked detector replaces a
      // weaker one cleanly, while a weaker detector must not inflate the stronger one's score or corrupt its coverage.
      const nextRank = djEvidenceRank(tag.model), existingRank = djEvidenceRank(existing.model);
      if (nextRank > existingRank) {
        this.tags.set(key,{...tag,segments:[{start,end}],windowEvidence:{windows:[{start,end,score:tag.score}],complete:true}});
      } else if (nextRank === existingRank) {
        existing.score=Math.max(existing.score,tag.score);
        existing.windowEvidence!.complete = false;
        if (existing.segments && existing.segments.length<3 && !existing.segments.some(s=>s.start===start)) existing.segments.push({start,end});
      }
    }
  }
  results() { return [...this.tags.values()].filter(t=>!sustainedHeadMissing(t.minWindows,this.windows,t.windowEvidence)).sort((a,b)=>b.score-a.score); }
}

/** How much a tag's model has been checked: the user's own examples, then held-out-tested heads, then untested
 * resemblance scores. Scores from different models are on different scales, so a tag is replaced by
 * better-checked evidence, never by a bigger number from a less-checked model. */
export const djEvidenceRank = (model: DjTag['model']): number =>
  model === 'Reviewed examples' ? 3 : model === 'Trained head' ? 2 : model === 'Trained head (maybe)' ? 1 : 0;
/** Whether `tag` should replace `existing` for the same group and label. */
export const outranksDjTag = (tag: DjTag, existing: DjTag | undefined): boolean => {
  if (!existing) return true;
  const a = djEvidenceRank(tag.model), b = djEvidenceRank(existing.model);
  return a > b || (a === b && tag.score > existing.score);
};
/** A shown trained-head type (kick, synth hit…) also stands for its catalog source (drums, synthesizer…), with the
 * head's own model so the source shows exactly when the type does. Untested source guesses never block it. */
export function deriveTestedSources(tags: Map<string, DjTag>): void {
  for (const tag of [...tags.values()]) {
    const source = tag.group === 'production' && djEvidenceRank(tag.model) && tag.model !== 'Reviewed examples' ? DJ_TYPE_SOURCE[tag.label] : undefined;
    if (!source || !(DJ_LABELS.source as readonly string[]).includes(source)) continue;
    const key = `source:${source}`, derived: DjTag = { ...tag, group: 'source', label: source };
    if (outranksDjTag(derived, tags.get(key))) tags.set(key, derived);
  }
}

/** Apply only labels known to this app; reviewed examples may add or reject a tag. */
export function applyReviewedDecisions(tags: DjTag[], scores: DescriptionScore[]): DjTag[] {
  const result = new Map(tags.map(t => [`${t.group}:${t.label}`, t]));
  for (const score of scores) {
    if (score.group !== 'dj-learned' || !score.learnedGroup || !score.label || !allowed(score.learnedGroup,score.label)) continue;
    const key = `${score.learnedGroup}:${score.label}`;
    if (score.basis === 'head') {
      // A trained head already cleared its own measured threshold. It adds a tag under its own name and
      // replaces untested guesses for the same label, but never a user-reviewed example or a stronger tested tag.
      const tag: DjTag = {group:score.learnedGroup,label:score.label,score:score.score,model:score.maybe?'Trained head (maybe)':'Trained head',
        ...(score.windowEvidence ? { windowEvidence: score.windowEvidence } : {}),...(score.minWindows ? { minWindows: score.minWindows } : {})};
      if (score.decision === 'include' && outranksDjTag(tag, result.get(key))) result.set(key,tag);
      continue;
    }
    if (score.decision === 'exclude' && score.score >= .94) result.delete(key);
    if (score.decision === 'include' && score.score >= .88) result.set(key,{group:score.learnedGroup,label:score.label,score:score.score,model:'Reviewed examples'});
  }
  return [...result.values()];
}
