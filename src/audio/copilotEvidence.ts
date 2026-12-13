import { dimensionLabels } from './recognition';
import { resolvedNonSourceLabels } from './soundReviewPolicy';
import type { DocNode } from '../model/types';
import { sanitizeMusicAnalysis, keyName } from './musicTypes';
import { musicNameHints } from './nameHints';
import { measuredTempo } from './resolvedTempoKey';
import { DJ_CATALOG, MERGED_DJ_LABELS, mergedDjLabel, outranksDjTag, type DjTag } from './djTags';
import { INSTRUMENT_LABELS } from './instrumentLabels';
import { latestSoundReview } from './soundReviewIdentity';
import { confirmedInstrumentList } from './instrumentEvidence';

export const MAX_COPILOT_SAMPLES = 5;
export interface CopilotSample {
  ref: string;
  durationSeconds: number;
  analyzedSeconds: number;
  preview: boolean;
  tempo: { bpm: number; confidence: number } | null;
  key: { name: string; strength: number } | null;
  confirmedTags: string[] | null;
  confirmedInstruments: string[] | null;
  estimates: { label: string; score: number }[];
  filenameHints: { bpm: number | null; key: string | null };
}
const labels = new Set<string>([...INSTRUMENT_LABELS, ...DJ_CATALOG.map(c => c.label),...dimensionLabels.effect,...dimensionLabels.character]);
const finite = (v: unknown, max: number): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max;
const musicalKey = (v: unknown): v is string => typeof v === 'string' && /^[A-G](?:[#b♯♭])? (?:major|minor)$/.test(v);

/** Build an explicit data boundary: never copy paths, titles, free-text notes or blobs. */
export function copilotEvidence(node: DocNode, index: number): CopilotSample | null {
  const a = sanitizeMusicAnalysis(node.audio);
  if (node.fileType !== 'audio' || !a) return null;
  const hints = musicNameHints(node);
  // The measured tempo over the sanitized analysis: a one-shot has none to send, and a BPM from the file name goes
  // only in filenameHints, never here where evidenceSummary calls it "Measured tempo" (measuredTempo).
  const tempo = measuredTempo({ path: node.path, title: node.title, fileType: node.fileType, audio: a });
  const nonSource = resolvedNonSourceLabels(a, false, 'reviewable');
  const projected = nonSource.map(t => ({ ...t, ...mergedDjLabel(t.group, t.label) }));
  const confirmed = projected.filter(t=>t.source==='confirmed').map(t=>t.label);
  const savedInstruments = confirmedInstrumentList(a)?.filter(label=>mergedDjLabel('source',label).group==='source');
  const movedConfirmations = projected.filter(t=>t.group==='source'&&t.source==='confirmed').map(t=>t.label);
  const instruments = savedInstruments === undefined && !movedConfirmations.length ? undefined
    : [...new Set([...(savedInstruments??[]), ...movedConfirmations])];
  // Cross-dimension merges keep their stored identity in the review projection. Route them into the source
  // evidence here, retaining detector provenance when both cached names exist.
  const movedSources = new Set(Object.values(MERGED_DJ_LABELS).filter(t=>t.group==='source').map(t=>t.label));
  const sourceSuppressed = (label: string) => movedSources.has(label)
    && (instruments !== undefined || Boolean(latestSoundReview(a.soundReviews,'source',label)));
  const sources = new Map<string,DjTag>();
  for (const raw of a.soundProfile?.djTags ?? []) {
    const tag = { ...raw, ...mergedDjLabel(raw.group, raw.label) };
    if (tag.group !== 'source') continue;
    if (raw.group !== 'source' && !nonSource.some(t=>t.group===raw.group&&t.label===raw.label&&t.source==='estimated')) continue;
    if (sourceSuppressed(tag.label)) continue;
    if (outranksDjTag(tag,sources.get(tag.label))) sources.set(tag.label,tag);
  }
  const otherInstruments = a.instruments.filter(raw => {
    const merged = mergedDjLabel('production',raw.label);
    const label = merged.group === 'source' ? merged.label : raw.label;
    if (!movedSources.has(label)) return true;
    const tag: DjTag = { group: 'source', label, score: raw.score };
    if (!sourceSuppressed(label) && outranksDjTag(tag,sources.get(label))) sources.set(label,tag);
    return false;
  });
  return {
    ref: `Sample ${index + 1}`, durationSeconds: a.durationSeconds, analyzedSeconds: a.analyzedSeconds,
    preview: a.stage === 'preview', tempo: tempo ? { bpm: tempo.bpm, confidence: tempo.confidence } : null,
    key: a.key ? { name: keyName(a.key), strength: a.key.strength } : null,
    confirmedTags: a.confirmedDjTags === undefined && !confirmed.length ? null : [...new Set([...(instruments??[]),...confirmed])],
    confirmedInstruments: instruments ?? null,
    estimates: [...sources.values(), ...otherInstruments, ...projected.filter((t): t is typeof t & {score:number}=>t.group!=='source'&&t.source==='estimated'&&t.score!==undefined)].filter(t => labels.has(t.label)).slice(0, 30).map(t => ({ label: t.label, score: t.score })),
    filenameHints: { bpm: hints.tempo?.value ?? null, key: hints.key?.displayName ?? null },
  };
}

/** Validate at the server, then reconstruct to strip unexpected client properties. */
export function parseCopilotSamples(value: unknown): CopilotSample[] {
  if (!Array.isArray(value) || !value.length || value.length > MAX_COPILOT_SAMPLES) throw Error('Choose one to five analyzed sounds.');
  const list = (v: unknown): string[] | null => {
    if (v === null) return null;
    if (!Array.isArray(v) || v.length > 250 || v.some(s => typeof s !== 'string' || !labels.has(s))) throw Error('Invalid sound labels.');
    return [...new Set(v as string[])];
  };
  return value.map((raw, i) => {
    if (!raw || typeof raw !== 'object') throw Error('Invalid sample evidence.');
    const v = raw as CopilotSample;
    if (!finite(v.durationSeconds, 86400) || !finite(v.analyzedSeconds, 86400) || typeof v.preview !== 'boolean') throw Error('Invalid sample duration.');
    if (v.tempo !== null && (!v.tempo || !finite(v.tempo.bpm, 300) || !finite(v.tempo.confidence, 1))) throw Error('Invalid tempo evidence.');
    if (v.key !== null && (!v.key || !musicalKey(v.key.name) || !finite(v.key.strength, 1))) throw Error('Invalid key evidence.');
    if (!Array.isArray(v.estimates) || v.estimates.length > 30 || v.estimates.some(t => !t || !labels.has(t.label) || !finite(t.score, 1))) throw Error('Invalid estimates.');
    if (!v.filenameHints || (v.filenameHints.bpm !== null && !finite(v.filenameHints.bpm, 300)) || (v.filenameHints.key !== null && !musicalKey(v.filenameHints.key))) throw Error('Invalid filename hints.');
    return {
      ref: `Sample ${i + 1}`, durationSeconds: v.durationSeconds, analyzedSeconds: v.analyzedSeconds, preview: v.preview,
      tempo: v.tempo ? { bpm: v.tempo.bpm, confidence: v.tempo.confidence } : null,
      key: v.key ? { name: v.key.name, strength: v.key.strength } : null,
      confirmedTags: list(v.confirmedTags), confirmedInstruments: list(v.confirmedInstruments),
      estimates: v.estimates.map(t => ({ label: t.label, score: t.score })),
      filenameHints: { bpm: v.filenameHints.bpm, key: v.filenameHints.key },
    };
  });
}

export function evidenceSummary(s: CopilotSample): string[] {
  const confirmed = [...new Set([...(s.confirmedTags ?? []), ...(s.confirmedInstruments ?? [])])];
  return [
    confirmed.length ? `Confirmed by you: ${confirmed.join(', ')}` : s.confirmedTags !== null || s.confirmedInstruments !== null ? 'Reviewed: no positive labels in the confirmed fields.' : 'Labels have not been confirmed by you.',
    !s.preview && s.tempo && s.tempo.confidence >= 0.5 ? `Measured tempo: ${s.tempo.bpm.toFixed(1)} BPM` : 'Tempo: unknown or low confidence.',
    !s.preview && s.key && s.key.strength >= 0.6 ? `Estimated key: ${s.key.name}` : 'Key: unknown or low confidence.',
    `Analyzed excerpt: ${s.analyzedSeconds.toFixed(1)}s of ${s.durationSeconds.toFixed(1)}s${s.preview ? ' (preview)' : ''}.`,
    ...(s.filenameHints.bpm !== null || s.filenameHints.key ? [`Filename/folder hints only: ${[s.filenameHints.bpm !== null ? `${s.filenameHints.bpm} BPM` : '', s.filenameHints.key].filter(Boolean).join(', ')}`] : []),
  ];
}
