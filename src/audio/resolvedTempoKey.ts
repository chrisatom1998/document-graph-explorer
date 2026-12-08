import type { DocNode } from '../model/types';
import { keyName, type MusicAnalysis } from './musicTypes';
import { musicNameHints } from './nameHints';
import { LOOP_MAX_SECONDS, ONE_SHOT_MAX_SECONDS, namedShape } from './clipShapeName';
import { SHORT_CLIP_MAX_SECONDS } from './shortClipModel';

type MusicalKey = Pick<NonNullable<MusicAnalysis['key']>, 'tonic' | 'mode'>;
// fileType is optional so callers holding only a name and an analysis still resolve; when present, only audio
// files are ever treated as one-shots (the same gate clipShape uses).
type TempoKeyNode = Pick<DocNode, 'path' | 'title' | 'audio'> & Partial<Pick<DocNode, 'fileType'>>;
interface ResolvedTempoKey {
  hints: ReturnType<typeof musicNameHints>;
  tempo: MusicAnalysis['tempo'];
  key: MusicAnalysis['key'];
  keyLabel: string | undefined;
}

// Graph nodes are immutable snapshots. Labels refresh every ~120 ms, so reuse
// the parsed name fields until a rename or new analysis replaces the node.
const resolvedCache = new WeakMap<TempoKeyNode, ResolvedTempoKey>();

/** Whether the clip lasts a whole number of 4/4 bars at this tempo. A 0.06 s slack (or 0.2% on long loops)
 * covers trimmed tails and a tempo rounded to 0.1 BPM. On Chris's Cymatics folder, with each pack's BPM from
 * the file name, this caught 184 of 186 loops and no one-shots (reports/dj-tag-review-2026-10-10). */
export function lastsWholeBars(seconds: number, bpm: number): boolean {
  if (!(seconds > 0) || !(bpm >= 40 && bpm <= 250)) return false;
  const bar = 240 / bpm, bars = Math.round(seconds / bar);
  return bars >= 1 && Math.abs(seconds - bars * bar) <= Math.max(0.06, 0.002 * seconds);
}

/** Loop or one-shot for an analysed clip of LOOP_MAX_SECONDS or less, from its name, its length and the tempo the
 * audio backs. The rules are documented on clipShape, which shares this with resolveTempoKey so the shape that hides
 * a one-shot's tempo on the library card is the same shape that drops it everywhere else. */
export function shapeFromTempo(named: 'loop' | 'one-shot' | undefined, seconds: number, tempo: MusicAnalysis['tempo']): 'loop' | 'one-shot' | undefined {
  const steady = tempo && tempo.confidence >= 0.5 ? [tempo.bpm, ...(tempo.alternatives ?? [])] : [];
  const wholeBars = steady.some(bpm => lastsWholeBars(seconds, bpm));
  if (seconds < ONE_SHOT_MAX_SECONDS) return named === 'loop' && wholeBars ? 'loop' : 'one-shot';
  if (named) return named;
  if (wholeBars) return 'loop';
  return seconds <= SHORT_CLIP_MAX_SECONDS ? 'one-shot' : undefined;
}

/** Longest loop, in 4/4 bars, whose length alone can back a BPM written in its name. */
const NAME_TEMPO_MAX_BARS = 32;

/** Same tempo, or half/double time, within max(3 BPM, 4%) — the tolerance the tempo links use. */
function sameOrHalfTempo(a: number, b: number): boolean {
  const low = Math.min(a, b), high = Math.max(a, b);
  return high - low <= Math.max(3, low * 0.04) || Math.abs(high - low * 2) <= Math.max(3, high * 0.04);
}

/** A BPM written in the name is a hint, not audio evidence. It is used only when the audio backs it up: the audio
 * tempo estimate agrees (same or half/double time), or the clip lasts a whole number of bars at that tempo (how
 * sample-pack loops are cut). A name can never invent a tempo for audio that has none — the live bug hunt's
 * renamed Für Elise ("..._140bpm.ogg", 160 s of rubato piano) got "140 BPM" from its name alone. */
export function nameTempoBacked(bpm: number, audio: MusicAnalysis | undefined): boolean {
  // Before analysis starts there is nothing to contradict the name yet; the tag still shows as from the name.
  if (!audio) return true;
  const estimate = audio.tempo;
  if (estimate && Number.isFinite(estimate.bpm) && estimate.confidence >= 0.5
    && [estimate.bpm, ...(estimate.alternatives ?? [])].some(b => sameOrHalfTempo(b, bpm))) return true;
  // Only loop-length clips: the whole-bars slack grows with length, so a long song lands on a bar boundary by chance
  // (over half the time beyond 2 minutes). 32 bars covers long sample loops.
  return audio.durationSeconds <= NAME_TEMPO_MAX_BARS * 240 / bpm && lastsWholeBars(audio.durationSeconds, bpm);
}

/** Same notes: the same key, or its relative major/minor (A minor and C major), which key detectors often swap. */
function sameKeyNotes(a: MusicalKey, b: MusicalKey): boolean {
  if (a.mode === b.mode) return a.tonic === b.tonic;
  const [major, minor] = a.mode === 'major' ? [a, b] : [b, a];
  return major.tonic === (minor.tonic + 3) % 12;
}

