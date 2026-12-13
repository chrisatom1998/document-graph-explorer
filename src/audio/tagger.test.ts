import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { confidentSoundSummary, isReliableSound } from './confidentSoundSummary';
import { sanitizeMusicAnalysis, type MusicAnalysis } from './musicTypes';
import { dimensionLabels } from './recognition';
import { canonicalDjLabel } from './djTags';
import { TAGGER_MAYBE_SCORE, TAGGER_POLICY, TAGGER_REVISION, TAGGER_SCORE, TAGGER_UNAVAILABLE, TaggerEvidence, isTaggerScores, sanitizeTaggerAnalysis, taggerClearlyAbsent, taggerDecisions, taggerTailStart, taggerWindowStarts, type TaggerTag } from './tagger';

const threshold = (output: string) => TAGGER_POLICY.tags.find(t => t.output === output)!.threshold;
const track = (seconds: number, scores: Record<string, number>, djTags: NonNullable<MusicAnalysis['soundProfile']>['djTags'] = []): MusicAnalysis => ({
  version: 2, durationSeconds: seconds, analyzedSeconds: Math.min(seconds, 60), instruments: [], notes: [],
  soundProfile: { version: 1, character: [], roles: [], models: [], disagreement: false, djTags },
  tagger: { revision: TAGGER_REVISION, windows: 1, scores },
});

describe('trained tagger policy', () => {
  it('names outputs of the pinned model and labels the app can show', () => {
    const model = JSON.parse(readFileSync('public/tagger-model/model.json', 'utf8')) as { classes: string[]; sha256: Record<string, string> };
    const manifest = JSON.parse(readFileSync('public/tagger-model/manifest.json', 'utf8')) as { sha256: Record<string, string> };
    expect(model.sha256['model.onnx']).toBe(TAGGER_POLICY.modelSha256);
    expect(manifest.sha256['model.onnx']).toBe(TAGGER_POLICY.modelSha256);
    for (const tag of TAGGER_POLICY.tags) {
      expect(model.classes).toContain(tag.output);
      expect(tag.threshold).toBeGreaterThan(0); expect(tag.threshold).toBeLessThan(1);
      expect(tag.decides[0]).toBe(tag.label);
      const supported = dimensionLabels[tag.dimension].includes(tag.label) || (tag.dimension === 'effect' && !!canonicalDjLabel('production', tag.label));
      expect(supported, tag.label).toBe(true);
      if (tag.oneShotThreshold !== undefined) {
        expect(tag.oneShotThreshold).toBeGreaterThan(0);
        expect(tag.oneShotThreshold).toBeLessThan(1);
        expect(tag.oneShotThreshold).not.toBe(tag.threshold);
        const evidence = { revision: TAGGER_REVISION, windows: 1, scores: { [tag.output]: tag.oneShotThreshold } };
        expect(taggerDecisions(evidence, 2.25)).toMatchObject([{ shown: true, score: .5 }]);
        const middle = (tag.oneShotThreshold + tag.threshold) / 2;
        evidence.scores[tag.output] = middle;
        expect(taggerDecisions(evidence, 2.25)?.[0].shown).toBe(middle > tag.oneShotThreshold);
        expect(taggerDecisions(evidence, 2.251)?.[0].shown).toBe(middle > tag.threshold);
      }
      if (tag.oneShotOnly) {
        const evidence = { revision: TAGGER_REVISION, windows: 1, scores: { [tag.output]: 1 } };
        expect(taggerDecisions(evidence, 2.25)).toMatchObject([{ shown: true }]);
        for (const seconds of [2.251, 9, 60, 180, 0, NaN]) expect(taggerDecisions(evidence, seconds)).toEqual([]);
      }
      if (tag.risingTailThreshold !== undefined) {
        expect(tag.risingTailThreshold).toBeGreaterThan(0);
        expect(tag.risingTailThreshold).toBeLessThan(tag.threshold);
      }
      if (tag.agreementThroughSeconds !== undefined) {
        expect([2.25, 30, 60]).toContain(tag.agreementThroughSeconds);
        expect(tag.trust).not.toBe('both');
      }
      if (tag.corroboration) {
        expect(tag.corroboration.minScore).toBeGreaterThan(0);
        expect(tag.corroboration.minScore).toBeLessThan(tag.threshold);
        expect(tag.corroboration.by.length).toBeGreaterThan(0);
        expect(new Set(tag.corroboration.by).size).toBe(tag.corroboration.by.length);
        for (const key of tag.corroboration.by) expect(key).toMatch(/^(source|effect|character):.+/);
      }
      if (tag.long?.rule === 'repeat') {
        expect(tag.long.afterSeconds).toBe(30);
        expect(tag.long.throughSeconds).toBe(60);
        // Two independent windows must support the tag, even when the threshold
        // validated on loops is lower than the single-window cutoff.
        expect(tag.long.threshold).toBeGreaterThan(0);
        expect(tag.long.threshold).toBeLessThan(1);
      }
    }
  });
  it('keeps the existing detectors for cello', () => {
    const decided = new Set(TAGGER_POLICY.tags.flatMap(t => t.decides));
    expect(decided.has('cello')).toBe(false);
    expect(TAGGER_POLICY.tags.filter(t => t.dimension === 'source').map(t => t.output).sort()).toEqual([
      'bass', 'cat:animal sound', 'cat:bass guitar', 'cat:bassoon', 'cat:bell', 'cat:clarinet', 'cat:cymbal', 'cat:drums',
      'cat:electric piano', 'cat:environmental sound', 'cat:flute', 'cat:foley', 'cat:glockenspiel', 'cat:gong', 'cat:guitar',
      'cat:harp', 'cat:horn', 'cat:mallet instrument', 'cat:marimba', 'cat:organ', 'cat:percussion', 'cat:strings', 'cat:turntable',
      'cat:vibraphone', 'cat:violin / fiddle', 'cat:voice', 'cat:whistle', 'piano', 'saxophone', 'synthesizer', 'trumpet',
    ]);
  });
});

describe('trained tagger windows and storage', () => {
  it('only reuses cached inference with every policy output present and valid', () => {
    const scores = Object.fromEntries(TAGGER_POLICY.tags.map(tag => [tag.output, .5]));
    expect(isTaggerScores(scores)).toBe(true);
    expect(isTaggerScores({ 'cat:drums': .5 })).toBe(false);
    for (const value of [undefined, NaN, Infinity, -.01, 1.01]) {
      expect(isTaggerScores({ ...scores, 'cat:drums': value })).toBe(false);
    }
  });
  it.each([[0, []], [3, [0]], [10, [0]], [19.9, [0]], [20, [0, 10]], [35, [0, 10, 20]], [40, [5, 15, 25]], [200, [85, 95, 105]]] as const)(
    'cuts a %s s recording at %j', (seconds, starts) => { expect(taggerWindowStarts(seconds)).toEqual(starts); });
  it('keeps each output\'s best window and only policy outputs', () => {
    const e = new TaggerEvidence();
    expect(e.results()).toBeUndefined();
    e.add({ 'cat:drums': .2, piano: .9, 'cat:dog': .9 }); e.add({ 'cat:drums': .7, piano: .1 });
    expect(e.results()).toEqual({ revision: TAGGER_REVISION, windows: 2, scores: { 'cat:drums': .7, piano: .9 }, windowScores: { 'cat:drums': [.2, .7], piano: [.9, .1] } });
  });
  it('leaves outputs with missing or invalid windows to the other detectors', () => {
    const e = new TaggerEvidence();
    e.add({ 'cat:drums': .8, piano: .6, guitar: NaN, trumpet: .7 });
    e.add({ 'cat:drums': .7, guitar: .9, trumpet: Infinity });
    const result = e.results()!;
    expect(result.scores).toEqual({ 'cat:drums': .8 });
    expect(result.windowScores).toEqual({ 'cat:drums': [.8, .7] });
    expect(taggerDecisions(result, 10)!.map(d => d.tag.output)).toEqual(['cat:drums']);
  });
  it('applies thresholds before rounding for display', () => {
    const t = threshold('cat:drums');
    for (const score of [t - .00001, t, t + .00001]) {
      const e = new TaggerEvidence();
      e.add({ 'cat:drums': score });
      const result = e.results()!;
      expect(result.scores['cat:drums']).toBe(score);
      expect(taggerDecisions(result, 10)!.find(d => d.tag.output === 'cat:drums')!.shown).toBe(score >= t);
    }
  });
  it('sanitizes stored results', () => {
    expect(sanitizeTaggerAnalysis({ revision: 'x', windows: 2, scores: { 'cat:drums': .5, 'cat:dog': .5, piano: 2, guitar: NaN } })).toEqual({ revision: 'x', windows: 2, scores: { 'cat:drums': .5 } });
    for (const bad of [undefined, null, 'x', { revision: '', windows: 1, scores: {} }, { revision: 'x', windows: 0, scores: {} }, { revision: 'x', windows: 4, scores: {} }, { revision: 'x', windows: 1, scores: [] }])
      expect(sanitizeTaggerAnalysis(bad)).toBeUndefined();
    expect(sanitizeTaggerAnalysis({ revision: 'x', windows: 2, scores: { 'cat:drums': .5, piano: .4 }, windowScores: { 'cat:drums': [.5, .1], piano: [.4], guitar: [.1, .1] } }))
      .toEqual({ revision: 'x', windows: 2, scores: { 'cat:drums': .5, piano: .4 }, windowScores: { 'cat:drums': [.5, .1] } });
    const saved = sanitizeMusicAnalysis({ ...track(30, { 'cat:drums': .9 }), tagger: { revision: TAGGER_REVISION, windows: 3, scores: { 'cat:drums': .9 } } });
    expect(saved?.tagger).toEqual({ revision: TAGGER_REVISION, windows: 3, scores: { 'cat:drums': .9 } });
  });
  it('maps each threshold to the 0.5 likely cutoff and ignores other revisions', () => {
    const t = threshold('cat:drums');
    const at = taggerDecisions({ revision: TAGGER_REVISION, windows: 1, scores: { 'cat:drums': t } }, 30)!.find(d => d.tag.output === 'cat:drums')!;
    expect(at).toMatchObject({ shown: true, score: .5 });
    expect(taggerDecisions({ revision: TAGGER_REVISION, windows: 1, scores: { 'cat:drums': 1 } }, 30)!.find(d => d.tag.output === 'cat:drums')!.score).toBe(1);
    expect(taggerDecisions({ revision: TAGGER_REVISION, windows: 1, scores: { 'cat:drums': t - 1e-3 } }, 30)!.find(d => d.tag.output === 'cat:drums')!.shown).toBe(false);
    expect(taggerDecisions({ revision: 'older', windows: 1, scores: { 'cat:drums': 1 } }, 30)).toBeUndefined();
  });
});

