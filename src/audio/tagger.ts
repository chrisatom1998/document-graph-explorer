import policyJson from './taggerPolicy.json';
import { SHORT_CLIP_MAX_SECONDS } from './shortClipModel';
import { mergedDjLabel, type DjGroup } from './djTags';
import type { Dimension, Interval } from './recognition';

/** DGE's own all-tags tagger (scripts/audio-model/, docs/evaluations/all-tags-model-2026-10-06): an EfficientAT mn10
 * network fine-tuned on FSD50K, NSynth, MTG-Jamendo, OpenMIC, Freesound and SoundCloud clips. Its ONNX graph holds the
 * whole log-mel front end, so the browser only supplies 10 s of 32 kHz mono audio per window, exactly as the held-out
 * scorer (scripts/audio-model/evaluate.py) did.
 *
 * Only the outputs in taggerPolicy.json are used. By default the tagger decides a tag within its sampled audio.
 * Per-label rules can require agreement or add evidence without replacing the existing detectors. */
export interface TaggerTag {
  /** Output name in the model's class list (public/tagger-model/model.json). */
  output: string;
  /** Display label and dimension the app shows it under. */
  label: string;
  dimension: Extract<Dimension, 'source' | 'character' | 'effect'>;
  /** Picked on validation artists only (scripts/audio-model/calibrate.py). */
  threshold: number;
  /** Optional separate cutoff for isolated hits at or below the short-clip limit. */
  oneShotThreshold?: number;
  /** On a single complete hit, a stronger crash with cymbal support can overrule hi-hat. */
  oneShotCrashVeto?: { crash: number; cymbal: number };
  /** Restrict the ordinary decision to one-shots. A rising tail can still add evidence. */
  oneShotOnly?: boolean;
  /** Display labels this output replaces within its sampled coverage. */
  decides: string[];
  /** Equivalent display labels stored under another dimension by a native detector. */
  alsoDecides?: { dimension: Extract<Dimension, 'source' | 'character' | 'effect'>; label: string }[];
  /** Passed the ship line on every fresh test set; otherwise shown as a "maybe" tag. Since 2026-10-11 (Chris) the line is 60/30:
   * precision >= 0.60 and recall >= 0.30 on each set with 5+ positives, and at most 1% false alarms on sets with fewer. Before,
   * precision and recall both reached SOUND_TAG_BAR (0.50 from 2026-10-10; 0.70 before). Not the display cutoff. */
  tested: boolean;
  /** Recordings shorter than this keep the existing detectors for this tag (the held-out sets had no shorter audio). */
  minSeconds?: number;
  /** How a recording scored on more than one window decides this tag; without it, the best window decides (as on a
   * single-window clip). Picked on the full-song tuning set (docs/evaluations/all-tags-model-2026-10-06). */
  long?: TaggerLongRule;
  /** Also listens to the tail of a 10-30 s clip that whole 10 s windows leave unheard (taggerTailStart): its best window and
   * its coverage then include one more window ending at the end of the clip. Set per tag where that measured better. */
  tail?: boolean;
  /** An event much stronger in the final overlap than in every earlier window
   * can add a positive. A weak ending alone can never remove another estimate. */
  risingTailThreshold?: number;
  /** Which model to trust for this tag where the tagger listened (default: the tagger replaces the other detectors there,
   * but their positives in sections it never scored stand). 'sole': the tagger's answer covers the whole recording, so
   * other detectors' positives in unscored sections (e.g. the tail of a 15 s clip) are dropped too; only on recordings up
   * to 30 s (TAGGER_MAX_WINDOWS windows), the lengths it was picked on. 'either': the tagger
   * can add the tag, but its "no" does not remove the other detectors' positives. 'both': the tag shows only when the
   * tagger and the other detectors both show it (a tagger "no" also covers sections it did not hear). Picked per tag on one half of a group split, checked on the other
   * (docs/evaluations/tagger-trust-2026-11-07). The long rules still decide whether the tagger is asked at all. */
  trust?: TaggerTrust;
  /** Require both detectors through this length. Longer recordings follow the ordinary trust policy. */
  agreementThroughSeconds?: number;
  /** For tags with no eligible second detector on one-shots, allow a tentative standalone estimate.
   * Only opt in where a fixed cutoff recovered positives on separate one-shot validation audio. */
  tentativeSoloOnOneShots?: boolean;
  /** On samples up to 30 s, a weaker positive can pass with a tested, likely detection of a specific
   * related sound. Each entry is a display key (dimension:label). Names, guesses and manual tags cannot vote. */
  corroboration?: { minScore: number; by: string[]; oneShotOnly?: boolean };
}
export type TaggerTrust = 'sole' | 'either' | 'both';
/** Long-recording rules. 'max': the best window passes `threshold`. 'windows': at least `windows` windows pass it.
 * 'mean': the windows' mean passes it. 'agree': the best window passes it and the existing detectors show the tag too.
 * 'detectors': defer to the existing detectors. 'repeat': add the tag only if repeated in at least two whole windows
 * within the validated duration range. A weak, partial or out-of-range result leaves the other detectors alone.
 * `threshold` defaults to the tag's own. */