/** A key written in the name is a hint, not audio evidence, held to the same rule as a named BPM: it is used only when
 * the audio key estimate agrees (same key or its relative major/minor), or, on a clip too short or plain for a key,
 * the single detected pitch is the named key's root. Otherwise the audio key (or no key) is shown. */
export function nameKeyBacked(key: MusicalKey, audio: MusicAnalysis | undefined): boolean {
  // Before analysis, or while only the quick preview exists without a key, there is nothing to contradict the name yet.
  if (!audio || (audio.stage === 'preview' && !audio.key)) return true;
  if (audio.key) return sameKeyNotes(key, audio.key);
  return !!audio.detectedPitch && audio.detectedPitch.pitchClass === key.tonic;
}

/** Resolve each field from the file name, nearest tagged folder, then audio.
 * Keep name provenance separate and leave the recorded estimates untouched. */
export function resolveTempoKey(node: TempoKeyNode): ResolvedTempoKey {
  const cached = resolvedCache.get(node);
  if (cached) return cached;
  const raw = musicNameHints(node);
  // A BPM or key in the name is only used when the audio backs it up (nameTempoBacked, nameKeyBacked); otherwise it is
  // dropped here, so no headline tag, sidebar line, link, export or loop check can show a tempo or key the audio never had.
  const seconds = node.audio?.durationSeconds ?? 0;
  // A single hit has no tempo. Under 2 s a BPM is kept only for a clip named as a loop that lasts whole bars at the
  // name's tempo (a one-bar loop); the audio estimate on such a short clip is never used.
  const oneShotLength = Number.isFinite(seconds) && seconds > 0 && seconds < ONE_SHOT_MAX_SECONDS;
  const keepName = raw.tempo && (oneShotLength
    ? namedShape(node) === 'loop' && lastsWholeBars(seconds, raw.tempo.value)
    : nameTempoBacked(raw.tempo.value, node.audio));
  const keepKey = raw.key && nameKeyBacked(raw.key.value, node.audio);
  const backedTempo = raw.tempo && keepName ? { bpm: raw.tempo.value, confidence: 0.65 } : oneShotLength ? undefined : node.audio?.tempo;
  // A one-shot has no tempo whatever its length: a clip named one-shot (up to 60 s), or an unnamed clip of up to
  // 2.25 s that does not last whole bars. Dropping it here, not only on the library card, keeps it out of exports,
  // mix suggestions, tempo links, the Copilot, the side panel and the BPM filter too.
  const named = namedShape(node);
  const oneShot = (node.fileType === undefined || node.fileType === 'audio')
    && (!node.audio || !Number.isFinite(seconds) || seconds <= 0
      ? named === 'one-shot'
      : seconds <= LOOP_MAX_SECONDS && shapeFromTempo(named, seconds, backedTempo) === 'one-shot');
  const hints = { ...raw, ...(raw.tempo && (!keepName || oneShot) ? { tempo: undefined } : {}), ...(raw.key && !keepKey ? { key: undefined } : {}) };
  const tempo = oneShot ? undefined : backedTempo;
  const key = hints.key ? { ...hints.key.value, strength: 0.65 } : node.audio?.key;
  const resolved = {
    hints,
    tempo: tempo && Number.isFinite(tempo.bpm) ? tempo : undefined,
    key,
    keyLabel: hints.key?.displayName ?? (key ? keyName(key) : undefined),
  };
  resolvedCache.set(node, resolved);
  return resolved;
}

/** The tempo the audio itself measured, for callers that present it as measured ("Measured tempo: …") or score it
 * as audio evidence. resolveTempoKey().tempo may instead be a BPM written in the file name (kept before analysis, or
 * when the clip merely lasts whole bars at it), which is a hint and never a measurement. The resolver's suppression
 * still applies: a one-shot has no tempo, and the estimate on a clip under 2 s is never used. */
export function measuredTempo(node: TempoKeyNode): MusicAnalysis['tempo'] {
  const estimate = node.audio?.tempo, seconds = node.audio?.durationSeconds ?? 0;
  if (!estimate || !Number.isFinite(estimate.bpm) || (seconds > 0 && seconds < ONE_SHOT_MAX_SECONDS)) return undefined;
  return resolveTempoKey(node).tempo ? estimate : undefined;
}

const NATURAL_PITCH: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** Saved filters and name tags may spell the same key with sharps or flats. */
export function matchesKeyName(key: MusicalKey | undefined, label: string): boolean {
  if (!key) return false;
  const match = /^([a-g])([#b♯♭]?)\s+(major|minor)$/i.exec(label.trim());
  if (!match) return false;
  const accidental = match[2];
  const offset = accidental === '#' || accidental === '♯' ? 1 : accidental ? -1 : 0;
  const tonic = (NATURAL_PITCH[match[1].toUpperCase()] + offset + 12) % 12;
  return key.tonic === tonic && key.mode === match[3].toLowerCase();
}