describe('trained tagger tail window', () => {
  it('adds one window ending at the end of a 10-30 s clip that whole windows leave unheard', () => {
    expect([5, 10, 15, 20, 25, 30, 47].map(taggerTailStart)).toEqual([undefined, undefined, 5, undefined, 15, undefined, undefined]);
  });
  it('never treats a partial result as a complete decision because its extra window succeeded', () => {
    const e = new TaggerEvidence();
    e.add({ 'cat:drums': NaN }, { start: 0, end: 10 });
    e.addTail({ 'cat:drums': .99 }, { start: 5, end: 15 });
    expect(taggerDecisions(e.results(), 15)).toEqual([]);
  });
  it('a tail tag reads the tail window on a 15 s clip (drums)', () => {
    const drums = TAGGER_POLICY.tags.find(t => t.output === 'cat:drums')!;
    expect(drums.tail).toBe(true);
    const e = new TaggerEvidence();
    e.add({ 'cat:drums': .1 }, { start: 0, end: 10 }); e.addTail({ 'cat:drums': drums.threshold, trumpet: .99 }, { start: 5, end: 15 });
    const t = e.results()!;
    expect(t.tail?.scores).toEqual({ 'cat:drums': drums.threshold });
    expect(sanitizeTaggerAnalysis(JSON.parse(JSON.stringify(t)), 15)).toEqual(t);
    expect(taggerDecisions(t, 15)!.find(d => d.tag.output === 'cat:drums')!.shown).toBe(true);
  });
  it('can add an instrument first heard at the end without suppressing native evidence', () => {
    const output = 'cat:flute';
    const cutoff = TAGGER_POLICY.tags.find(t => t.output === output)!.risingTailThreshold!;
    const clip = (earlier: number, last: number, seconds = 25) => {
      const e = new TaggerEvidence();
      e.add({ [output]: earlier }, { start: 0, end: 10 });
      e.add({ [output]: .001 }, { start: 10, end: 20 });
      e.addTail({ [output]: last }, { start: seconds - 10, end: seconds });
      return e.results()!;
    };
    const ok = clip(.001, cutoff);
    expect(taggerDecisions(sanitizeTaggerAnalysis(ok, 25), 25)).toMatchObject([{ shown: true, additive: true }]);
    const a = track(25, {});
    a.tagger = ok;
    a.instruments = [{ label: 'flute', score: .94, windowEvidence: { windows: [{ start: 15, end: 25, score: .94 }], complete: true } }];
    expect(confidentSoundSummary(a).find(s => s.label === 'flute')?.scores).toEqual(expect.arrayContaining([expect.objectContaining({ score: .94 })]));
    for (const t of [clip(.001, cutoff - .001), clip(cutoff / 9, cutoff), { ...ok, windowScores: undefined },
      { ...ok, windowScores: { [output]: [.1, .001] } }, { ...ok, windowScores: { [output]: [.001] } }]) {
      expect(taggerDecisions(t, 25)?.some(d => d.shown)).toBe(false);
    }
    expect(taggerDecisions(clip(.001, cutoff, 20.5), 20.5)?.some(d => d.shown)).toBe(false);
  });
  it.each([[1, 0, 1], [15, 0, 10], [15, 6, 15], [25, 15, 25]])(
    'ignores an extra window on %s s audio with the wrong interval or incomplete coverage', (duration, start, end) => {
      const primary = { revision: TAGGER_REVISION, windows: 1, scores: { 'cat:drums': .01 },
        intervals: [{ start: 0, end: Math.min(10, duration) }] };
      const saved = { ...primary, tail: { start, end, scores: { 'cat:drums': .99 } } };
      expect(sanitizeTaggerAnalysis(saved, duration)).toEqual(primary);
      expect(taggerDecisions(saved, duration)).toEqual(taggerDecisions(primary, duration));
    });
  it('respects the long handoff even on a partial saved song', () => {
    const tagger = { revision: TAGGER_REVISION, windows: 1, scores: { 'cat:spoken phrase': 1 } };
    expect(taggerDecisions(tagger, 120)).toEqual([]);
  });
});

describe('song decisions frozen at 0470ead', () => {
  // Every other output defers to native detectors on a complete full scan.
  const cutoffs: Record<string, number> = {
    'cat:drums': .3, trumpet: .9486, synthesizer: .5495, 'cat:percussive': .7246,
    'cat:swelling': .4624, 'cat:wobbling': .5222, 'cat:falling': .8101, 'cat:pulsing': .6477,
    'cat:bright': .7245, 'cat:dark': .6312, 'cat:distorted': .4491, 'cat:reverse effect': .647,
    'cat:bird ambience': .1277, 'cat:rain ambience': .4504, 'cat:vocal breath': .2375,
  };
  const tentative = ['cat:falling', 'cat:dark', 'cat:distorted', 'cat:bird ambience', 'cat:vocal breath'];
  it.each([60.01, 75, 210])('keeps the same outputs, cutoffs, agreement and confidence at %s s', seconds => {
    for (const delta of [-.001, 0, .001]) {
      const evidence = new TaggerEvidence();
      const scores = Object.fromEntries(TAGGER_POLICY.tags.map(t =>
        [t.output, t.output in cutoffs ? cutoffs[t.output] + delta : 1]));
      for (const start of taggerWindowStarts(seconds)) evidence.add(scores, { start, end: start + 10 });
      const decisions = taggerDecisions(evidence.results(), seconds)!;
      expect(decisions.map(d => d.tag.output).sort()).toEqual(Object.keys(cutoffs).sort());
      for (const d of decisions) {
        const output = d.tag.output;
        expect(d.shown, output).toBe(delta >= 0);
        expect(d.tag.tested, output).toBe(!tentative.includes(output));
        expect(!!d.needsAgreement, output).toBe(output === 'cat:drums');
        expect(d.tag.trust, output).toBe(output === 'cat:drums' ? 'both' : output === 'cat:rain ambience' ? 'sole' : undefined);
        expect(d.needsCorroboration, output).toBeUndefined();
        expect(d.additive, output).toBeUndefined();
      }
    }
  });
});

