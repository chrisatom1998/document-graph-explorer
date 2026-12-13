import { installedFusionIdentity } from './fusionRelease';
import { sanitizeFusion, type FusionAnalysis } from './fusion';
import { sanitizeFullMixAnalysis, type FullMixAnalysis } from './fullMixHeads';
import { sanitizeTaggerAnalysis, type TaggerAnalysis } from './tagger';
import { sourceLabels, sanitizeRecognition, sanitizeSoundReviews, type Recognition, type SoundReview } from './recognition';
import { MERGED_DJ_LABELS, mergedDjLabel, sanitizeConfirmedDjTags, type ConfirmedDjTags } from './djTags';
import { sanitizeSoundProfile, type SoundProfile } from './soundProfile';
import { INSTRUMENT_LABELS } from './instrumentLabels';
import { sanitizeCopilotProperties, type CopilotProperties } from './copilotProperties';
import { sanitizeSoundTagFixes, type SoundTagFix } from './soundTagFixes';
import { sanitizeStructure, type TrackStructure } from './structure';
import { sanitizeVersionPrint } from './versionPrint';
import { sanitizeTimbre, type TimbreSummary } from './timbre';
import { sanitizeGenreScores, sanitizeStyles, type TrackStyle } from './genreEnergy';
import { sanitizeNativeWindowEvidence, type NativeWindowEvidence } from './nativeWindowEvidence';
const MOVED_INTO_SOURCE = new Set(Object.entries(MERGED_DJ_LABELS).filter(([key, to]) => to.group === 'source' && !key.startsWith('source:')).map(([, to]) => to.label));
export const MUSIC_ANALYSIS_VERSION = 2;
export const KEY_ANALYSIS_REVISION = 4;
export const TEMPO_ANALYSIS_REVISION = 5;
// Enabling the built-in policy makes persisted native-only documents eligible for reanalysis. 70/71: full-mix heads. 73/74: genre and energy.
// 75/76: the trained tagger. 77/78: its per-window scores (long-recording rules).
// 79/80: full-precision tagger scores; incomplete outputs remain unknown. 81/82: DJ effect heads retrained on the grown clip set.
// 83/84: the runs 3 and 5 tagger blend (old tagger scores no longer count).
// 85/86: sound heads for kalimba, djembe and nine maybe tags (tag-heads-2026-10-09).
// 87/88: heads at held-out 50/50 ship as full tags (stored "maybe" head scores no longer count).
// 89/90: five round-16 heads retrained without FSD50K eval clips (round16-clean-2026-10-10).
// 91/92: tagger blend of runs 3, 5, 7 and 8 with eight more tags (old tagger scores no longer count).
// 93/94: the tagger decides environmental sound, foley, turntable, finger snap and water ambience (held-out FSD50K 50/50).
// 95/96: tag-heads-2026-10-09 heads re-tiered on runtime-eligible long clips (conga, gliding, tambourine
// removed; viola back to maybe).
// 97/98: short-clip bass guitar head retrained on real recorded basses (licensed-pilot round two).
// 99/100: tagger blend adds run 9 (bell, fm synth, water ambience).
// 101/102: tagger blend adds runs 10 and 11 (bass guitar, machine ambience, pitched vocal; falling, glockenspiel, rain
// ambience and wobbling move to run 10).
// 105/106: the tagger decides hi-hat (fresh test sets 60/30; the CLAP head failed precision there).
// 107/108: 12 learned heads retrained without FSD50K eval clips (clean-retrain-2026-10-11).
// 109/110: neighbour heads (few-shot example matching) for vinyl crackle and vocal shout (knn-heads-2026-10-11).
// 111/112: both neighbour heads removed again (vinyl crackle went over the 1% false-alarm cap on FSD50K).
// 113/114: crash cymbal, vocal laugh, whisper and whoosh back to their pre-#232 learned heads (failed on the app path).
// 115/116: the tagger gains the recall network: it decides guitar, violin, finger snap, siren, flute, marimba and vibraphone
// on recall-run outputs (fresh test sets 60/30).
// 117/118: the tagger decides crash cymbal and whisper (fresh test sets 60/30; their learned heads failed on the app path).
// 119/120: the tagger decides voice on clips up to 30 s (fresh test sets 60/30 under the fair half-split rule; the CLAP head
// failed precision on every set).
// 121/122: the recall network is swapped for recall 2: the tagger also decides kick, clap, organ and gong (fresh test sets
// 60/30 under the fair half-split rule; their CLAP heads failed on the app path).
// 123/124: the tagger decides laser, riser and reverberant on clips up to 30 s (fresh test sets 60/30 at its own cutoffs; the
// CLAP head or prompt that showed them failed on the app path).
// 125/126: the tagger decides conga, vocal chant and static noise on clips up to 30 s (Listen Check clips 60/30 at its own
// cutoffs; the CLAP head or prompt that showed them found none).
// 127/128: the tagger decides acid synth and vocal phrase on clips up to 30 s, and whistle needs 0.90 (fresh test sets 60/30
// under the fair half-split rule; the CLAP heads that showed acid synth and vocal phrase found none, whistle missed precision).
// 129/130: the clave, drum fill, spoken phrase, tom and vocal laugh heads also run on clips of 2.25 s or less (app-path
// scoring that follows the summary's display rules, 60/30 on the fresh test sets; the one-shot model found none of them).
// 131/132: the tagger decides synth lead, vocoder vocal, record stop, glitch effect and choir on clips up to 30 s (fresh test
// sets 60/30 at its own cutoffs, choir at its fair half-split cutoff; the CLAP prompts and heads that showed them failed).
// record stop (5 positives) and glitch effect (11 + 5) were too few for the half split to confirm: recheck them first when
// more labelled clips arrive.
// 133/134: on recordings shorter than 10 s the electric-guitar head must outscore the acoustic-guitar head,
// and between 2.25 s and 10 s the CLAP piano head must also clear the tagger's piano cutoff (NSynth test notes).
// 135/136: a trained rimshot head (also on short clips) replaces the raw-CLAP prompt that never showed it (app-path 60/30 on
// the fresh test sets, docs/evaluations/rimshot-supersaw-heads-2026-10-31).
// 137/138: the tagger decides staccato on clips up to 30 s (fresh test sets 60/30 at its own cutoff 0.4305, Listen set 2/1;
// the maybe CLAP head that showed it fired on 73 of 415 negatives). Only 5 positives judge it, so one miss flips it: recheck
// first when more labelled clips arrive.
// 139/140: the tagger decides reese bass on clips up to 30 s at 0.1219, a cutoff set on 1,474 fresh non-test, non-training
// Freesound clips (32 reese) with calibrate.py's own rule, before any test clip was scored (Listen set 2/0, free-tag-set 0 false
// alarms of 219). Only 5 positives judge it: recheck first when more labelled clips arrive.
// 141/142: the tagger decides cymbal on clips of any length up to 30 s (the old 10 s
// minimum and the window rule left every shorter clip and most longer ones with no decision), plus wind ambience and
// vocal shout from its own outputs; foley and hi-hat cutoffs move. Cutoffs picked on an FSD50K dev-val tuning set that
// shares no uploader with the tag-baseline judge set (docs/evaluations/tag-fix-2026-10-31).
// 143/144: trained female vocal and male vocal heads (FSD50K dev train, cutoffs on dev val, judged once on FSD50K eval:
// female P 0.794 / R 0.771, male P 0.620 / R 0.629, no NSynth false alarms; reports/dj-tags-plan-2026-11-01).
// 145/146: trained acapella head (singing with no instruments; FSD50K dev train + AudioSet + Freesound training clips,
// cutoff on FSD50K dev val, judged once on FSD50K eval: P 0.641 / R 0.843, no NSynth false alarms;
// reports/bass-acapella-rap-2026-11-02).
// 147/148: a trained supersaw head replaces the raw-CLAP prompt that never showed it (app-path 60/30 on the fresh test sets,
// docs/evaluations/rimshot-supersaw-heads-2026-10-31).
// 149/150: drop the texture head (a maybe head that fired on 71% of FSD50K eval clips over 2.25 s and, after #299, showed
// as atmospheric pad on them; reports/all-tags-plan-2026-11-02).
// 151/152: a reference-sound (neighbour) head for bitcrushed, cutoff set from training clips only (1% false alarms on
// held-out training negatives); fresh test sets 0/0 -> 1.00/0.80 on the free-tag-set (docs/evaluations/ref-blend-2026-10-31).
// 153/154: trained gunshot and footsteps heads (FSD50K dev train after the private exclude list, cutoffs on FSD50K dev val,
// judged once on FSD50K eval: gunshot P 0.684 / R 0.903, footsteps P 0.757 / R 0.522; NSynth false alarms 2 and 0 of 4,096;
// both also run on short one-shot clips; docs/evaluations/sfx-tags-2026-11-06).
// 155/156: trained clock and chimes heads (same recipe, oneShot; judged once on FSD50K eval: clock P 0.654 / R 0.918,
// chimes P 0.912 / R 0.608; no NSynth false alarms; docs/evaluations/sfx-tags-2026-11-06).
// 157/158: trained cat meow, applause, knock, typing and train heads (same recipe, oneShot; judged once on FSD50K eval,
// no NSynth false alarms; docs/evaluations/sfx-tags-2026-11-06).
// 159/160: one combined fix for every clip length: five heads also score whole clips of 2.25 s or less (oneShot), eight
// sustained-sound heads need two firing windows on 12-30 s clips (minWindows), and the tagger hears the tail of 10-30 s
// clips for 12 outputs (docs/evaluations/super-fix-2026-11-07).
// 161/162: trained thunder, phone ring and explosion heads (same recipe, oneShot; heads and cutoffs frozen on FSD50K dev
// val, judged once on the fresh BBC + ESC-50 test set and 4,096 NSynth-valid notes). Thunder and explosion ship as maybe
// heads (passed the fresh set, missed FSD50K eval); docs/evaluations/sfx-tags-2026-11-06.
// 163/164: trained door head (same recipe, oneShot; FSD50K Door class, cutoff on dev val, judged once on FSD50K eval + 2,048
// NSynth-valid notes; docs/evaluations/ui-sounds-2026-11-10).
// 165/166: extra stored tail outputs and one-shot classifiers for uploaded samples.
// 167/168: refitted sample and one-shot classifiers, with original song heads.
// 169/170 restore original kick, hi-hat and clap classifiers and apply revised confidence tiers.
export const INSTRUMENT_ANALYSIS_REVISION = installedFusionIdentity() ? 170 : 169;
export interface InstrumentEstimate {
  label: string;
  score: number;
  status?: 'likely' | 'possible';
  windows?: number;
  segments?: { start: number; end: number; score: number }[];
  windowEvidence?: NativeWindowEvidence;
}
export type MusicAnalysisMode = 'fast' | 'full';
export interface MusicAnalysis {
  /** Source-owned release checked by this local run, including unsupported input tiers. */
  classifierConfiguration?: string;
  /** Separate experimental window decisions; never merged into native evidence. */
  fusion?: FusionAnalysis;
  /** Full-mix instrument heads over each whole 10 s window's native outputs: labels at or above their tested threshold. */
  fullMix?: FullMixAnalysis;
  /** The trained tagger's recording scores for the tags it decides (src/audio/tagger.ts); thresholds apply at display. */
  tagger?: TaggerAnalysis;
  recognition?: Recognition;
  soundReviews?: SoundReview[];
  /** Listener fixes from the "Not sure? Fix it" chip; display only, kept across reanalysis like the other corrections. */
  soundTagFixes?: SoundTagFix[];
  stage?: 'preview';
  version: 1 | 2;
  tempoRevision?: number;
  keyRevision?: number;
  analyzedSeconds: number;
  durationSeconds: number;
  tempo?: { bpm: number; confidence: number; alternatives?: number[] };
  key?: { tonic: number; mode: 'major' | 'minor'; strength: number };
  detectedPitch?: { pitchClass: number; confidence: number };
  instruments: InstrumentEstimate[];
  /** Automatic best-match classification. Similarity and margin are not probabilities. */
  instrumentPrediction?: { label: string; score: number; margin: number; model?: 'MTG-Jamendo' | 'Ensemble' };
  /** User correction; when present, replaces model instruments for display and links. */
  confirmedInstruments?: string[];
  confirmedDjTags?: ConfirmedDjTags;
  /** Accepted AI suggestions, not human-confirmed labels or audio measurements. */
  copilotProperties?: CopilotProperties;
  soundProfile?: SoundProfile;
  /** Strongest Discogs styles (mean over the analysed windows); the shown genre is derived from them (genreEnergy.ts). */
  styles?: TrackStyle[];
  /** Genre head probabilities (mean styles in, Beatport genres out), tagged with the head version that made them. */
  genreScores?: { version: string; scores: Record<string, number> };
  /** Energy head probability of a high-energy track (mean logit over windows); the shown level is derived from it. */
  energyScore?: number;
  /** 512-d unit CLAP audio vector (mean of analyzed windows). Lives here, not in EmbeddingRecord, which is the text pipeline's table. Powers 'similar' edges. */
  embedding?: number[];
  /** Intro, drops, breakdowns and outro of a full track (src/audio/structure.ts); absent for clips under a minute. */
  structure?: TrackStructure;
  /** Compact pitch, band-balance and loudness series (versionPrint.ts) that finds other copies and versions of this recording. */
  versionPrint?: string;
  /** Fixed-rule DSP measurement of how it sounds (timbre.ts), turned into plain words by timbreDescriptions.ts. Absent on
   * analyses saved before it existed: those keep working and simply show no description until reanalysed. */
  timbre?: TimbreSummary;
  instrumentScan?: { mode?: MusicAnalysisMode; revision?: number; complete: boolean; analyzedSeconds: number; windows: number };
  notes: string[];
}
export const KEY_NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
export function keyName(key: NonNullable<MusicAnalysis['key']>): string {
  return `${KEY_NAMES[key.tonic]} ${key.mode}`;
}
/** Persisted analysis is untrusted input, like every other imported graph field. */
export function sanitizeMusicAnalysis(raw: unknown, options: { trustedCache?: boolean } = {}): MusicAnalysis | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const m = raw as Record<string, unknown>;
  const positive = (v: unknown, max: number): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max;
  if ((m.version !== 1 && m.version !== 2) || !positive(m.analyzedSeconds, 90) || !positive(m.durationSeconds, 86400)) return undefined;
  const out: MusicAnalysis = { version: m.version, analyzedSeconds: m.analyzedSeconds, durationSeconds: m.durationSeconds, instruments: [], notes: [] };
  if (options.trustedCache && typeof m.classifierConfiguration === 'string' && m.classifierConfiguration.length < 2048) out.classifierConfiguration = m.classifierConfiguration;
  const storedFusion = m.fusion as Record<string, unknown> | undefined;
  const importedFusion = !options.trustedCache && storedFusion?.validation === 'policy-qualified'
    ? { ...storedFusion, validation: 'unvalidated', release: undefined, imported: true } : storedFusion;
  const fusion = sanitizeFusion(importedFusion, out.durationSeconds);
  if (fusion) out.fusion = fusion;
  const fullMix = sanitizeFullMixAnalysis(m.fullMix, out.durationSeconds);
  if (fullMix) out.fullMix = fullMix;
  const tagger = sanitizeTaggerAnalysis(m.tagger, out.durationSeconds);
  if (tagger) out.tagger = tagger;
  out.recognition = sanitizeRecognition(m.recognition, out.durationSeconds);
  if (!out.recognition) delete out.recognition;
  if (Array.isArray(m.soundReviews)) out.soundReviews = sanitizeSoundReviews(m.soundReviews);
  const soundTagFixes = sanitizeSoundTagFixes(m.soundTagFixes);
  if (soundTagFixes?.length) out.soundTagFixes = soundTagFixes;
  if (m.stage === 'preview') out.stage = 'preview';
  if (Array.isArray(m.confirmedInstruments)) out.confirmedInstruments = [...new Set(m.confirmedInstruments.filter((label): label is string => typeof label === 'string' && sourceLabels.includes(label)))];
  const confirmedDjTags = sanitizeConfirmedDjTags(m.confirmedDjTags);
  if (confirmedDjTags) out.confirmedDjTags = confirmedDjTags;
  if (out.confirmedInstruments) {
    // Merged look-alike tags: an instrument merged into another group leaves the list, and a tag merged into source
    // follows the DJ snapshot, which corrections always save alongside this list.
    const kept = out.confirmedInstruments.map(label => mergedDjLabel('source', label)).filter(m => m.group === 'source').map(m => m.label);
    out.confirmedInstruments = [...new Set([...kept, ...(confirmedDjTags?.source.filter(label => MOVED_INTO_SOURCE.has(label)) ?? [])])];
  }
  const copilotProperties = sanitizeCopilotProperties(m.copilotProperties);
  if (copilotProperties) out.copilotProperties = copilotProperties;
  if (Array.isArray(m.embedding) && m.embedding.length === 512 && m.embedding.every(v => typeof v === 'number' && Number.isFinite(v)) && Math.hypot(...(m.embedding as number[])) > 1e-8) out.embedding = m.embedding as number[];
  const versionPrint = sanitizeVersionPrint(m.versionPrint);
  if (versionPrint) out.versionPrint = versionPrint;
  const timbre = sanitizeTimbre(m.timbre);
  if (timbre) out.timbre = timbre;
  const styles = sanitizeStyles(m.styles);
  if (styles) out.styles = styles;
  const genreScores = sanitizeGenreScores(m.genreScores);
  if (genreScores) out.genreScores = genreScores;
  if (positive(m.energyScore, 1)) out.energyScore = m.energyScore;
  out.soundProfile = sanitizeSoundProfile(m.soundProfile, out.durationSeconds);
  if (!out.soundProfile) delete out.soundProfile;
  const prediction = m.instrumentPrediction as Record<string, unknown> | undefined;
  if (prediction && typeof prediction.label === 'string' && INSTRUMENT_LABELS.includes(prediction.label) && positive(prediction.score, 1) && positive(prediction.margin, 2)) {
    out.instrumentPrediction = { label: prediction.label, score: prediction.score, margin: prediction.margin };
    if (prediction.model === 'MTG-Jamendo' || prediction.model === 'Ensemble') out.instrumentPrediction.model = prediction.model;
  }
  if (positive(m.tempoRevision, 1000) && Number.isInteger(m.tempoRevision)) out.tempoRevision = m.tempoRevision;
  if (positive(m.keyRevision, 1000) && Number.isInteger(m.keyRevision)) out.keyRevision = m.keyRevision;
  const t = m.tempo as Record<string, unknown> | undefined;
  if (t && positive(t.bpm, 250) && t.bpm >= 40 && positive(t.confidence, 1)) out.tempo = { bpm: t.bpm, confidence: t.confidence };
  if (out.tempo && Array.isArray(t?.alternatives)) out.tempo.alternatives = [...new Set(t.alternatives.filter((v): v is number => positive(v, 250) && v >= 40 && v !== out.tempo!.bpm))].slice(0, 2);
  const k = m.key as Record<string, unknown> | undefined;
  if (k && k.source !== 'filename' && positive(k.tonic, 11) && Number.isInteger(k.tonic) && (k.mode === 'major' || k.mode === 'minor') && positive(k.strength, 1)) out.key = { tonic: k.tonic, mode: k.mode, strength: k.strength };
  const structure = sanitizeStructure(m.structure, out.durationSeconds);
  if (structure) out.structure = structure;
  const pitch = m.detectedPitch as Record<string, unknown> | undefined;
  if (pitch && positive(pitch.pitchClass, 11) && Number.isInteger(pitch.pitchClass) && positive(pitch.confidence, 1)) out.detectedPitch = { pitchClass: pitch.pitchClass, confidence: pitch.confidence };
  if (Array.isArray(m.instruments)) out.instruments = m.instruments.slice(0, 100).flatMap((v: unknown) => {
    if (!v || typeof v !== 'object') return [];
    const i = v as Record<string, unknown>;
    if (typeof i.label !== 'string' || !positive(i.score, 1)) return [];
    const item: InstrumentEstimate = { label: i.label.slice(0, 80), score: i.score };
    const windowEvidence = sanitizeNativeWindowEvidence(i.windowEvidence, out.durationSeconds);
    if (windowEvidence) item.windowEvidence = windowEvidence;
    if (m.version === 2) {
      if (i.status !== 'likely' && i.status !== 'possible') return [];
      item.status = i.status;
      if (positive(i.windows, 20000) && Number.isInteger(i.windows)) item.windows = i.windows;
      if (Array.isArray(i.segments)) item.segments = i.segments.slice(0, 5).flatMap((segment: unknown) => {
        if (!segment || typeof segment !== 'object') return [];
        const s = segment as Record<string, unknown>;
        return positive(s.start, out.durationSeconds) && positive(s.end, out.durationSeconds) && s.end > s.start && positive(s.score, 1)
          ? [{ start: s.start, end: s.end, score: s.score }] : [];
      });
    }
    return [item];
  });
  const scan = m.instrumentScan as Record<string, unknown> | undefined;
  if (m.version === 2 && scan && typeof scan.complete === 'boolean' && positive(scan.analyzedSeconds, out.durationSeconds) && positive(scan.windows, 20000) && Number.isInteger(scan.windows)) {
    out.instrumentScan = { complete: scan.complete, analyzedSeconds: scan.analyzedSeconds, windows: scan.windows };
    if (scan.mode === 'fast' || scan.mode === 'full') out.instrumentScan.mode = scan.mode;
    if (positive(scan.revision, 1000) && Number.isInteger(scan.revision)) out.instrumentScan.revision = scan.revision;
  }
  if (Array.isArray(m.notes)) out.notes = m.notes.filter((v): v is string => typeof v === 'string').slice(0, 5).map(v => v.slice(0, 250));
  return out;
}
