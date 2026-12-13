import { djReviewAllows, resolvedNonSourceLabels } from './soundReviewPolicy';
import type { DocNode } from '../model/types';
import { DJ_CATALOG, MERGED_DJ_LABELS, mergedDjLabel } from './djTags';
import { INSTRUMENT_LABELS } from './instrumentLabels';
import { keyName, type MusicAnalysis } from './musicTypes';
import { measuredTempo } from './resolvedTempoKey';
import { energyFromScore, genreFromScores, genreFamily, genreText } from './genreEnergy';
import { confirmedInstrumentList, reliableInstruments, sourceReviewAllows } from './instrumentEvidence';
import { primaryAstraFor } from './activeAstra';
import { DEFAULT_ASTRA_LABELS } from './primarySounds';
import { ASTRA_PRIMARY_LABELS } from '../ai/astraPrimary';
import { nodeSoundTagsWithOrigin, soundFilterKey } from './soundFilterTags';
import { soundTagFixState } from './soundTagFixes';
import { requiresKeyboardAgreement, TAGGER_POLICY, taggerClearlyAbsent, taggerDecisions } from './tagger';
import { SHORT_CLIP_MAX_SECONDS } from './shortClipModel';

import type { SampleQuery } from './sampleQuery';
export { EMPTY_SAMPLE_QUERY, parseSampleQuery, type SampleQuery } from './sampleQuery';

function normalize(s: string): string {
  return s.toLowerCase().replace(/[_-]/g, ' ').replace(/♯/g, '#').replace(/♭/g, 'b').replace(/\s+/g, ' ').trim();
}
// Merged look-alike tags search as one: "breath" finds vocal breath, "static noise" finds noise.
const MERGED = new Map(Object.entries(MERGED_DJ_LABELS).map(([key, to]) => [key.slice(key.indexOf(':') + 1), to.label]));
// Normalize input, but keep catalog spelling for policy checks (e.g. hi-hat).
const names = new Map(DJ_CATALOG.map(c => [normalize(c.label), c.label]));
for (const c of DJ_CATALOG) for (const alias of c.aliases) {
  const key = normalize(alias);
  if (!names.has(key)) names.set(key, c.label);
}
function canonical(s: string): string {
  const v = normalize(s);
  return soundFilterKey(names.get(v) ?? v);
}
export { canonical as sampleLabelKey };
const primaryLabels = new Set(DEFAULT_ASTRA_LABELS.map(canonical));
const allAstraLabels = new Set(ASTRA_PRIMARY_LABELS.map(canonical));
const categoryLabels = new Set(DJ_CATALOG.map(c => canonical(c.label)));
const durationGated = TAGGER_POLICY.tags.filter(tag => tag.minSeconds !== undefined);
const sourceLabels = new Set([...INSTRUMENT_LABELS, ...DJ_CATALOG.filter(c => c.group === 'source').map(c => c.label)].map(canonical));
const ENERGY_TERMS: Record<string, 'low' | 'medium' | 'high'> = { 'high energy': 'high', energetic: 'high', 'peak time': 'high', 'banger': 'high',
  'medium energy': 'medium', 'mid energy': 'medium', 'low energy': 'low', chill: 'low', calm: 'low', mellow: 'low' };
/** Genre and energy are recording-level estimates; a term names them by genre ("deep house") or energy ("high energy"). */
export function genreEnergyEvidence(a: MusicAnalysis | undefined, term: string): string | undefined {
  if (!a || a.stage === 'preview') return;
  const wanted = normalize(term).replace(/ music$/, '');
  const genre = genreFromScores(a.genreScores?.scores);
  const family = genre && genreFamily(genre.label);
  if (genre && (normalize(genreText(genre.label)) === wanted || (family && normalize(genreText(family)) === wanted))) return `Estimated genre${genre.tested ? '' : ' (maybe)'}: ${genreText(genre.label)}`;
  const energy = energyFromScore(a.energyScore);
  if (energy && ENERGY_TERMS[wanted] === energy.level) return `Estimated energy${energy.tested ? '' : ' (maybe)'}: ${energy.level}`;
  return undefined;
}
type Evidence = { label: string; source: 'confirmed' | 'estimated' | 'suggested' };