describe('trained tagger display', () => {
  it('uses tentative rain evidence only when the second detector is ineligible on one-shots', () => {
    const rain = 'rain ambience', key = 'cat:' + rain;
    const display = (seconds: number, score: number) => confidentSoundSummary(track(seconds, { [key]: score }));
    expect(TAGGER_POLICY.tags.filter(t => t.tentativeSoloOnOneShots).map(t => t.label)).toEqual([rain]);
    for (const seconds of [.5, 2.25]) {
      expect(display(seconds, .45039)).toEqual([]);
      for (const score of [.4504, .999]) {
        const summary = display(seconds, score);
        expect(summary.find(s => s.label === rain)).toMatchObject({ maybe: true, scores: [{ model: TAGGER_MAYBE_SCORE }] });
        expect(summary.filter(isReliableSound)).toEqual([]);
      }
      expect(taggerClearlyAbsent(track(seconds, { [key]: 0 }).tagger, seconds, 'effect', rain)).toBe(false);
      expect(confidentSoundSummary(track(seconds, { 'cat:water ambience': 1 }))).toEqual([]);
    }
    for (const seconds of [2.25 + 1 / 48_000, 5, 10, 30]) {
      expect(display(seconds, .999)).toEqual([]);
      expect(taggerClearlyAbsent(track(seconds, { [key]: 0 }).tagger, seconds, 'effect', rain)).toBe(true);
    }
    const backed = track(5, { [key]: .95 }, [{ group: 'production', label: rain, model: 'Trained head', score: .95 }]);
    expect(confidentSoundSummary(backed).filter(isReliableSound).map(s => s.label)).toContain(rain);
  });

  const sources = (a: MusicAnalysis) => confidentSoundSummary(a).filter(s => s.dimension === 'source').map(s => s.label).sort();
  it('decides its instruments on recordings of at least 10 s, replacing other models', () => {
    // CLAP-head drums and piano, Jamendo-style guitar: the tagger keeps drums (its own score) and drops piano and guitar.
    const a = track(10, { 'cat:drums': .99, piano: .01, 'cat:guitar': .01, bass: threshold('bass') + .01 }, [
      { group: 'source', label: 'drums', score: .9, model: 'Trained head' }, { group: 'source', label: 'piano', score: .9, model: 'Trained head' },
      { group: 'source', label: 'guitar', score: .9, model: 'Trained head' }, { group: 'source', label: 'synthesizer', score: .9, model: 'Trained head' }]);
    const shown = confidentSoundSummary(a);
    expect(sources(a)).toEqual(['bass', 'drums', 'synthesizer']);
    expect(shown.find(s => s.label === 'drums')).toMatchObject({ scores: [{ model: TAGGER_SCORE }], tier: 'likely' });
    expect(shown.find(s => s.label === 'synthesizer')!.scores).toEqual([{ model: 'Trained head score', score: .9 }]);
    // Bass is below 0.70 held out: still shown, marked as a maybe tag with its provenance.
    expect(shown.find(s => s.label === 'bass')).toMatchObject({ maybe: true, scores: [{ model: TAGGER_MAYBE_SCORE }] });
  });
  it('leaves instruments to the other detectors on clips shorter than 10 s', () => {
    expect(sources(track(8, { piano: .01, saxophone: .99 }, [{ group: 'source', label: 'saxophone', score: .9, model: 'Trained head' }]))).toEqual(['saxophone']);
  });
  it('needs the tagger for drums at every length (Chris, 2026-11-12: "tagger only")', () => {
    // FSD50K dev-val practice: the CLAP drums head, percussion-head carry-over and the kit-tag umbrella fired on claps,
    // knocks and glass (P .10). With the tagger's cat:drums required (trust 'both': the tagger and one existing detector
    // agree), P .75 R .85 (reports/drums-precision-2026-11-10).
    const head = [{ group: 'source' as const, label: 'drums', score: .99, model: 'Trained head' as const }];
    for (const seconds of [2, 2.25, 2.251, 8, 10, 25]) {
      const cutoff = seconds <= 2.25 ? .9 : threshold('cat:drums');
      expect(sources(track(seconds, { 'cat:drums': cutoff - 1e-3 }, head)), `${seconds} s`).toEqual([]);
      expect(sources(track(seconds, { 'cat:drums': cutoff }, head)), `${seconds} s`).toEqual(['drums']);
      expect(sources(track(seconds, { 'cat:drums': .99 })), `${seconds} s`).toEqual([]);
    }
    const kick = [{ group: 'production' as const, label: 'kick', score: .99, model: 'Trained head' as const }];
    expect(confidentSoundSummary(track(4, { 'cat:drums': .01 }, kick)).map(s => s.label)).not.toContain('drums');
    const min = TAGGER_POLICY.tags.find(t => t.output === 'cat:drums')!.corroboration!.minScore;
    expect(sources(track(1, { 'cat:drums': min, 'cat:kick': .99 }, kick))).toEqual(['drums']);
    expect(sources(track(1, { 'cat:drums': min, 'cat:kick': .01 }, kick))).toEqual([]);
    expect(sources(track(1, { 'cat:drums': min - .001, 'cat:kick': .99 }, kick))).toEqual([]);
    expect(sources(track(1, { 'cat:drums': min, 'cat:kick': .99 }, head))).toEqual([]);
  });
  it('allows a reliable, independently backed hit to support weak drums without propagating a guess', () => {
    const drum = TAGGER_POLICY.tags.find(t => t.output === 'cat:drums')!.corroboration!.minScore;
    const snare = TAGGER_POLICY.tags.find(t => t.output === 'cat:snare')!.corroboration!.minScore;
    const shot = (s: number, model: 'Trained head' | 'Trained head (maybe)') => track(1,
      { 'cat:drums': drum, 'cat:snare': s }, [{ group: 'production', label: 'snare', score: .97, model }]);
    expect(sources(shot(snare, 'Trained head'))).toContain('drums');
    expect(sources(shot(snare - .001, 'Trained head'))).not.toContain('drums');
    expect(sources(shot(snare, 'Trained head (maybe)'))).not.toContain('drums');
  });
  it('hides the CLAP piano head on a short clip unless the tagger piano score clears its cutoff', () => {
    const head = [{ group: 'source' as const, label: 'piano', score: .9, model: 'Trained head' as const }];
    expect(sources(track(4, { piano: threshold('piano') - 1e-4 }, head))).toEqual([]);
    expect(sources(track(4, { piano: threshold('piano') }, head))).toEqual(['piano']);
    // Also guard isolated notes. A listener confirmation is never removed.
    expect(sources(track(2, { piano: 0 }, head))).toEqual([]);
    expect(sources(track(2.25, { piano: threshold('piano') }, head))).toEqual(['piano']);
    expect(sources(track(1, {}, head))).toEqual([]);
    expect(sources(track(10, { piano: threshold('piano') }, head))).toEqual(['piano']);
    const confirmed = track(4, { piano: 0 }, head);
    confirmed.confirmedInstruments = ['piano'];
    expect(sources(confirmed)).toEqual(['piano']);
    const older = track(4, { piano: 0 }, head);
    older.tagger = { revision: 'older', windows: 1, scores: { piano: 0 } };
    expect(sources(older)).toEqual(['piano']);
    // Only the trained head's piano is vetoed: tested piano evidence from another model (here the baseline
    // fallback) keeps its own rules.
    const fallback = [{ group: 'source' as const, label: 'piano', score: .9, model: 'Baseline fallback score' as 'Trained head' }];
    expect(sources(track(4, { piano: 0 }, fallback))).toEqual(['piano']);
    expect(sources(track(4, { piano: 0 }, [...head, ...fallback]))).toEqual(['piano']);
    // An untested model that also scored piano does not shield the head's piano from the veto.
    const ast = [{ group: 'source' as const, label: 'piano', score: .9, model: 'AudioSet AST' as 'Trained head' }];
    expect(sources(track(4, { piano: 0 }, [...head, ...ast]))).toEqual([]);
  });
  it('hides the CLAP synthesizer head under 10 s, one-shots included, unless the tagger synthesizer score clears its cutoff', () => {
    const head = [{ group: 'source' as const, label: 'synthesizer', score: .9, model: 'Trained head' as const }];
    expect(sources(track(3, { synthesizer: threshold('synthesizer') - 1e-4 }, head))).toEqual([]);
    expect(sources(track(2, { synthesizer: 0 }, head))).toEqual([]);
    expect(sources(track(3, { synthesizer: threshold('synthesizer') }, head))).toEqual(['synthesizer']);
    // A high score from the tagger alone was often a false alarm on field recordings.
    expect(sources(track(10, { synthesizer: .99 }))).toEqual([]);
    expect(sources(track(10, { synthesizer: threshold('synthesizer') }, head))).toEqual(['synthesizer']);
    const confirmed = track(3, { synthesizer: 0 }, head);
    confirmed.confirmedInstruments = ['synthesizer'];
    expect(sources(confirmed)).toEqual(['synthesizer']);
    const older = track(3, { synthesizer: 0 }, head);
    older.tagger = { revision: 'older', windows: 1, scores: { synthesizer: 0 } };
    expect(sources(older)).toEqual(['synthesizer']);
    // Only the new one-shot path requires a valid, present result. A missing tagger must not create a new label.
    expect(sources(track(2.25, { synthesizer: threshold('synthesizer') }, head))).toEqual(['synthesizer']);
    expect(sources(track(2.25, {}, head))).toEqual([]);
    expect(sources(track(2, { synthesizer: NaN }, head))).toEqual([]);
    expect(sources({ ...older, durationSeconds: 2 })).toEqual([]);
    expect(sources({ ...older, durationSeconds: 2, confirmedInstruments: ['synthesizer'] })).toEqual(['synthesizer']);
    // A positive for one keyboard does not corroborate the other.
    const both = [...head, { ...head[0], label: 'piano' }];
    expect(sources(track(2, { piano: .98, synthesizer: 0 }, both))).toEqual(['piano']);
    expect(sources(track(2, { piano: 0, synthesizer: .98 }, both))).toEqual(['synthesizer']);
  });
  it.each(['bassoon', 'clarinet', 'mallet instrument'])('requires both detectors for a new %s one-shot', label => {
    const head = [{ group: 'source' as const, label, score: .98, model: 'Trained head' as const }];
    const note = track(2.25, { ['cat:' + label]: .99 }, head);
    expect(sources(note)).toEqual([label]);
    expect(sources(track(2.25, { ['cat:' + label]: .99 }))).toEqual([]);
    expect(sources(track(2.25, { ['cat:' + label]: 0 }, head))).toEqual([]);
    expect(sources(track(2.25, {}, head))).toEqual([]);
    expect(sources({ ...note, tagger: undefined })).toEqual([]);
    expect(sources({ ...note, tagger: undefined, confirmedInstruments: [label] })).toEqual([label]);
    expect(sources({ ...note, tagger: undefined, durationSeconds: 4 })).toEqual([label]);
  });
  it('accepts a weaker string one-shot only with an independent, reliable strings detector', () => {
    const tag = TAGGER_POLICY.tags.find(t => t.output === 'cat:strings')!;
    const min = tag.corroboration!.minScore;
    const head = { group: 'source' as const, label: 'strings', score: .96, model: 'Trained head' as const };
    expect(sources(track(1, { 'cat:strings': min }))).toEqual([]);
    expect(sources(track(1, { 'cat:strings': min }, [head]))).toEqual(['strings']);
    expect(sources(track(1, { 'cat:strings': min - .001 }, [head]))).toEqual([]);
    expect(sources(track(1, { 'cat:strings': min }, [{ ...head, model: 'Trained head (maybe)' }]))).toEqual([]);
    expect(sources(track(1, { 'cat:strings': tag.threshold }))).toEqual(['strings']);
    expect(sources(track(3, { 'cat:strings': 0 }, [head]))).toEqual(['strings']);
  });
  it('shows foley as tentative with a strong score or independent evidence and keeps corrections', () => {
    const knock = { group: 'production' as const, label: 'knock', score: .94, model: 'Trained head' as const };
    for (const seconds of [1, 4, 10, 30]) {
      const weak = { 'cat:foley': .15 };
      expect(sources(track(seconds, { 'cat:foley': .599 }))).not.toContain('foley');
      expect(sources(track(seconds, { 'cat:foley': .149 }, [knock]))).not.toContain('foley');
      for (const clip of [track(seconds, { 'cat:foley': .6 }), track(seconds, weak, [knock])]) {
        expect(confidentSoundSummary(clip).find(s => s.label === 'foley')).toMatchObject({
          maybe: true, scores: [{ model: TAGGER_MAYBE_SCORE }],
        });
      }
      expect(sources(track(seconds, weak, [{ ...knock, label: 'snare' }]))).not.toContain('foley');
      expect(sources(track(seconds, weak, [{ ...knock, model: 'Music CLAP' }]))).not.toContain('foley');
      expect(sources(track(seconds, weak, [{ ...knock, score: .43 }]))).not.toContain('foley');
      expect(sources({ ...track(seconds, weak), confirmedDjTags: { source: [], production: ['knock'], character: [] } })).not.toContain('foley');
      expect(sources({ ...track(seconds, { 'cat:foley': 0 }), confirmedInstruments: ['foley'] })).toContain('foley');
    }
  });
  it('keeps spoken phrases with the native detector even when an old tagger result disagrees', () => {
    const head = [{ group: 'production' as const, label: 'spoken phrase', score: .99, model: 'Trained head' as const }];
    for (const seconds of [1, 4, 10, 30, 180]) {
      const phrase = (clip: MusicAnalysis) => confidentSoundSummary(clip).find(s => s.label === 'spoken phrase');
      expect(phrase(track(seconds, { 'cat:spoken phrase': 1 }))).toBeUndefined();
      expect(phrase(track(seconds, { 'cat:spoken phrase': 0 }, head))).toMatchObject({
        dimension: 'effect', scores: [{ model: 'Trained head score' }],
      });
    }
  });
  it('decides its sound-type and effect tags at any length, and leaves other tags alone', () => {
    const a = track(4, { 'cat:percussive': .99, 'cat:dark': .01 }, [
      { group: 'character', label: 'dark', score: .9, model: 'Trained head' }, { group: 'character', label: 'bright', score: .9, model: 'Trained head' },
      { group: 'production', label: 'riser', score: .9, model: 'Trained head' }]);
    expect(confidentSoundSummary(a).map(s => `${s.dimension}:${s.label}`).sort()).toEqual(['character:bright', 'character:percussive', 'effect:riser']);
  });
  it.each([
    { label: 'hi-hat', min: .02, cutoff: .2 },
    { label: 'kick', min: .1, cutoff: .6 },
  ])('restores the phase 4 second opinion for weak $label one-shots only', ({ label, min, cutoff }) => {
    const hit = { group: 'production' as const, label, score: .92, model: 'Trained head' as const };
    const scores = (score: number) => ({ ['cat:' + label]: score });
    const found = (audio: MusicAnalysis) => confidentSoundSummary(audio).some(s => s.dimension === 'effect' && s.label === label);
    const supported = track(2.25, scores(min), [hit]);
    expect(found(supported)).toBe(true);
    expect(taggerClearlyAbsent(supported.tagger, 2.25, 'effect', label)).toBe(false);
    expect(found(track(.1, scores(min), [hit]))).toBe(true);
    expect(found(track(2.25, scores(min - .0001), [hit]))).toBe(false);
    expect(found(track(2.25, scores(min)))).toBe(false);
    expect(found(track(2.25, scores(min), [{ ...hit, model: 'Trained head (maybe)' }]))).toBe(false);
    expect(found(track(2.25, scores(min), [{ ...hit, label: 'clap' }]))).toBe(false);
    expect(found(track(2.25, scores(cutoff)))).toBe(true);
    for (const seconds of [2.2501, 4, 10]) {
      expect(found(track(seconds, scores(min), [hit]))).toBe(false);
    }
  });
  it('keeps the crash and removes a weaker hi-hat estimate even with a supporting trained head', () => {
    const head = { group: 'production' as const, label: 'closed hi-hat', score: .9, model: 'Trained head' as const };
    for (const hat of [.02, .2, .4999]) {
      const audio = track(2.25, { 'cat:hi-hat': hat, 'cat:crash cymbal': .5, 'cat:cymbal': .09 }, [head]);
      const labels = confidentSoundSummary(audio).map(t => t.label);
      expect(labels).toContain('crash cymbal');
      expect(labels).not.toContain('hi-hat');
      const confirmed = { ...audio, confirmedDjTags: { source: [], production: ['hi-hat'], character: [] } };
      expect(confidentSoundSummary(confirmed)).toContainEqual(expect.objectContaining({
        label: 'hi-hat', origin: 'confirmed by you',
      }));
      expect(audio.tagger?.scores['cat:hi-hat']).toBe(hat);
    }
  });
  it('keeps independent drum evidence without enabling a new parent tag', () => {
    const shot = (hat: number) => track(1,
      { 'cat:hi-hat': hat, 'cat:crash cymbal': .8, 'cat:cymbal': .1, 'cat:drums': .2 },
      [{ group: 'production', label: 'hi-hat', score: .98, model: 'Trained head' }]);
    for (const value of [.02, .3]) {
      expect(sources(shot(value))).toContain('drums');
      expect(confidentSoundSummary(shot(value)).map(s => s.label)).not.toContain('hi-hat');
    }
    expect(sources(shot(.01))).not.toContain('drums');
  });
  it('uses only a stronger crash, corroborated on the same complete one-shot', () => {
    const scores = { 'cat:hi-hat': .3, 'cat:crash cymbal': .5, 'cat:cymbal': .09 };
    const audio = track(1, scores).tagger!;
    const hat = (tagger = audio, seconds = 1) =>
      taggerDecisions(tagger, seconds)?.find(d => d.tag.label === 'hi-hat')?.shown;
    const windowScores = Object.fromEntries(Object.entries(scores).map(([key, value]) => [key, [value]]));
    expect(hat({ ...audio, windowScores, intervals: [{ start: 0, end: 1 }] })).toBe(false);
    for (const patch of [
      { 'cat:hi-hat': .5 }, { 'cat:hi-hat': .6 }, { 'cat:crash cymbal': .4999 },
      { 'cat:crash cymbal': 2 }, { 'cat:cymbal': .0899 }, { 'cat:cymbal': NaN },
    ]) expect(hat({ ...audio, scores: { ...scores, ...patch } })).toBe(true);
    expect(hat({ ...audio, scores: { 'cat:hi-hat': .3, 'cat:crash cymbal': 1 } })).toBe(true);
    expect(hat({ ...audio, windows: 2 })).toBe(true);
    expect(hat({ ...audio, intervals: [{ start: .1, end: 1 }] })).toBe(true);
    expect(hat({ ...audio, intervals: [{ start: 0, end: .8 }] })).toBe(true);
    expect(hat({ ...audio, windowScores: { ...windowScores, 'cat:cymbal': [.11] } })).toBe(true);
    expect(hat({ ...audio, windowScores: { ...windowScores, 'cat:cymbal': [] } })).toBe(true);
    for (const seconds of [2.25001, 5, 30, 0, NaN]) expect(hat(audio, seconds)).toBe(true);
  });
  it('decides hi-hat over its CLAP head, including the merged closed hi-hat', () => {
    const effects = (a: MusicAnalysis) => confidentSoundSummary(a).filter(s => s.dimension === 'effect').map(s => s.label).sort();
    const heads = [{ group: 'production' as const, label: 'hi-hat', score: .9, model: 'Trained head' as const },
      { group: 'production' as const, label: 'closed hi-hat', score: .9, model: 'Trained head' as const }];
    expect(effects(track(4, { 'cat:hi-hat': .01 }, heads))).toEqual([]);
    const shown = confidentSoundSummary(track(4, { 'cat:hi-hat': threshold('cat:hi-hat') }, heads));
    expect(shown.filter(s => s.dimension === 'effect').map(s => s.label)).toEqual(['hi-hat']);
    expect(shown.find(s => s.label === 'hi-hat')!.scores).toMatchObject([{ model: TAGGER_SCORE }]);
  });
  it('decides hi-hat and percussion over the merged open hi-hat and percussion hit heads', () => {
    const heads = [{ group: 'production' as const, label: 'open hi-hat', score: .99, model: 'Trained head' as const },
      { group: 'production' as const, label: 'percussion hit', score: .99, model: 'Trained head' as const }];
    const labels = (a: MusicAnalysis) => confidentSoundSummary(a).map(s => s.label).sort();
    expect(labels(track(4, { 'cat:hi-hat': .01, 'cat:percussion': .01 }, heads))).toEqual([]);
    const shown = confidentSoundSummary(track(4, { 'cat:hi-hat': threshold('cat:hi-hat'), 'cat:percussion': threshold('cat:percussion'), 'cat:drums': .01 }, heads));
    // With a current tagger drums score the tagger alone decides drums, so the kit-tag umbrella (#272) stays off.
    expect(shown.map(s => s.label).sort()).toEqual(['hi-hat', 'percussion']);
    for (const s of shown) expect(s.scores, s.label).toMatchObject([{ model: TAGGER_SCORE }]);
  });
  it('keeps the kit-tag umbrella when the tagger has no valid drums score', () => {
    const heads = [{ group: 'production' as const, label: 'open hi-hat', score: .99, model: 'Trained head' as const }];
    const labels = (scores: Record<string, number>) => confidentSoundSummary(track(4, scores, heads)).map(s => s.label).sort();
    expect(labels({ 'cat:hi-hat': threshold('cat:hi-hat') })).toEqual(['drums', 'hi-hat']);
    expect(labels({ 'cat:hi-hat': threshold('cat:hi-hat'), 'cat:drums': .01 })).toEqual(['hi-hat']);
  });
  it('shows the ambient drone head as atmospheric pad', () => {
    const heads = [{ group: 'production' as const, label: 'ambient drone', score: .99, model: 'Trained head' as const }];
    expect(confidentSoundSummary(track(4, {}, heads)).filter(s => s.dimension === 'effect').map(s => s.label)).toEqual(['atmospheric pad']);
  });
  it('decides guitar over the merged acoustic and electric guitar heads', () => {
    const sources = (a: MusicAnalysis) => confidentSoundSummary(a).filter(s => s.dimension === 'source').map(s => s.label).sort();
    const heads = ['acoustic guitar', 'electric guitar'].map(label => ({ group: 'source' as const, label, score: .99, model: 'Trained head' as const }));
    expect(sources(track(4, { 'cat:guitar': .01 }, heads))).toEqual([]);
    const shown = confidentSoundSummary(track(4, { 'cat:guitar': threshold('cat:guitar') }, heads)).filter(s => s.dimension === 'source');
    expect(shown.map(s => s.label)).toEqual(['guitar']);
    expect(shown[0].scores).toMatchObject([{ model: TAGGER_SCORE }]);
  });
  it('decides siren, flute, marimba and vibraphone over their CLAP heads, and guitar and violin on short clips', () => {
    const shownLabels = (a: MusicAnalysis) => confidentSoundSummary(a).map(s => s.label).sort();
    const heads = [{ group: 'production' as const, label: 'siren', score: .9, model: 'Trained head' as const },
      ...['flute', 'marimba', 'vibraphone', 'guitar', 'violin'].map(label => ({ group: 'source' as const, label, score: .9, model: 'Trained head' as const }))];
    const outputs = ['cat:siren', 'cat:flute', 'cat:marimba', 'cat:vibraphone', 'cat:guitar', 'cat:violin / fiddle'];
    expect(shownLabels(track(4, Object.fromEntries(outputs.map(o => [o, .01])), heads))).toEqual([]);
    const shown = confidentSoundSummary(track(4, Object.fromEntries(outputs.map(o => [o, threshold(o)])), heads));
    expect(shown.map(s => s.label).sort()).toEqual(['flute', 'guitar', 'marimba', 'siren', 'vibraphone', 'violin']);
    for (const s of shown) expect(s.scores, s.label).toMatchObject([{ model: TAGGER_SCORE }]);
  });
  it('keeps an independent whisper and requires a tagger hit for crash cymbal', () => {
    const effects = (a: MusicAnalysis) => confidentSoundSummary(a).filter(s => s.dimension === 'effect').map(s => s.label).sort();
    const heads = ['crash cymbal', 'whisper'].map(label => ({ group: 'production' as const, label, score: .9, model: 'Trained head' as const }));
    const outputs = ['cat:crash cymbal', 'cat:whisper'];
    expect(effects(track(4, Object.fromEntries(outputs.map(o => [o, .01])), heads))).toEqual(['whisper']);
    expect(effects(track(4, { 'cat:whisper': threshold('cat:whisper') }))).toEqual(['whisper']);
    const shown = confidentSoundSummary(track(4, Object.fromEntries(outputs.map(o => [o, threshold(o)])), heads)).filter(s => s.dimension === 'effect');
    expect(shown.map(s => s.label).sort()).toEqual(['crash cymbal', 'whisper']);
    for (const s of shown) expect(s.scores, s.label).toMatchObject([{ model: TAGGER_SCORE }]);
  });
  it('decides cymbal and accepts wind and shouting from either detector', () => {
    const shownLabels = (a: MusicAnalysis) => confidentSoundSummary(a).map(s => s.label).sort();
    const heads = [...['wind ambience', 'vocal shout'].map(label => ({ group: 'production' as const, label, score: .9, model: 'Trained head' as const })),
      { group: 'source' as const, label: 'cymbals', score: .9, model: 'Trained head' as const }];
    const outputs = ['cat:cymbal', 'cat:wind ambience', 'cat:vocal shout'];
    const low = shownLabels(track(4, Object.fromEntries(outputs.map(o => [o, .01])), heads));
    expect(low).not.toContain('cymbals');
    expect(low).toEqual(expect.arrayContaining(['wind ambience', 'vocal shout']));
    const byTagger = track(4, { 'cat:vocal shout': threshold('cat:vocal shout'), 'cat:wind ambience': threshold('cat:wind ambience') });
    expect(shownLabels(byTagger)).toEqual(expect.arrayContaining(['wind ambience', 'vocal shout']));
    const shown = confidentSoundSummary(track(4, Object.fromEntries(outputs.map(o => [o, threshold(o)])), heads))
      .filter(s => ['cymbals', 'wind ambience', 'vocal shout'].includes(s.label));
    expect(shown.map(s => s.label).sort()).toEqual(['cymbals', 'vocal shout', 'wind ambience']);
    for (const s of shown) expect(s.scores, s.label).toMatchObject([{ model: s.label === 'wind ambience' ? TAGGER_MAYBE_SCORE : TAGGER_SCORE }]);
    expect(confidentSoundSummary(byTagger).find(s => s.label === 'wind ambience')?.maybe).toBe(true);
  });
  it.each([
    ['kick', .6, .53], ['clap', .25, .5], ['hi-hat', .2, .15],
  ] as const)('applies separate one-shot and longer %s cutoffs without a second detector', (label, shot, longer) => {
    const output = 'cat:' + label;
    const head = [{ group: 'production' as const, label, score: .99, model: 'Trained head' as const }];
    const shown = (clip: MusicAnalysis) => confidentSoundSummary(clip).find(s => s.label === label);
    for (const [seconds, cutoff] of [[2.25, shot], [2.26, longer], [10, longer]] as const) {
      expect(shown(track(seconds, { [output]: cutoff }))).toMatchObject({ scores: [{ model: TAGGER_SCORE }] });
      expect(shown(track(seconds, { [output]: cutoff - .001 }))).toBeUndefined();
      const backed = shown(track(seconds, { [output]: cutoff - .001 }, head));
      if (seconds === 2.25 && label !== 'clap') expect(backed).toBeDefined();
      else expect(backed).toBeUndefined();
    }
    for (const seconds of [0, NaN]) {
      expect(taggerDecisions(track(1, { [output]: longer }).tagger, seconds)).toMatchObject([{ shown: true }]);
      expect(taggerDecisions(track(1, { [output]: longer - .001 }).tagger, seconds)).toMatchObject([{ shown: false }]);
    }
    for (const seconds of [31, 60, 180]) {
      expect(shown(track(seconds, { [output]: 1 }))).toBeUndefined();
      expect(shown(track(seconds, { [output]: 0 }, head))).toMatchObject({ scores: [{ model: 'Trained head score' }] });
    }
  });
  it('requires both detectors for one-shot organ, with the native cutoff for longer clips', () => {
    const heads = [{ group: 'source' as const, label: 'organ', score: .91, model: 'Trained head' as const }];
    expect(sources(track(2.25, { 'cat:organ': .4 }))).toEqual([]);
    expect(sources(track(2.25, { 'cat:organ': .399 }, heads))).toEqual([]);
    expect(sources(track(2.25, { 'cat:organ': .4 }, heads))).toEqual(['organ']);
    expect(sources(track(2.251, { 'cat:organ': threshold('cat:organ') }))).toEqual(['organ']);
  });
  it('decides kick, clap, organ and gong over their CLAP heads', () => {
    const shownLabels = (a: MusicAnalysis) => confidentSoundSummary(a).map(s => s.label).sort();
    const heads = [...['kick', 'clap'].map(label => ({ group: 'production' as const, label, score: .9, model: 'Trained head' as const })),
      ...['organ', 'gong'].map(label => ({ group: 'source' as const, label, score: .9, model: 'Trained head' as const }))];
    const outputs = ['cat:kick', 'cat:clap', 'cat:organ', 'cat:gong'];
    const low = shownLabels(track(4, Object.fromEntries(outputs.map(o => [o, .01])), heads));
    for (const label of ['kick', 'clap', 'organ', 'gong']) expect(low).not.toContain(label);
    const shown = confidentSoundSummary(track(4, Object.fromEntries(outputs.map(o => [o, threshold(o)])), heads))
      .filter(s => ['kick', 'clap', 'organ', 'gong'].includes(s.label));
    expect(shown.map(s => s.label).sort()).toEqual(['clap', 'gong', 'kick', 'organ']);
    for (const s of shown) expect(s.scores, s.label).toMatchObject([{ model: TAGGER_SCORE }]);
  });
  it('decides laser and riser over their CLAP heads, and reverberant over its CLAP prompt', () => {
    const shownLabels = (a: MusicAnalysis) => confidentSoundSummary(a).map(s => s.label).sort();
    const heads = [...['laser', 'riser'].map(label => ({ group: 'production' as const, label, score: .9, model: 'Trained head' as const })),
      { group: 'character' as const, label: 'reverberant', score: .9, model: 'Music CLAP' as const }];
    const outputs = ['cat:laser', 'cat:riser', 'cat:reverberant'];
    const low = shownLabels(track(4, Object.fromEntries(outputs.map(o => [o, .01])), heads));
    for (const label of ['laser', 'riser', 'reverberant']) expect(low).not.toContain(label);
    const shown = confidentSoundSummary(track(4, Object.fromEntries(outputs.map(o => [o, threshold(o)])), heads))
      .filter(s => ['laser', 'riser', 'reverberant'].includes(s.label));
    expect(shown.map(s => s.label).sort()).toEqual(['laser', 'reverberant', 'riser']);
    for (const s of shown) expect(s.scores, s.label).toMatchObject([{ model: TAGGER_SCORE }]);
  });
  it('decides conga and vocal chant over their CLAP prompt and head, and static noise over its CLAP prompt', () => {
    const shownLabels = (a: MusicAnalysis) => confidentSoundSummary(a).map(s => s.label).sort();
    const labels = ['conga', 'vocal chant', 'static noise'];
    // Native source conga evidence too: the tagger also decides that identity (alsoDecides).
    const heads = [...labels.map(label => ({ group: 'production' as const, label, score: .9, model: (label === 'vocal chant' ? 'Trained head' : 'Music CLAP') as 'Trained head' | 'Music CLAP' })),
      { group: 'source' as const, label: 'conga', score: .9, model: 'Music CLAP' as const }];
    const outputs = labels.map(label => `cat:${label}`);
    const low = shownLabels(track(4, Object.fromEntries(outputs.map(o => [o, .01])), heads));
    for (const label of labels) expect(low).not.toContain(label);
    const shown = confidentSoundSummary(track(4, Object.fromEntries(outputs.map(o => [o, threshold(o)])), heads))
      .filter(s => labels.includes(s.label));
    expect(shown.map(s => `${s.dimension}:${s.label}`).sort()).toEqual(['effect:conga', 'effect:static noise', 'effect:vocal chant']);
    for (const s of shown) expect(s.scores, s.label).toMatchObject([{ model: TAGGER_SCORE }]);
  });
  it('decides acid synth and vocal phrase over their maybe CLAP heads on clips', () => {
    const labels = ['acid synth', 'vocal phrase'];
    const heads = labels.map(label => ({ group: 'production' as const, label, score: .9, model: 'Trained head' as const, maybe: true }));
    const outputs = labels.map(label => `cat:${label}`);
    const low = confidentSoundSummary(track(4, Object.fromEntries(outputs.map(o => [o, .01])), heads)).map(s => s.label);
    for (const label of labels) expect(low).not.toContain(label);
    const shown = confidentSoundSummary(track(4, Object.fromEntries(outputs.map(o => [o, threshold(o)])), heads)).filter(s => labels.includes(s.label));
    expect(shown.map(s => `${s.dimension}:${s.label}`).sort()).toEqual(['effect:acid synth', 'effect:vocal phrase']);
    for (const s of shown) expect(s.scores, s.label).toMatchObject([{ model: TAGGER_SCORE }]);
  });
  it('decides synth lead, vocoder vocal, record stop, glitch effect and choir over their CLAP prompts and heads on clips', () => {
    const labels = ['synth lead', 'vocoder vocal', 'record stop', 'glitch effect', 'choir'];
    // synth lead, vocoder vocal and record stop showed from the CLAP prompt; glitch effect from a maybe head, choir from a head.
    const heads = labels.map(label => ({ group: 'production' as const, label, score: .9,
      model: (label === 'glitch effect' || label === 'choir' ? 'Trained head' : 'Music CLAP') as 'Trained head' | 'Music CLAP', ...(label === 'glitch effect' ? { maybe: true } : {}) }));
    const outputs = labels.map(label => `cat:${label}`);
    const low = confidentSoundSummary(track(4, Object.fromEntries(outputs.map(o => [o, .01])), heads)).map(s => s.label);
    for (const label of labels) expect(low).not.toContain(label);
    const shown = confidentSoundSummary(track(4, Object.fromEntries(outputs.map(o => [o, threshold(o)])), heads)).filter(s => labels.includes(s.label));
    expect(shown.map(s => `${s.dimension}:${s.label}`).sort()).toEqual(labels.map(l => `effect:${l}`).sort());
    for (const s of shown) expect(s.scores, s.label).toMatchObject([{ model: TAGGER_SCORE }]);
  });
  it('decides staccato over its maybe CLAP head on clips', () => {
    const heads = [{ group: 'character' as const, label: 'staccato', score: .9, model: 'Trained head' as const, maybe: true }];
    expect(confidentSoundSummary(track(4, { 'cat:staccato': .01 }, heads)).map(s => s.label)).not.toContain('staccato');
    const shown = confidentSoundSummary(track(4, { 'cat:staccato': threshold('cat:staccato') }, heads)).filter(s => s.label === 'staccato');
    expect(shown.map(s => `${s.dimension}:${s.label}`)).toEqual(['character:staccato']);
    expect(shown[0].scores).toMatchObject([{ model: TAGGER_SCORE }]);
  });
  it('decides reese bass at its fresh-clip cutoff on clips', () => {
    expect(threshold('cat:reese bass')).toBe(.1219);
    expect(confidentSoundSummary(track(4, { 'cat:reese bass': .1 })).map(s => s.label)).not.toContain('reese bass');
    const shown = confidentSoundSummary(track(4, { 'cat:reese bass': .1219 })).filter(s => s.label === 'reese bass');
    expect(shown.map(s => `${s.dimension}:${s.label}`)).toEqual(['effect:reese bass']);
    expect(shown[0].scores).toMatchObject([{ model: TAGGER_SCORE }]);
  });
  it('shows whistle only from 0.90 (fresh test sets: the 0.4791 cutoff missed precision)', () => {
    expect(threshold('cat:whistle')).toBe(.9);
    expect(sources(track(4, { 'cat:whistle': .85 }))).toEqual([]);
    expect(sources(track(4, { 'cat:whistle': .9 }))).toEqual(['whistle']);
  });
  it.each(['voice', 'bell', 'animal sound'])('keeps a standalone %s estimate tentative until the tagger agrees', label => {
    const heads = [{ group: 'source' as const, label, score: .9, model: 'Trained head (maybe)' as const }];
    const output = 'cat:' + label;
    const estimate = (scores: Record<string, number>) => confidentSoundSummary(track(4, scores, heads)).find(s => s.label === label);
    expect(estimate({})).toMatchObject({ maybe: true, scores: [{ model: 'Trained head score (maybe)' }] });
    expect(estimate({ [output]: .01 })).toBeUndefined();
    if (label === 'voice') expect(estimate({ [output]: .22 })).toBeUndefined();
    const shown = estimate({ [output]: threshold(output) });
    expect(shown?.scores).toMatchObject([{ model: TAGGER_SCORE }]);
    expect(shown?.maybe).toBeUndefined();
  });
  it('never overrides what the listener confirmed or rejected', () => {
    const a = track(30, { 'cat:drums': .01, piano: .99 });
    a.confirmedInstruments = ['drums'];
    expect(sources(a)).toEqual(['drums']);
    const b = track(30, { piano: .99 });
    b.soundReviews = [{ dimension: 'source', labelId: 'piano', decision: 'rejected', scope: 'track', at: 'now', evidenceRunId: 'r' }];
    expect(sources(b)).toEqual([]);
  });
  it('changes nothing for analyses without a current tagger result', () => {
    const a = track(30, {}, [{ group: 'source', label: 'piano', score: .9, model: 'Trained head' }]);
    delete a.tagger;
    expect(sources(a)).toEqual(['piano']);
    a.tagger = { revision: 'older', windows: 1, scores: { piano: 0 } };
    expect(sources(a)).toEqual(['piano']);
  });
  it('does not mistake an absent or invalid output for evidence against a sound', () => {
    for (const score of [undefined, NaN, Infinity, -1, 2]) {
      const a = track(10, { 'cat:drums': threshold('cat:drums'), ...(score === undefined ? {} : { piano: score }) }, [
        { group: 'source', label: 'piano', score: .9, model: 'Trained head' },
      ]);
      // Drums needs a second detector to agree (trust 'both'), so only piano shows here.
      expect(sources(a)).toEqual(['piano']);
    }
  });
});