export interface TaggerLongRule {
  rule: 'max' | 'windows' | 'mean' | 'agree' | 'detectors' | 'repeat';
  threshold?: number;
  /** The rule covers only recordings longer than this; shorter multi-window clips keep the best window, as the held-out
   * scorer read them (scripts/audio-model/evaluate.py). */
  afterSeconds?: number;
  /** Inclusive upper bound. Beyond this duration 'repeat' defers to the other
   * detectors and 'max' or 'agree' returns to the ordinary full-song cutoff. */
  throughSeconds?: number;
  windows?: number;
}
export interface TaggerPolicy {
  version: 1;
  revision: string;
  modelSha256: string;
  input: { name: string; output: string; sampleRate: number; windowSamples: number; maxWindows: number };
  tags: TaggerTag[];
}
export const TAGGER_POLICY = policyJson as TaggerPolicy;
export const TAGGER_REVISION = TAGGER_POLICY.revision;
export const TAGGER_SAMPLE_RATE = TAGGER_POLICY.input.sampleRate;
export const TAGGER_WINDOW_SAMPLES = TAGGER_POLICY.input.windowSamples;
export const TAGGER_WINDOW_SECONDS = TAGGER_WINDOW_SAMPLES / TAGGER_SAMPLE_RATE;
/** The held-out full songs were scored on their middle 30 s (scripts/audio-model/prepare-holdout.py): three windows. */
export const TAGGER_MAX_WINDOWS = TAGGER_POLICY.input.maxWindows;
export const TAGGER_UNAVAILABLE = 'The trained tagger was unavailable. Some short sounds require both detectors. Reanalyze to retry.';
/** Display names of the tagger's scores. "maybe" marks a tag whose held-out precision or recall is below the shipping bar. */
export const TAGGER_SCORE = 'Trained tagger score';
export const TAGGER_MAYBE_SCORE = 'Trained tagger score (maybe)';

/** Window starts in seconds, as evaluate.py cuts a clip: whole 10 s windows from the start (one window, padded with
 * silence, when the clip is shorter than 10 s). A recording longer than three windows is read from its middle 30 s,
 * the excerpt the full-song held-out set used. */
export function taggerWindowStarts(duration: number): number[] {
  if (!Number.isFinite(duration) || duration <= 0) return [];
  const whole = Math.floor(duration / TAGGER_WINDOW_SECONDS + 1e-6);
  if (whole <= TAGGER_MAX_WINDOWS) return Array.from({ length: Math.max(1, whole) }, (_, k) => k * TAGGER_WINDOW_SECONDS);
  const first = (duration - TAGGER_MAX_WINDOWS * TAGGER_WINDOW_SECONDS) / 2;
  return Array.from({ length: TAGGER_MAX_WINDOWS }, (_, k) => first + k * TAGGER_WINDOW_SECONDS);
}

/** Where the extra tail window starts: a clip of 10-30 s that whole 10 s windows do not cover to the end (the last 5 s
 * of a 15 s or 25 s clip) gets one more window ending at the end of the clip, overlapping the one before it. */