// The Sounds row resolves disagreements between detectors, replacements and
// fixes. Unrelated evidence, including unreviewed suggestions, stays searchable.
export function sampleSoundDecisions(node: DocNode) {
  const a = node.audio;
  if (!a) return;
  const primary = primaryAstraFor(node.id, a);
  const affected = new Set(primary && (primary.allLabels ? allAstraLabels : primaryLabels));
  for (const { tag } of taggerDecisions(a.tagger, a.durationSeconds) ?? []) {
    for (const label of tag.decides) affected.add(canonical(label));
    for (const alias of tag.alsoDecides ?? []) affected.add(canonical(alias.label));
  }
  // A short keyboard veto still rules out a name hint when the trained head
  // is absent and the tagger is below its independent minimum duration.
  if (a.tagger) for (const tag of durationGated) {
    if (requiresKeyboardAgreement(tag, a.durationSeconds) &&
        taggerClearlyAbsent(a.tagger, a.durationSeconds, 'source', tag.label)) affected.add(canonical(tag.label));
  }
  // Some short-clip heads also require agreement when the tagger does not
  // independently decide their label. Read the displayed result in that case.
  for (const head of a.soundProfile?.djTags ?? []) {
    if (head.group !== 'source' || (head.model !== 'Trained head' && head.model !== 'Trained head (maybe)')) continue;
    if (a.durationSeconds <= SHORT_CLIP_MAX_SECONDS ||
      TAGGER_POLICY.tags.some(t => t.label === head.label && requiresKeyboardAgreement(t, a.durationSeconds))) {
      affected.add(canonical(head.label));
    }
  }
  for (const fix of soundTagFixState(a.soundTagFixes).values()) affected.add(canonical(fix.label));
  const snapshot = a.confirmedDjTags !== undefined;
  if (!affected.size && !snapshot) return;
  const has = (label: string) => {
    const key = canonical(label);
    return affected.has(key) || (snapshot && categoryLabels.has(key));
  };
  const shown = nodeSoundTagsWithOrigin(node).filter(t => has(t.label));
  return { has, shown };
}