describe('trained tagger long-recording rules', () => {
  const tagOf = (output: string) => TAGGER_POLICY.tags.find(t => t.output === output)!;
  /** A 30 s recording scored on three windows; per-window scores given, the stored best is their maximum. */
  const long = (perWindow: Record<string, number[]>, djTags: NonNullable<MusicAnalysis['soundProfile']>['djTags'] = []): MusicAnalysis => ({
    ...track(30, Object.fromEntries(Object.entries(perWindow).map(([k, v]) => [k, Math.max(...v)])), djTags),
    tagger: { revision: TAGGER_REVISION, windows: 3, scores: Object.fromEntries(Object.entries(perWindow).map(([k, v]) => [k, Math.max(...v)])), windowScores: perWindow },
  });
  const sources = (a: MusicAnalysis) => confidentSoundSummary(a).filter(s => s.dimension === 'source').map(s => s.label).sort();
  const withRule = <T,>(output: string, rule: TaggerTag['long'], run: () => T): T => {
    // Exercise the hypothetical rule in isolation. The production agreement policy has its own checks below.
    const tag = tagOf(output), index = TAGGER_POLICY.tags.indexOf(tag);
    const alternate = { ...tag, long: rule };
    delete alternate.trust;
    delete alternate.agreementThroughSeconds;
    TAGGER_POLICY.tags[index] = alternate;
    try { return run(); } finally { TAGGER_POLICY.tags[index] = tag; }
  };
  it('requires a second synthesizer detector on samples and returns to the song rule above 60 seconds', () => {
    const head = [{ group: 'source' as const, label: 'synthesizer', score: .93, model: 'Trained head' as const }];
    const audio = (seconds: number, values: number[], supported = false) => ({
      ...long({ synthesizer: values }, supported ? head : []), durationSeconds: seconds,
    });
    for (const seconds of [30, 35, 60]) {
      expect(sources(audio(seconds, [.99, .8, .8]))).toEqual([]);
      expect(sources(audio(seconds, [.99, .8, .8], true))).toEqual(['synthesizer']);
    }
    expect(sources(audio(30, [.1, .1, .2], true))).toEqual([]);
    expect(sources(audio(60.01, [.6, .6, .6]))).toEqual(['synthesizer']);
    const tail = { ...track(15, {}, head), tagger: {
      revision: TAGGER_REVISION, windows: 1, intervals: [{ start: 0, end: 10 }],
      scores: { synthesizer: .01 }, windowScores: { synthesizer: [.01] },
      tail: { start: 5, end: 15, scores: { synthesizer: .9 } },
    } };
    expect(sources(tail)).toEqual(['synthesizer']);
    expect(sources({ ...tail, confirmedInstruments: [] })).toEqual([]);
  });
  it('installs the rules for multi-window samples, loops and full songs', () => {
    const defer = (outputs: string[], afterSeconds?: number) => Object.fromEntries(outputs.map(output =>
      [output, { rule: 'detectors', ...(afterSeconds ? { afterSeconds } : {}) }]));
    const repeat = (threshold: number) => ({ rule: 'repeat', threshold, afterSeconds: 30, throughSeconds: 60 });
    expect(Object.fromEntries(TAGGER_POLICY.tags.filter(t => t.long).map(t => [t.output, t.long]))).toEqual({
      'cat:drums': { rule: 'windows', windows: 2, threshold: 0.3 },
      trumpet: { rule: 'max' }, synthesizer: { rule: 'agree', afterSeconds: 30, throughSeconds: 60, threshold: 0.75 },
      ...defer([
        'bass', 'cat:bell', 'cat:electric piano', 'cat:fm synth', 'cat:glockenspiel', 'cat:pitched vocal', 'cat:whistle', 'piano',
        'saxophone',
      ]),
      ...defer([
        'cat:acid synth', 'cat:animal sound', 'cat:choir', 'cat:clap', 'cat:conga', 'cat:crash cymbal', 'cat:cymbal',
        'cat:finger snap', 'cat:flute', 'cat:foley', 'cat:glitch effect', 'cat:gong', 'cat:guitar', 'cat:harp', 'cat:hi-hat',
        'cat:kick', 'cat:laser', 'cat:mallet instrument', 'cat:marimba', 'cat:percussion', 'cat:record stop', 'cat:reese bass',
        'cat:reverberant', 'cat:riser', 'cat:siren', 'cat:staccato', 'cat:static noise', 'cat:synth lead',
        'cat:thunder', 'cat:turntable', 'cat:vibraphone', 'cat:violin / fiddle', 'cat:vocal chant', 'cat:vocal laugh',
        'cat:vocal phrase', 'cat:vocal scream', 'cat:vocoder vocal', 'cat:water ambience', 'cat:whisper',
      ], 30),
      'cat:tambourine': repeat(0.1),
      'cat:environmental sound': repeat(0.25),
      'cat:bass guitar': repeat(0.25),
      'cat:machine ambience': repeat(0.35),
      'cat:voice': repeat(0.15),
      'cat:organ': repeat(0.78),
      'cat:wind ambience': repeat(0.25),
      'cat:vocal shout': repeat(0.35),
      'cat:synth bass': repeat(0.7),
      'cat:crowd ambience': repeat(0.1),
    });
    // A best-window rule only ever raises the cutoff on long recordings. Needing several windows can use a lower one
    // (drums: 2 windows at 0.3, picked on the full-song tuning set).
    for (const tag of TAGGER_POLICY.tags.filter(t => t.long?.threshold !== undefined && t.long.rule === 'max')) expect(tag.long!.threshold).toBeGreaterThan(tag.threshold);
  });
  it('needs two drums windows at 0.3 on long recordings (picked on the full-song tuning set)', () => {
    const head = [{ group: 'source' as const, label: 'drums', score: .99, model: 'Trained head' as const }];
    expect(sources(long({ 'cat:drums': [.99, .3 - 1e-3, .1] }, head))).toEqual([]);
    expect(sources(long({ 'cat:drums': [.3, .3, .1] }, head))).toEqual(['drums']);
    // A 10 s clip keeps the clip cutoff.
    expect(sources(track(10, { 'cat:drums': .79 }, head))).toEqual([]);
  });
  it('leaves fallback instruments to the existing detectors on long recordings, and keeps the tagger on 10 s clips', () => {
    const others = [{ group: 'source' as const, label: 'piano', score: .9, model: 'Trained head' as const }];
    expect(sources(long({ piano: [.01, .01, .01], saxophone: [.99, .99, .99] }, others))).toEqual(['piano']);
    expect(taggerDecisions(long({ piano: [.99, .99, .99] }).tagger, 30)!.map(d => d.tag.output)).not.toContain('piano');
    expect(sources(track(10, { piano: .01, saxophone: .99 }, others))).toEqual(['saxophone']);
  });
  it.each(['cat:environmental sound', 'cat:foley', 'cat:turntable', 'cat:finger snap', 'cat:water ambience', 'cat:guitar', 'cat:violin / fiddle', 'cat:siren',
    'cat:flute', 'cat:marimba', 'cat:vibraphone', 'cat:crash cymbal', 'cat:whisper', 'cat:voice', 'cat:kick', 'cat:clap',
    'cat:organ', 'cat:gong', 'cat:laser', 'cat:riser', 'cat:reverberant', 'cat:conga', 'cat:vocal chant', 'cat:static noise', 'cat:acid synth', 'cat:vocal phrase',
    'cat:synth lead', 'cat:vocoder vocal', 'cat:record stop', 'cat:glitch effect', 'cat:choir', 'cat:cymbal', 'cat:hi-hat', 'cat:wind ambience', 'cat:vocal shout',
    'cat:staccato', 'cat:reese bass'])(
    'keeps the tagger deciding %s up to 30 s, as the held-out scorer did, and defers on longer recordings', output => {
      const at = (duration: number, windows: number) => taggerDecisions({ revision: TAGGER_REVISION, windows, scores: { [output]: threshold(output) } }, duration)!
        .find(d => d.tag.output === output);
      expect(at(8, 1)).toMatchObject({ shown: true, score: .5 });
      expect(at(25, 2)).toMatchObject({ shown: true, score: .5 });
      expect(at(30, 3)).toMatchObject({ shown: true, score: .5 });
      expect(at(31, 3)).toBeUndefined();
      expect(at(240, 3)).toBeUndefined();
    });
  it('uses a bounded keyboard cutoff only on complete samples and keeps native evidence outside the excerpt', () => {
    withRule('synthesizer', { rule: 'max', afterSeconds: 30, throughSeconds: 60, threshold: .75 }, () => {
      const scores = long({ synthesizer: [.25, .72, .4] }).tagger!;
      expect(taggerDecisions(scores, 35)).toMatchObject([{ shown: false }]);
      expect(taggerDecisions(long({ synthesizer: [.25, .75, .4] }).tagger, 60)).toMatchObject([{ shown: true }]);
      expect(taggerDecisions({ ...scores, windowScores: undefined }, 35)).toEqual([]);
      const synthAt = (start: number) => sources({ ...track(35, {}, [
        { group: 'source', label: 'synthesizer', score: .95, model: 'Trained head',
          windowEvidence: { complete: true, windows: [{ start, end: start + 10, score: .95 }] } },
      ]), tagger: scores });
      expect(synthAt(0)).toEqual([]);
      expect(synthAt(25)).toEqual(['synthesizer']);
      const analysis = long({ synthesizer: [.7, .6, .4] }).tagger!;
      for (const seconds of [30, 60.01, 120]) expect(taggerDecisions(analysis, seconds)).toMatchObject([{ shown: true }]);
      expect(taggerDecisions(analysis, 60)).toMatchObject([{ shown: false }]);
    });
  });
  it('distinguishes new evidence beyond the loop excerpt from copies of a disputed synth detection', () => {
    const window = (start: number, score: number) => ({ start, end: start + 10, score });
    const detect = (windows: ReturnType<typeof window>[], complete = true) => {
      const sound = { group: 'source' as const, label: 'synthesizer', model: 'Trained head' as const,
        score: Math.max(...windows.map(w => w.score)), windowEvidence: { complete, windows } };
      return sources({ ...long({ synthesizer: [.1, .1, .1] }, [sound]), durationSeconds: 35 });
    };
    expect(detect([window(25, .7)])).toEqual(['synthesizer']);
    expect(detect([window(0, .7), window(25, .8)])).toEqual(['synthesizer']);
    expect(detect([window(0, .7), window(25, .7)])).toEqual([]);
    expect(detect([window(0, .7), window(25, .7)], false)).toEqual(['synthesizer']);
  });
  it('adds repeated evidence only inside the validated length range without vetoing other detectors', () => {
    const tag = 'cat:bass guitar';
    withRule(tag, { rule: 'repeat', afterSeconds: 30, throughSeconds: 60, threshold: .8 }, () => {
      const decide = (seconds: number, scores: number[]) => {
        const evidence = new TaggerEvidence();
        for (const score of scores) evidence.add({ [tag]: score });
        return taggerDecisions(evidence.results(), seconds)!.find(d => d.tag.output === tag);
      };
      expect(decide(30, [.99, .1, 0])).toMatchObject({ shown: true });
      expect(decide(35, [.99, .79, 0])).toBeUndefined();
      expect(decide(35, [.99])).toBeUndefined();
      expect(decide(35, [.99, NaN, .89])).toBeUndefined();
      expect(decide(35, [.99, 0, .8])).toMatchObject({ shown: true, score: .5, additive: true });
      expect(decide(60, [.85, .82, 0])).toMatchObject({ shown: true });
      expect(decide(60.1, [.99, .99, .99])).toBeUndefined();
      const partial = { revision: TAGGER_REVISION, windows: 3, scores: { [tag]: .99 } };
      expect(taggerDecisions(partial, 35)).toEqual([]);
      const complete = { ...partial, windowScores: { [tag]: [.99, .82, 0] } };
      const native = track(35, {}, [{ group: 'source', label: 'bass guitar', score: .97, model: 'Trained head' }]);
      const bass = confidentSoundSummary({ ...native, tagger: complete }).find(s => s.label === 'bass guitar');
      expect(bass?.scores).toEqual(expect.arrayContaining([
        { model: 'Trained head score', score: .97 },
        { model: TAGGER_SCORE, score: .55 },
      ]));
      expect(taggerDecisions({ ...complete, scores: { [tag]: .3 } }, 35)).toEqual([]);
      for (const end of [18, 22]) {
        const intervals = [{ start: 0, end: 10 }, { start: 10, end }, { start: 20, end: 30 }];
        expect(taggerDecisions({ ...complete, intervals }, 35)).toEqual([]);
      }
    });
  });
  it('keeps the stronger native score when a repeated tag has a merged alias', () => {
    withRule('cat:guitar', { rule: 'repeat', afterSeconds: 30, throughSeconds: 60, threshold: .7 }, () => {
      const audio = track(35, { 'cat:guitar': .98 }, [
        { group: 'source', label: 'acoustic guitar', score: .97, model: 'Trained head' },
      ]);
      audio.tagger = { revision: TAGGER_REVISION, windows: 3, scores: { 'cat:guitar': .98 },
        windowScores: { 'cat:guitar': [.98, .88, .45] } };
      const guitars = confidentSoundSummary(audio).filter(s => s.label.includes('guitar'));
      expect(guitars).toHaveLength(1);
      expect(guitars[0].scores).toEqual(expect.arrayContaining([
        { model: 'Trained head score', score: .97 },
        { model: TAGGER_SCORE, score: .8 },
      ]));
    });
  });
  it('can require several windows, the mean, or agreement with the existing detectors', () => {
    const t = threshold('synthesizer');
    const oneWindow = long({ synthesizer: [.99, t - .01, 0] }), twoWindows = long({ synthesizer: [.99, t + .01, 0] });
    withRule('synthesizer', { rule: 'windows', windows: 2 }, () => {
      expect(sources(oneWindow)).toEqual([]); expect(sources(twoWindows)).toEqual(['synthesizer']);
      // Without per-window scores the existing detectors decide.
      const bare = long({ synthesizer: [.99, .99, .99] }); delete bare.tagger!.windowScores;
      expect(taggerDecisions(bare.tagger, 30)!.map(d => d.tag.output)).not.toContain('synthesizer');
    });
    withRule('synthesizer', { rule: 'mean', threshold: .5 }, () => {
      expect(sources(long({ synthesizer: [.99, .3, .3] }))).toEqual(['synthesizer']);
      expect(sources(long({ synthesizer: [.99, .2, .2] }))).toEqual([]);
    });
    withRule('synthesizer', { rule: 'agree' }, () => {
      expect(sources(long({ synthesizer: [.99, .1, .1] }))).toEqual([]);
      expect(confidentSoundSummary(long({ synthesizer: [.99, .1, .1] }, [{ group: 'source', label: 'synthesizer', score: .9, model: 'Trained head' }]))
        .find(s => s.label === 'synthesizer')).toMatchObject({ scores: [{ model: TAGGER_SCORE }] });
      expect(sources(long({ synthesizer: [.1, .1, .1] }, [{ group: 'source', label: 'synthesizer', score: .9, model: 'Trained head' }]))).toEqual([]);
    });
  });
});