export function taggerTailStart(duration: number): number | undefined {
  const starts = taggerWindowStarts(duration);
  if (starts.length >= TAGGER_MAX_WINDOWS || !(duration > TAGGER_WINDOW_SECONDS)) return;
  return duration - (starts[starts.length - 1] + TAGGER_WINDOW_SECONDS) > 1e-6 ? duration - TAGGER_WINDOW_SECONDS : undefined;
}
/** The outputs that use the tail window. */
export const usesTaggerTail = (tag: TaggerTag) => !!tag.tail || tag.risingTailThreshold !== undefined;
export const TAGGER_TAIL_OUTPUTS = new Set(TAGGER_POLICY.tags.filter(usesTaggerTail).map(t => t.output));

/** One model input: the window's samples, cut or padded with silence to exactly 10 s. */
export function taggerWindow(samples: Float32Array): Float32Array {
  if (samples.length === TAGGER_WINDOW_SAMPLES) return samples;
  const out = new Float32Array(TAGGER_WINDOW_SAMPLES);
  out.set(samples.subarray(0, TAGGER_WINDOW_SAMPLES));
  return out;
}

/** What a finished analysis stores: the recording's score per policy output (`scores`, the maximum over its windows, the
 * rule evaluate.py scored: a tag counts when any window passes) and each output's score per window (`windowScores`, in
 * window order), which the long-recording rules read. Thresholds are applied when the tags are shown. */
export interface TaggerAnalysis {
  revision: string;
  windows: number;
  scores: Record<string, number>;
  windowScores?: Record<string, number[]>;
  /** Actual audio intervals, excluding silence added to pad a short input. Negative decisions only cover these ranges. */
  intervals?: Interval[];
  /** The extra window over the unheard tail (taggerTailStart), scored only for the outputs marked `tail`. */
  tail?: { start: number; end: number; scores: Record<string, number> };
}