export function sampleLabels(node: DocNode, overrides = sampleSoundDecisions(node)): Evidence[] {
  const a = node.audio;
  if (!a) return [];
  const confirmedInstruments = confirmedInstrumentList(a);
  let tags: Evidence[] = resolvedNonSourceLabels(a, true).map(({label,source})=>({label,source}));
  if (a.confirmedDjTags === undefined && confirmedInstruments === undefined) tags.push(...(a.soundProfile?.djTags ?? []).filter(t=>t.group==='source'&&mergedDjLabel(t.group,t.label).group==='source'&&sourceReviewAllows(a,t.label)).map(t=>({label:t.label,source:'estimated' as const})));
  // Confirmed DJ labels supersede inconsistent automatic instrument names too.
  if (confirmedInstruments !== undefined) tags.push(...confirmedInstruments.map(label => ({ label, source: 'confirmed' as const })));
  else if (a.confirmedDjTags === undefined) tags.push(...reliableInstruments(a).map(t => ({ label: t.label, source: 'estimated' as const })));
  if (a.confirmedDjTags === undefined && confirmedInstruments === undefined && a.copilotProperties) {
    const proposed = a.copilotProperties.tags;
    tags.push(...proposed.source.filter(label=>sourceReviewAllows(a,label))
      .map(label => ({ label, source: 'suggested' as const })));
  }
  if (overrides) {
    tags = tags.filter(tag => tag.source === 'confirmed' || !overrides.has(tag.label));
    for (const tag of overrides.shown) {
      if (!tag.fromName) {
        tags.push({ label: tag.label, source: tag.confidence === 'confirmed' ? 'confirmed' : 'estimated' });
      }
    }
  }
  // Merged names count once for retrieval/similarity, retaining the strongest provenance.
  const unique = new Map<string,Evidence>();
  const priority = { suggested: 0, estimated: 1, confirmed: 2 };
  for (const tag of tags) {
    const label = MERGED.get(tag.label) ?? tag.label;
    const key = canonical(label), previous = unique.get(key);
    if (!previous || priority[tag.source] > priority[previous.source]) unique.set(key,{...tag,label});
  }
  return [...unique.values()];
}
export interface SampleMatch { node: DocNode; reasons: string[]; score: number }
export function searchSamples(nodes: DocNode[], query: SampleQuery, referenceId?: string): SampleMatch[] {
  if (query.clarification) return [];
  const reference = nodes.find(n => n.id === referenceId && n.fileType === 'audio');
  if (query.similar && !reference) return [];
  const refLabels = reference ? sampleLabels(reference) : [];
  const found: SampleMatch[] = [];
  for (const node of nodes) {
    if (node.kind !== 'document' || node.fileType !== 'audio' || (query.similar && node.id === referenceId)) continue;
    const a = node.audio;
    const overrides = sampleSoundDecisions(node);
    const labels = sampleLabels(node, overrides);
    const reasons: string[] = [];
    let score = 0;
    if (query.confirmedOnly && !labels.some(t => t.source === 'confirmed')) continue;
    const termEvidence = (term: string): string | undefined => {
      const wanted = canonical(term);
      const label = labels.find(t => canonical(t.label) === wanted && (!query.confirmedOnly || t.source === 'confirmed'));
      if (label) return `${label.source === 'confirmed' ? 'Confirmed by you' : label.source === 'suggested' ? 'AI-suggested property' : 'Estimated from audio'}: ${label.label}`;
      const recording = query.confirmedOnly ? undefined : genreEnergyEvidence(a, term);
      if (recording) return recording;
      // A name cannot restore a vetoed estimate. If the app kept the hint
      // despite inconclusive audio, it remains searchable only as a hint.
      if (overrides?.has(term)) {
        const hint = !query.confirmedOnly && overrides.shown
          .find(t => t.fromName && canonical(t.label) === wanted);
        return hint ? `${hint.confidence === 'folder' ? 'Folder' : 'Filename'} hint: ${hint.label}` : undefined;
      }
      const isCategory = categoryLabels.has(wanted);
      const isSource = sourceLabels.has(wanted);
      const latest=a?.soundReviews?.filter(r=>r.dimension==='source'&&canonical(r.labelId)===wanted).at(-1);
      if(isSource && a && (confirmedInstrumentList(a)!==undefined || (latest&&latest.decision!=='confirmed')))return undefined;
      if (a && (!djReviewAllows(a,'production',wanted)||!djReviewAllows(a,'character',wanted))) return undefined;
      if (!query.confirmedOnly && !(isCategory && a?.confirmedDjTags !== undefined) && normalize(node.title).includes(normalize(term))) {
        return `Filename hint: ${term}`;
      }
      return undefined;
    };
    if (query.exclude.some(term => termEvidence(term))) continue;
    const matches = query.terms.map(termEvidence);
    if (matches.some(m => !m)) continue;
    reasons.push(...matches as string[]);
    score += matches.filter(m => m?.startsWith('Confirmed')).length * 3 + matches.length;
    if (query.minBpm !== null || query.maxBpm !== null) {
      // Only a tempo the audio measured, never a BPM from the file name, and none on a one-shot (measuredTempo).
      const tempo = measuredTempo(node);
      if (!tempo || a?.stage === 'preview' || tempo.confidence < 0.5 || tempo.bpm < (query.minBpm ?? 0) || tempo.bpm > (query.maxBpm ?? 300)) continue;
      reasons.push(`Measured tempo: ${tempo.bpm.toFixed(1)} BPM`);
    }
    if (query.maxSeconds !== null) {
      if (!a || a.durationSeconds > query.maxSeconds) continue;
      reasons.push(`Duration: ${a.durationSeconds.toFixed(1)} seconds`);
    }
    if (query.key !== null) {
      const [pitch, mode] = normalize(query.key).split(' ');
      const semitones: Record<string, number> = { c: 0, 'c#': 1, db: 1, d: 2, 'd#': 3, eb: 3, e: 4, fb: 4, 'e#': 5, f: 5, 'f#': 6, gb: 6, g: 7, 'g#': 8, ab: 8, a: 9, 'a#': 10, bb: 10, b: 11, cb: 11, 'b#': 0 };
      if (!a?.key || a.stage === 'preview' || a.key.strength < 0.6 || a.key.tonic !== semitones[pitch] || a.key.mode !== mode) continue;
      reasons.push(`Estimated key: ${keyName(a.key)}`);
    }
    if (query.similar && reference) {
      const shared = labels.filter(t => refLabels.some(r => canonical(r.label) === canonical(t.label)) && (!query.confirmedOnly || t.source === 'confirmed'));
      let similarity = shared.length * 2;
      if (shared.length) reasons.push(`Shared labels: ${[...new Set(shared.map(t => t.label))].join(', ')} (${shared.every(t => t.source === 'confirmed') && refLabels.every(t => t.source === 'confirmed') ? 'confirmed' : 'includes estimates'})`);
      const rt = measuredTempo(reference); const nt = measuredTempo(node);
      if (rt && nt && Math.min(rt.confidence, nt.confidence) >= 0.5 && Math.abs(rt.bpm - nt.bpm) <= 4) {
        similarity += 1; reasons.push(`Measured tempos within 4 BPM (${nt.bpm.toFixed(1)} BPM)`);
      }
      const rk = reference.audio?.key; const nk = a?.key;
      if (rk && nk && Math.min(rk.strength, nk.strength) >= 0.6 && rk.tonic === nk.tonic && rk.mode === nk.mode) {
        similarity += 1; reasons.push(`Same estimated key: ${keyName(nk)}`);
      }
      if (!similarity) continue;
      score += similarity;
    }
    if (!reasons.length) reasons.push(query.confirmedOnly ? 'Has labels confirmed by you' : 'Imported audio');
    found.push({ node, reasons: [...new Set(reasons)], score });
  }
  return found.sort((a, b) => b.score - a.score || a.node.title.localeCompare(b.node.title));
}