describe('trained tagger pass', () => {
  async function run(duration: number, failTagger = false, tagger = true) {
    const { analyzeDecodedMusic } = await import('./analyzeDecodedMusic');
    const reads: [number, number, number][] = [], taggerInputs: number[] = [];
    const decoder = { durationSeconds: duration, close() {}, read: async (start: number, seconds: number, rate: number) => {
      reads.push([start, seconds, rate]);
      return new Float32Array(Math.round(Math.max(0, Math.min(seconds, duration - start)) * rate)).fill(.1);
    } };
    const request = async <T,>(message: Record<string, unknown>): Promise<T> => {
      if (message.kind === 'tagger') {
        taggerInputs.push((message.samples as Float32Array).length);
        if (failTagger) throw new Error('Model unavailable');
        return { 'cat:drums': [.3, .4, .5][taggerInputs.length - 1], 'cat:percussive': .1 } as T;
      }
      if (message.kind === 'rhythm' || message.kind === 'tonal') return { version: 2, durationSeconds: duration, analyzedSeconds: Math.min(60, duration), instruments: [], notes: [] } as T;
      if (message.kind === 'instruments') return { scores: { piano: .95 }, musicScore: .9 } as T;
      if (message.kind === 'jamendo') return { synthesizer: .7 } as T;
      return [{ group: 'source', label: 'piano', score: .6 }] as T;
    };
    const result = await analyzeDecodedMusic(decoder, request, { mode: 'full', tagger });
    // The sound description (timbre.ts) also reads 32 kHz audio, last of all; leave its excerpts out.
    const { timbreExcerpts } = await import('./timbre');
    const tagged = reads.filter(r => r[2] === 32000);
    return { result, reads: tagged.slice(0, tagged.length - timbreExcerpts(duration).length), taggerInputs };
  }
  it('scores the middle 30 s of a song as three padded 32 kHz windows and keeps the best', async () => {
    const { result, reads, taggerInputs } = await run(65);
    expect(reads.map(r => r[0])).toEqual([17.5, 27.5, 37.5]);
    expect(taggerInputs).toEqual([320000, 320000, 320000]);
    expect(result.tagger).toEqual({ revision: TAGGER_REVISION, windows: 3, scores: { 'cat:drums': .5, 'cat:percussive': .1 },
      windowScores: { 'cat:drums': [.3, .4, .5], 'cat:percussive': [.1, .1, .1] },
      intervals: [{ start: 17.5, end: 27.5 }, { start: 27.5, end: 37.5 }, { start: 37.5, end: 47.5 }] });
  });
  it('pads a short clip to one 10 s window', async () => {
    const { result, reads, taggerInputs } = await run(4);
    expect(reads).toEqual([[0, 4, 32000]]);
    expect(taggerInputs).toEqual([320000]);
    expect(result.tagger?.windows).toBe(1);
    expect(result.tagger).toMatchObject({ intervals: [{ start: 0, end: 4 }] });
  });
  it('leaves every tag to the other detectors when the tagger fails', async () => {
    const { result } = await run(30, true);
    expect(result.tagger).toBeUndefined();
    expect(result.notes).toContain(TAGGER_UNAVAILABLE);
  });
  it('does not run unless asked', async () => {
    const { result, taggerInputs } = await run(30, false, false);
    expect(taggerInputs).toEqual([]);
    expect(result.tagger).toBeUndefined();
  });
});