export class TaggerEvidence {
  private perWindow = new Map<string, number[]>();
  private intervals: Interval[] = [];
  private count = 0;
  private tail?: TaggerAnalysis['tail'];
  /** The tail window (taggerTailStart): kept apart, for the outputs marked `tail` only. */
  addTail(scores: Record<string, number>, interval: Interval): void {
    const kept = Object.fromEntries(Object.entries(scores).filter(([k, v]) => TAGGER_TAIL_OUTPUTS.has(k) && finite(v) && v >= 0 && v <= 1));
    if (Object.keys(kept).length) this.tail = { start: interval.start, end: interval.end, scores: kept };
  }
  add(scores: Record<string, number>, interval?: Interval): void {
    this.count++;
    if (interval) this.intervals.push({ start: interval.start, end: interval.end });
    for (const tag of TAGGER_POLICY.tags) {
      const s = scores[tag.output];
      if (typeof s !== 'number' || !Number.isFinite(s) || s < 0 || s > 1) continue;
      const list = this.perWindow.get(tag.output) ?? [];
      list.push(s); this.perWindow.set(tag.output, list);
    }
  }
  results(): TaggerAnalysis | undefined {
    if (!this.count) return;
    // Missing/invalid output is unknown, not a negative observation. Only outputs scored in every
    // window can decide a tag. Keep model precision: rounding here can cross a calibrated threshold.
    const windowScores = Object.fromEntries([...this.perWindow].filter(([, v]) => v.length === this.count).map(([k, v]) => [k, [...v]]));
    return { revision: TAGGER_REVISION, windows: this.count, scores: Object.fromEntries(Object.entries(windowScores).map(([k, v]) => [k, Math.max(...v)])), windowScores,
      ...(this.intervals.length === this.count ? { intervals: this.intervals.map(i => ({ ...i })) } : {}),
      ...(this.tail && this.intervals.length === this.count ? { tail: { ...this.tail, scores: { ...this.tail.scores } } } : {}) };
  }
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
function sanitizeIntervals(raw: unknown, windows: number, duration: number): Interval[] | undefined {
  if (!Array.isArray(raw) || raw.length !== windows) return;
  const intervals: Interval[] = [];
  for (const i of raw) {
    if (!i || !finite(i.start) || !finite(i.end) || i.start < 0 || i.end <= i.start || i.end > duration + 1e-6
      || i.end - i.start > TAGGER_WINDOW_SECONDS + 1e-6 || (intervals.length && i.start < intervals.at(-1)!.end - 1e-6)) return;
    intervals.push({ start: i.start, end: i.end });
  }
  return intervals;
}
/** Current-revision legacy results used this same deterministic sampler. Infer its intervals only when the count
 * matches; unknown or inconsistent coverage cannot veto a native detection. New results store the actual intervals. */
export function taggerIntervals(tagger: TaggerAnalysis | undefined, duration: number): Interval[] {
  if (!tagger || tagger.revision !== TAGGER_REVISION || !finite(duration) || duration <= 0) return [];
  if (tagger.intervals !== undefined) return sanitizeIntervals(tagger.intervals, tagger.windows, duration) ?? [];
  const starts = taggerWindowStarts(duration);
  return starts.length === tagger.windows ? starts.map(start => ({ start, end: Math.min(duration, start + TAGGER_WINDOW_SECONDS) })) : [];
}
/** A saved tail may only supply the planned overlap at the actual end of this clip. */
export function taggerTail(tagger: TaggerAnalysis | undefined, duration: number): TaggerAnalysis['tail'] {
  const tail = tagger?.tail;
  if (!tail || !tagger.intervals || !finite(tail.start) || !finite(tail.end)) return;
  const expected = taggerTailStart(duration);
  if (expected === undefined || Math.abs(tail.start - expected) > 1e-6 || Math.abs(tail.end - duration) > 1e-6) return;
  const starts = taggerWindowStarts(duration);
  if (tagger.windows !== starts.length || tagger.intervals.length !== starts.length
    || !tagger.intervals.every((i, n) => Math.abs(i.start - starts[n]) <= 1e-6
      && Math.abs(i.end - starts[n] - TAGGER_WINDOW_SECONDS) <= 1e-6)) return;
  return tail;
}
export function sanitizeTaggerAnalysis(raw: unknown, durationSeconds = 86400): TaggerAnalysis | undefined {
  const t = raw as Partial<TaggerAnalysis> | undefined;
  if (!t || typeof t !== 'object' || typeof t.revision !== 'string' || !t.revision || t.revision.length > 120) return;
  if (!finite(t.windows) || !Number.isInteger(t.windows) || t.windows < 1 || t.windows > TAGGER_MAX_WINDOWS) return;
  if (!t.scores || typeof t.scores !== 'object' || Array.isArray(t.scores)) return;
  const outputs = new Set(TAGGER_POLICY.tags.map(tag => tag.output));
  const scores = Object.fromEntries(Object.entries(t.scores).filter(([k, v]) => outputs.has(k) && finite(v) && v >= 0 && v <= 1));
  const out: TaggerAnalysis = { revision: t.revision, windows: t.windows, scores };
  if (t.intervals !== undefined) {
    const intervals = sanitizeIntervals(t.intervals, t.windows, durationSeconds);
    if (!intervals) return;
    out.intervals = intervals;
  }
  const perWindow = t.windowScores && typeof t.windowScores === 'object' && !Array.isArray(t.windowScores) ? t.windowScores : undefined;
  if (perWindow) {
    const windowScores = Object.fromEntries(Object.entries(perWindow).filter(([k, v]) => outputs.has(k) && k in scores && Array.isArray(v)
      && v.length === t.windows && v.every(x => finite(x) && x >= 0 && x <= 1)));
    if (Object.keys(windowScores).length) out.windowScores = windowScores;
  }
  const tail = t.tail;
  if (out.intervals && tail && typeof tail === 'object' && finite(tail.start) && finite(tail.end) && tail.start >= 0 && tail.end > tail.start
    && tail.end <= durationSeconds + 1e-6 && tail.end - tail.start <= TAGGER_WINDOW_SECONDS + 1e-6 && tail.scores && typeof tail.scores === 'object') {
    const kept = Object.fromEntries(Object.entries(tail.scores).filter(([k, v]) => outputs.has(k) && finite(v) && v >= 0 && v <= 1));
    if (Object.keys(kept).length) {
      out.tail = { start: tail.start, end: tail.end, scores: kept };
      if (!taggerTail(out, durationSeconds)) delete out.tail;
    }
  }
  return out;
}

export interface TaggerDisplay {
  tag: TaggerTag; shown: boolean; score: number;
  /** Repeated or newly audible evidence can strengthen a native result without removing it. */
  additive?: boolean;
  /** Set by the 'agree' rule: the tag shows only if the existing detectors show it as well (checked by the display). */
  needsAgreement?: boolean;
  /** Below the independent threshold: require one of these tested native estimates. */
  needsCorroboration?: string[];
  /** Hit type disputed within a family. Preserve existing support for parent tags only. */
  supportsFamily?: boolean;
}
/** Below the full-mix handoff, the keyboard heads check the tagger before they can display a sound. */
export function requiresKeyboardAgreement(tag: TaggerTag, durationSeconds: number): boolean {
  return tag.dimension === 'source' && (tag.label === 'piano' || tag.label === 'synthesizer')
    && tag.minSeconds !== undefined && durationSeconds > 0 && durationSeconds < tag.minSeconds - 1e-6;
}
/** Shared by the tagger and short-clip agreement checks below a tag's minimum duration. */
export function taggerCutoff(tag: TaggerTag, durationSeconds: number): number {
  return durationSeconds > 0 && durationSeconds <= SHORT_CLIP_MAX_SECONDS
    ? tag.oneShotThreshold ?? tag.threshold : tag.threshold;
}
/** `scoredWindows`: the scorer's window count, which picks the long-recording rule. The tail window adds coverage, never a
 * long rule: a 15 s clip stays a one-window clip for that choice, as the held-out scorer read it. */
function ruleScore(tag: TaggerTag, tagger: TaggerAnalysis, durationSeconds: number, scoredWindows = tagger.windows): { raw: number; threshold: number; agree: boolean; additive?: boolean } | undefined {
  const oneShot = durationSeconds > 0 && durationSeconds <= SHORT_CLIP_MAX_SECONDS;
  if (tag.oneShotOnly && !oneShot) return;
  const best = tagger.scores[tag.output];
  if (!finite(best) || best < 0 || best > 1) return;
  const after = tag.long?.afterSeconds;
  const pastStart = after === undefined || durationSeconds > after + 1e-6;
  if (after !== undefined && pastStart && tag.long?.rule === 'detectors') return;
  const repeat = tag.long?.rule === 'repeat' && pastStart;
  const boundedMax = (tag.long?.rule === 'max' || tag.long?.rule === 'agree') && tag.long.throughSeconds !== undefined && pastStart;
  const windows = tagger.windowScores?.[tag.output];
  if (repeat || boundedMax) {
    if (!finite(tag.long?.throughSeconds)) return;
    if (durationSeconds > tag.long.throughSeconds + 1e-6) {
      return repeat ? undefined : { raw: best, threshold: tag.threshold, agree: false };
    }
    if (scoredWindows < 2 || scoredWindows !== tagger.windows || scoredWindows !== taggerWindowStarts(durationSeconds).length) return;
    const intervals = taggerIntervals(tagger, durationSeconds);
    if (intervals.length !== scoredWindows || intervals.some(i => i.end - i.start < TAGGER_WINDOW_SECONDS - 1e-6)) return;
    if (!windows || windows.length !== scoredWindows || !windows.every(v => finite(v) && v >= 0 && v <= 1)
      || Math.abs(best - Math.max(...windows)) > 1e-6) return;
  }
  const long = scoredWindows > 1 && pastStart ? tag.long : undefined;
  if (!long || long.rule === 'max') {
    return { raw: best, threshold: long?.threshold ?? taggerCutoff(tag, durationSeconds), agree: false };
  }
  const threshold = long.threshold ?? tag.threshold;
  if (long.rule === 'detectors') return;
  if (long.rule === 'agree') return { raw: best, threshold, agree: true };
  if (!windows || windows.length !== tagger.windows || !windows.every(v => finite(v) && v >= 0 && v <= 1)) return;
  if (long.rule === 'mean') return { raw: windows.reduce((a, b) => a + b, 0) / windows.length, threshold, agree: false };
  // The k-th best score passes exactly when at least k windows pass. A repeat rule can only add evidence.
  const k = repeat ? 2 : Math.min(windows.length, Math.max(1, long.windows ?? 2));
  const raw = [...windows].sort((a, b) => b - a)[k - 1];
  if (repeat && raw < threshold) return;
  return { raw, threshold, agree: false, additive: repeat };
}
/** The analysis as one tag reads it: a `tail` tag sees the tail window as one more window. */
function taggerForTag(tagger: TaggerAnalysis, tag: TaggerTag, tail: TaggerAnalysis['tail']): TaggerAnalysis {
  const extra = tag.tail ? tail : undefined, s = extra?.scores[tag.output];
  const primary = tagger.scores[tag.output];
  if (!extra || !finite(s) || s < 0 || s > 1 || !tagger.intervals || !finite(primary) || primary < 0 || primary > 1) return tagger;
  const windows = tagger.windowScores?.[tag.output];
  return { ...tagger, windows: tagger.windows + 1, scores: { ...tagger.scores, [tag.output]: Math.max(primary, s) },
    ...(windows ? { windowScores: { ...tagger.windowScores, [tag.output]: [...windows, s] } } : {}),
    intervals: [...tagger.intervals, { start: extra.start, end: extra.end }] };
}
/** Only a complete, aligned overlap can establish a new sound. Check the
 * earlier windows as well as the stored peak so a missing score isn't silence. */
function decisionRule(tag: TaggerTag, tagger: TaggerAnalysis, tail: TaggerAnalysis['tail'], duration: number) {
  const ordinary = ruleScore(tag, taggerForTag(tagger, tag, tail), duration, tagger.windows);
  const threshold = tag.risingTailThreshold;
  if (!tail || threshold === undefined || (ordinary && ordinary.raw >= ordinary.threshold)) return ordinary;
  const previous = tagger.windowScores?.[tag.output], best = tagger.scores[tag.output], raw = tail.scores[tag.output];
  if (!previous || previous.length !== tagger.windows || !previous.every(s => finite(s) && s >= 0 && s <= 1)
    || best !== Math.max(...previous) || !finite(raw) || raw < threshold || raw > 1
    || raw < 10 * best || duration - tagger.windows * TAGGER_WINDOW_SECONDS < .6 - 1e-6) return ordinary;
  return { raw, threshold, agree: false, additive: true };
}
const sampleLength = (seconds: number) => seconds > 0 && seconds <= TAGGER_MAX_WINDOWS * TAGGER_WINDOW_SECONDS + 1e-6;
function corroborationForDuration(tag: TaggerTag, seconds: number) {
  if (!sampleLength(seconds) || (tag.corroboration?.oneShotOnly && seconds > SHORT_CLIP_MAX_SECONDS)) return;
  return tag.corroboration;
}
export function taggerPolicyForDuration(tag: TaggerTag, seconds: number): TaggerTag {
  if (tag.tentativeSoloOnOneShots && seconds > 0 && seconds <= SHORT_CLIP_MAX_SECONDS) {
    return { ...tag, trust: 'sole', tested: false };
  }
  if (tag.agreementThroughSeconds !== undefined && seconds > 0 && seconds <= tag.agreementThroughSeconds) {
    return { ...tag, trust: 'both' };
  }
  return tag;
}
/** Don't infer a conflict from maxima collected at different times. The
 * thresholds in cymbal_trial.py apply only to a single, fully heard hit. */
function dominantCrash(tag: TaggerTag, tagger: TaggerAnalysis, seconds: number): boolean {
  const veto = tag.oneShotCrashVeto;
  if (!veto || tag.output !== 'cat:hi-hat' || !(seconds > 0 && seconds <= SHORT_CLIP_MAX_SECONDS)
    || tagger.windows !== 1) return false;
  const [interval] = taggerIntervals(tagger, seconds);
  if (!interval || interval.start !== 0 || Math.abs(interval.end - seconds) > 1e-6) return false;
  for (const key of [tag.output, 'cat:crash cymbal', 'cat:cymbal']) {
    const score = tagger.scores[key];
    if (!finite(score) || score < 0 || score > 1) return false;
    if (tagger.windowScores) {
      const values = tagger.windowScores[key];
      if (values?.length !== 1 || values[0] !== score) return false;
    }
  }
  const crash = tagger.scores['cat:crash cymbal'];
  return crash >= veto.crash && crash > tagger.scores[tag.output] && tagger.scores['cat:cymbal'] >= veto.cymbal;
}
/** All current decisions, including those that need a second detector. A qualifying score starts at 0.5. */
export function taggerDecisions(tagger: TaggerAnalysis | undefined, durationSeconds: number): TaggerDisplay[] | undefined {
  if (!tagger || tagger.revision !== TAGGER_REVISION) return;
  const tail = taggerTail(tagger, durationSeconds);
  return TAGGER_POLICY.tags.filter(tag => !tag.minSeconds || (Number.isFinite(durationSeconds) && durationSeconds >= tag.minSeconds - 1e-6)).flatMap<TaggerDisplay>(base => {
    const tag = taggerPolicyForDuration(base, durationSeconds);
    const rule = decisionRule(tag, tagger, tail, durationSeconds);
    if (!rule) return [];
    const { raw, threshold } = rule;
    const backed = corroborationForDuration(tag, durationSeconds);
    const needsCorroboration = backed && raw < threshold && raw >= backed.minScore ? backed.by : undefined;
    const shown = raw >= threshold;
    // Both sounds support drums. Dispute only the specific hit and don't
    // create new parent evidence if this head previously abstained.
    if (dominantCrash(tag, tagger, durationSeconds)) {
      return [{ tag: { ...tag, trust: 'sole' as const }, shown: false, score: 0,
        supportsFamily: shown || !!needsCorroboration }];
    }
    // A supported detection below the normal cutoff gets the minimum likely score.
    const score = needsCorroboration ? 0.5 : !shown ? 0 : Math.min(1, Math.round((0.5 + 0.5 * (raw - threshold) / (1 - threshold)) * 1e4) / 1e4);
    return [{ tag, shown, score, ...(rule.additive ? { additive: true } : {}),
      ...(rule.agree || tag.trust === 'both' ? { needsAgreement: true } : {}),
      ...(needsCorroboration ? { needsCorroboration } : {}) }];
  });
}

export const isTaggerScores = (value: unknown): value is Record<string, number> => !!value && typeof value === 'object' && !Array.isArray(value)
  && TAGGER_POLICY.tags.every(tag => Object.hasOwn(value, tag.output))
  && Object.values(value).every(v => finite(v) && v >= 0 && v <= 1);
/** A tested tagger output scoring under this share of its own threshold counts as the audio clearly saying "not this".
 * A guess, not tuned: it only lets the audio overrule a file or folder name (filenameSoundFallback), never add a tag. */
export const TAGGER_CLEAR_NO = 0.1;
const GROUP_OF: Record<TaggerTag['dimension'], DjGroup> = { source: 'source', effect: 'production', character: 'character' };
function taggerCoversTarget(tag: TaggerTag, dimension: TaggerTag['dimension'], label: string): boolean {
  // Instrument hints can use an old catalog name even when the policy already
  // uses its surviving name (e.g. electric guitar and guitar).
  const target = mergedDjLabel(GROUP_OF[dimension], label);
  const candidates: { dimension: TaggerTag['dimension']; label: string }[] = [
    { dimension: tag.dimension, label: tag.label },
    ...tag.decides.map(l => ({ dimension: tag.dimension, label: l })),
    ...(tag.alsoDecides ?? []),
  ];
  for (const c of candidates) {
    if (c.dimension === dimension && c.label === label) return true;
    const merged = mergedDjLabel(GROUP_OF[c.dimension], c.label);
    if (merged.group === target.group && merged.label === target.label) return true;
  }
  return false;
}
/** True when a tested tagger tag that decides this label (or an alias/merged name for it) scored the recording under TAGGER_CLEAR_NO of its threshold. */
export function taggerClearlyAbsent(tagger: TaggerAnalysis | undefined, durationSeconds: number, dimension: TaggerTag['dimension'], label: string): boolean {
  if (!tagger || tagger.revision !== TAGGER_REVISION) return false;
  const tail = taggerTail(tagger, durationSeconds);
  return TAGGER_POLICY.tags.some(tag => {
    if (!taggerPolicyForDuration(tag, durationSeconds).tested || !taggerCoversTarget(tag, dimension, label)) return false;
    if (tag.minSeconds && !requiresKeyboardAgreement(tag, durationSeconds)
      && !(Number.isFinite(durationSeconds) && durationSeconds >= tag.minSeconds - 1e-6)) return false;
    const rule = decisionRule(tag, tagger, tail, durationSeconds);
    if (!rule || rule.agree) return false;
    // A weak score in the agreement band is inconclusive without its other
    // detector. Below that band the ordinary filename veto still applies.
    const backed = corroborationForDuration(tag, durationSeconds);
    if (backed && rule.raw >= backed.minScore) return false;
    return rule.raw < rule.threshold * TAGGER_CLEAR_NO;
  });
}