describe('trained tagger revision and synth bass', () => {
  it('keeps the policy revision short enough for stored results to survive', () => {
    // sanitizeTaggerAnalysis drops any stored result whose revision is longer than 120 characters.
    expect(TAGGER_REVISION.length).toBeLessThanOrEqual(120);
    expect(sanitizeTaggerAnalysis({ revision: TAGGER_REVISION, windows: 1, scores: { 'cat:drums': .5 } })).toBeDefined();
  });
  it('shows synth bass from the tagger on a clip over 2.25 s at its cutoff, not below it', () => {
    const t = threshold('cat:synth bass');
    expect(t).toBe(.7261);
    const effects = (a: MusicAnalysis) => confidentSoundSummary(a).filter(s => s.dimension === 'effect').map(s => s.label);
    expect(taggerDecisions({ revision: TAGGER_REVISION, windows: 1, scores: { 'cat:synth bass': .73 } }, 5)!.find(d => d.tag.output === 'cat:synth bass')!.shown).toBe(true);
    expect(taggerDecisions({ revision: TAGGER_REVISION, windows: 1, scores: { 'cat:synth bass': .72 } }, 5)!.find(d => d.tag.output === 'cat:synth bass')!.shown).toBe(false);
    expect(effects(track(5, { 'cat:synth bass': .73 }))).toContain('synth bass');
    expect(effects(track(5, { 'cat:synth bass': .72 }))).not.toContain('synth bass');
  });
});

describe('trained tagger vocal laugh', () => {
  it('shows vocal laugh from the tagger when the recalibrated score passes', () => {
    expect(threshold('cat:vocal laugh')).toBe(.95);
    const effects = (a: MusicAnalysis) => confidentSoundSummary(a).filter(s => s.dimension === 'effect').map(s => s.label);
    expect(taggerDecisions({ revision: TAGGER_REVISION, windows: 1, scores: { 'cat:vocal laugh': .95 } }, 5)!.find(d => d.tag.output === 'cat:vocal laugh')!.shown).toBe(true);
    expect(taggerDecisions({ revision: TAGGER_REVISION, windows: 1, scores: { 'cat:vocal laugh': .9499 } }, 5)!.find(d => d.tag.output === 'cat:vocal laugh')!.shown).toBe(false);
    expect(effects(track(5, { 'cat:vocal laugh': .95 }))).toContain('vocal laugh');
    expect(effects(track(5, { 'cat:vocal laugh': .9499 }))).not.toContain('vocal laugh');
  });
});

describe('trained tagger thunder', () => {
  it('shows thunder from the tagger at its round 33 cutoff, not below it', () => {
    expect(threshold('cat:thunder')).toBe(.0834);
    const effects = (a: MusicAnalysis) => confidentSoundSummary(a).filter(s => s.dimension === 'effect').map(s => s.label);
    expect(taggerDecisions({ revision: TAGGER_REVISION, windows: 1, scores: { 'cat:thunder': .09 } }, 5)!.find(d => d.tag.output === 'cat:thunder')!.shown).toBe(true);
    expect(taggerDecisions({ revision: TAGGER_REVISION, windows: 1, scores: { 'cat:thunder': .08 } }, 5)!.find(d => d.tag.output === 'cat:thunder')!.shown).toBe(false);
    expect(effects(track(5, { 'cat:thunder': .09 }))).toContain('thunder');
    expect(effects(track(5, { 'cat:thunder': .08 }))).not.toContain('thunder');
  });
});
