import { describe, expect, it } from 'vitest';
import type { DocNode } from '../model/types';
import { EMPTY_SAMPLE_QUERY as empty, parseSampleQuery, searchSamples, sampleLabels } from './sampleSearch';
import model from './genreEnergyModel.json';
import { GENRE_ENERGY_VERSION } from './genreEnergy';
import { TAGGER_REVISION } from './tagger';

const clip = (id: string, overrides: Partial<NonNullable<DocNode['audio']>> = {}): DocNode => ({
  id, kind: 'document', title: id, fileType: 'audio', topics: [], keywords: [], entities: [],
  wordCount: 0, cluster: -1, degree: 0, status: 'ok',
  audio: { version: 2, durationSeconds: 4, analyzedSeconds: 4, instruments: [], notes: [], ...overrides },
});
const tags = { source: ['voice'], production: ['vocal chops'], character: [] };
describe('retrieval of the displayed local tagging decisions', () => {
  const tagger = (scores: Record<string, number>) => ({ revision: TAGGER_REVISION, windows: 1, scores });
  it('keeps a displayed folder hint searchable without revealing the path or promoting it', () => {
    const n = clip('item.wav', { durationSeconds: 1, analyzedSeconds: 1, tagger: tagger({ 'cat:kick': .41 }) });
    n.path = 'private/kick/item.wav';
    expect(searchSamples([n], { ...empty, terms: ['kick'] })[0].reasons).toEqual(['Folder hint: kick']);
    expect(searchSamples([n], { ...empty, terms: ['kick'], confirmedOnly: true })).toEqual([]);
  });
  const profile = (label: string) => ({
    version: 1 as const, models: [], character: [], roles: [], disagreement: false,
    djTags: [{ group: 'source' as const, label, score: .9, model: 'Trained head' as const }],
  });
  it.each(['rejected', 'uncertain'] as const)('respects a %s hi-hat source even on legacy effect estimates', decision => {
    const review = { labelId: 'hi-hat', dimension: 'source' as const, decision, scope: 'track' as const,
      at: '2026-10-03T00:00:00Z', evidenceRunId: 'old' };
    for (const label of ['hi-hat', 'closed hi-hat']) {
      const soundProfile = { ...profile(label), djTags: [
        { group: 'production' as const, label, score: .95, model: 'Trained head' as const },
      ] };
      const original = clip('hi-hat.wav', { soundProfile });
      expect(sampleLabels(original)).toContainEqual({ label: 'hi-hat', source: 'estimated' });
      const reviewed = clip(original.title, { soundProfile, soundReviews: [review] });
      expect(sampleLabels(reviewed)).toEqual([]);
      for (const term of ['hi-hat', 'closed hi-hat']) {
        expect(searchSamples([reviewed], { ...empty, terms: [term] })).toEqual([]);
        expect(searchSamples([reviewed], { ...empty, exclude: [term] })).toHaveLength(1);
      }
    }
  });
  it('keeps manual-only labels and legacy aliases out of automatic estimates', () => {
    const soundProfile = {
      ...profile('guitar'), character: ['distorted'],
      djTags: [{ group: 'production' as const, label: 'reverse impact', score: .9 },
        { group: 'character' as const, label: 'saturated', score: .9 }],
    };
    const raw = clip('test.wav', { soundProfile });
    expect(sampleLabels(raw)).toEqual([]);
    const manual = clip('test.wav', { soundProfile,
      confirmedDjTags: { source: [], production: ['reverse effect'], character: ['distorted'] } });
    const terms = ['distorted', 'reverse effect'];
    expect(searchSamples([raw], { ...empty, terms })).toHaveLength(0);
    expect(searchSamples([manual], { ...empty, terms, confirmedOnly: true })).toHaveLength(1);
  });
  it('excludes blocked prompts before merging aliases, retaining tested evidence and explicit choices', () => {
    const soundProfile = { ...profile('guitar'), character: ['dry'], djTags: [
      { group: 'character' as const, label: 'filtered', score: .9, model: 'Music CLAP' as const },
      { group: 'character' as const, label: 'syncopated', score: .9, model: 'Music CLAP' as const },
      { group: 'production' as const, label: 'texture', score: .9, model: 'Music CLAP' as const },
      { group: 'production' as const, label: 'ambience', score: .9, model: 'Music CLAP' as const },
      { group: 'production' as const, label: 'synth stab', score: .9, model: 'Trained head' as const },
    ] };
    const raw = clip('neutral.wav', { soundProfile });
    expect(sampleLabels(raw)).toEqual([{ label: 'synth hit', source: 'estimated' }]);
    for (const term of ['dry', 'filtered', 'syncopated', 'texture', 'atmospheric pad', 'ambience']) {
      expect(searchSamples([raw], { ...empty, terms: [term] })).toEqual([]);
    }
    const saved = clip('neutral.wav', { soundProfile, confirmedDjTags: {
      source: [], production: ['ambience'], character: ['dry', 'filtered', 'syncopated'],
    } });
    const terms = ['dry', 'filtered', 'syncopated', 'ambience'];
    expect(searchSamples([saved], { ...empty, terms, confirmedOnly: true })).toHaveLength(1);
  });
  it('keeps a separate draft searchable as a suggestion when the matching prompt is blocked', () => {
    const soundProfile = { ...profile('guitar'), character: ['dry', 'distorted'], djTags: [
      { group: 'production' as const, label: 'texture', score: .9, model: 'Music CLAP' as const },
    ] };
    const terms = ['dry', 'distorted', 'atmospheric pad'];
    const n = clip('neutral.wav', { soundProfile, tagger: tagger({ 'cat:distorted': .99 }), copilotProperties: {
      model: 'draft', tags: { source: [], production: ['atmospheric pad'], character: ['dry', 'distorted'] },
    } });
    expect(searchSamples([n], { ...empty, terms })[0].reasons)
      .toEqual(terms.map(label => `AI-suggested property: ${label}`));
    expect(searchSamples([n], { ...empty, terms, confirmedOnly: true })).toEqual([]);
    const removed = clip('neutral.wav', { ...n.audio, soundTagFixes: [
      { dimension: 'character', label: 'dry', action: 'remove', at: '2026-12-13T00:00:00Z' },
    ] });
    expect(searchSamples([removed], { ...empty, terms: ['dry'] })).toEqual([]);
  });
  it('finds derived parents, keeping a missing parent distinct from a direct veto', () => {
    const soundProfile = { ...profile('guitar'), djTags: [
      { group: 'production' as const, label: 'snare', score: .9, model: 'Trained head' as const },
    ] };
    const n = clip('neutral.wav', { soundProfile, durationSeconds: 1, analyzedSeconds: 1,
      tagger: tagger({ 'cat:rain ambience': .95 }) });
    const terms = ['drums', 'ambience'];
    expect(searchSamples([n], { ...empty, terms })[0].reasons)
      .toEqual(terms.map(label => `Estimated from audio: ${label}`));
    const other = clip('neutral.wav', { soundProfile, tagger: tagger({ 'cat:drums': 0, 'cat:rain ambience': 0 }),
      copilotProperties: { model: 'draft', tags: { source: ['drums'], production: ['ambience'], character: [] } } });
    expect(searchSamples([other], { ...empty, terms: ['drums'] })).toEqual([]);
    expect(searchSamples([other], { ...empty, terms: ['ambience'] })[0].reasons)
      .toEqual(['AI-suggested property: ambience']);
  });
  it('finds a confirmed horn by the displayed name brass without matching brass synth', () => {
    const horn = clip('first.wav', { confirmedInstruments: ['horn'] });
    const synth = clip('second.wav', { confirmedDjTags: { source: [], production: ['brass synth'], character: [] } });
    const nodes = [horn, synth];
    expect(searchSamples(nodes, { ...empty, terms: ['brass'], confirmedOnly: true }).map(m => m.node.id))
      .toEqual([horn.id]);
    expect(searchSamples(nodes, { ...empty, exclude: ['brass'] }).map(m => m.node.id)).toEqual([synth.id]);
  });
  it('finds sounds heard by the tagger alone through their aliases without promoting them to confirmed tags', () => {
    const n = clip('neutral.wav', { tagger: tagger({ 'cat:violin / fiddle': .9, 'cat:cymbal': .9 }) });
    const terms = ['fiddle', 'cymbal hit'];
    expect(searchSamples([n], { ...empty, terms })[0].reasons)
      .toEqual(['Estimated from audio: violin', 'Estimated from audio: cymbals']);
    expect(searchSamples([n], { ...empty, exclude: ['violin'] })).toEqual([]);
    expect(searchSamples([n], { ...empty, terms, confirmedOnly: true })).toEqual([]);
  });
  it('does not revive a rejected native alias through the name or a suggestion, and leaves unrelated evidence alone', () => {
    const n = clip('guitar.wav', {
      soundProfile: profile('acoustic guitar'), tagger: tagger({ 'cat:guitar': 0 }),
      copilotProperties: { model: 'draft', tags: { source: ['electric guitar', 'flute'], production: [], character: [] } },
    });
    expect(sampleLabels(n)).toEqual([{ label: 'flute', source: 'suggested' }]);
    expect(searchSamples([n], { ...empty, terms: ['guitar'] })).toEqual([]);
    const corrected = { ...n, audio: { ...n.audio!, confirmedInstruments: ['guitar'] } };
    expect(searchSamples([corrected], { ...empty, terms: ['guitar'], confirmedOnly: true })[0].reasons)
      .toEqual(['Confirmed by you: guitar']);
  });
  it.each(['acoustic guitar.wav', 'electric_guitar.wav'])('keeps vetoed guitar hints out of search for %s', title => {
    const n = clip(title, { durationSeconds: 1, analyzedSeconds: 1, tagger: tagger({ 'cat:guitar': 0 }) });
    expect(searchSamples([n], { ...empty, terms: ['guitar'] })).toEqual([]);
    expect(searchSamples([n], { ...empty, exclude: ['guitar'] })).toHaveLength(1);
  });
  it('retains filename hints as such when the audio is inconclusive', () => {
    const n = clip('violin.wav', { tagger: tagger({ 'cat:violin / fiddle': .5 }) });
    expect(sampleLabels(n)).toEqual([]);
    expect(searchSamples([n], { ...empty, terms: ['violin'] })[0].reasons[0]).toMatch(/^Filename hint: violin/);
  });
  it('respects short keyboard agreement and leaves longer native-only decisions searchable', () => {
    const soundProfile = profile('piano');
    const scored = tagger({ piano: 0 });
    for (const n of [clip('piano.wav', { soundProfile, tagger: scored }), clip('piano.wav', { tagger: scored })]) {
      expect(searchSamples([n], { ...empty, terms: ['piano'] })).toEqual([]);
    }
    const song = clip('song.wav', { soundProfile, durationSeconds: 75, tagger: { ...tagger({ piano: 0 }), windows: 3 } });
    expect(sampleLabels(song)).toEqual([{ label: 'piano', source: 'estimated' }]);
  });
  it('does not return a gated one-shot head by itself if the tagger is unavailable', () => {
    const soundProfile = profile('guitar');
    expect(sampleLabels(clip('shot.wav', { soundProfile, durationSeconds: 2.25 }))).toEqual([]);
    expect(sampleLabels(clip('note.wav', { soundProfile }))).toEqual([{ label: 'guitar', source: 'estimated' }]);
  });
});
describe('sample assistant local retrieval', () => {
  it('ranks confirmed labels above filename hints and reports the distinction', () => {
    const result = searchSamples([clip('vocal chops.wav'), clip('confirmed', { confirmedDjTags: tags })], { ...empty, terms: ['vocal chops'] });
    expect(result.map(r => r.node.id)).toEqual(['confirmed', 'vocal chops.wav']);
    expect(result[0].reasons[0]).toContain('Confirmed by you');
    expect(result[1].reasons[0]).toContain('Filename hint');
  });
  it('does not let filename hints override an explicit negative correction', () => {
    const n = clip('vocal chops.wav', { confirmedDjTags: { source: [], production: [], character: [] } });
    expect(searchSamples([n], { ...empty, terms: ['vocal chops'] })).toEqual([]);
  });
  it('does not let automatic instruments override confirmed DJ labels', () => {
    const n = clip('confirmed', { confirmedDjTags: tags, instruments: [{ label: 'synthesizer', score: .99, status: 'likely' }] });
    expect(searchSamples([n], { ...empty, terms: ['synthesizer'] })).toEqual([]);
  });
  it('uses the latest source review over an earlier instrument confirmation', () => {
    const n = clip('stale instrument', { confirmedInstruments: ['synthesizer'], soundReviews: [{ labelId: 'synthesizer', dimension: 'source', decision: 'rejected', scope: 'track', at: '2026-10-03T00:00:00Z', evidenceRunId: 'old' }] });
    expect(searchSamples([n], { ...empty, terms: ['synthesizer'] })).toEqual([]);
  });
  it('requires reliable measured BPM rather than filename BPM', () => {
    const result = searchSamples([clip('128 bpm.wav'), clip('weak', { tempo: { bpm: 128, confidence: .1 } }), clip('measured', { tempo: { bpm: 128, confidence: .9 } })], { ...empty, minBpm: 120, maxBpm: 130 });
    expect(result.map(r => r.node.id)).toEqual(['measured']);
  });
  it('never reports a file-name BPM as a measured tempo', () => {
    const bpm = { ...empty, minBpm: 110, maxBpm: 130 };
    // Not analysed yet: the resolver accepts the name's tempo, but nothing was measured.
    const unanalysed: DocNode = { ...clip('loop_120bpm.wav'), audio: undefined };
    // Analysed, 4 s = two whole bars at 120 BPM, but the audio gave no tempo: the name is backed by length alone.
    const wholeBars = clip('loop_120bpm.wav');
    // The audio measured half time: the name's 120 is still not what was measured.
    const halfTime = clip('half_loop_120bpm.wav', { tempo: { bpm: 60, confidence: .9 } });
    expect(searchSamples([unanalysed, wholeBars, halfTime], bpm)).toEqual([]);
    const measured = clip('measured_loop_120bpm.wav', { tempo: { bpm: 121, confidence: .9 } });
    expect(searchSamples([unanalysed, wholeBars, measured], bpm).map(r => [r.node.id, r.reasons])).toEqual([['measured_loop_120bpm.wav', ['Measured tempo: 121.0 BPM']]]);
  });
  it('keeps one-shots out of measured-BPM results', () => {
    const hit = clip('kick one shot.wav', { durationSeconds: 0.4, analyzedSeconds: 0.4, tempo: { bpm: 120, confidence: .9 } });
    expect(searchSamples([hit], { ...empty, minBpm: 110, maxBpm: 130 })).toEqual([]);
  });
  it('does not call a file-name BPM a measured tempo when finding similar sounds', () => {
    const reference = clip('ref', { tempo: { bpm: 120, confidence: .9 }, confirmedDjTags: tags });
    const named = clip('loop_120bpm.wav', { confirmedDjTags: tags });
    const [match] = searchSamples([reference, named], { ...empty, similar: true }, 'ref');
    expect(match.node.id).toBe('loop_120bpm.wav');
    expect(match.reasons.join(' ')).not.toMatch(/Measured tempo/);
  });
  it('requires all terms and excludes unwanted labels', () => {
    const n = clip('good', { confirmedDjTags: tags });
    expect(searchSamples([n], { ...empty, terms: ['voice', 'vocal chops'] })).toHaveLength(1);
    expect(searchSamples([n], { ...empty, terms: ['voice', 'airy'] })).toHaveLength(0);
    expect(searchSamples([n], { ...empty, exclude: ['voice'] })).toHaveLength(0);
  });
  it('keeps unknown duration/key out of filtered results', () => {
    const n = clip('known'); const unknown = { ...n, id: 'unknown', audio: undefined };
    expect(searchSamples([n, unknown], { ...empty, maxSeconds: 5 }).map(r => r.node.id)).toEqual(['known']);
    expect(searchSamples([n], { ...empty, key: 'A minor' })).toHaveLength(0);
  });
  it('finds feature similarities without matching the reference or unrelated audio', () => {
    const result = searchSamples([clip('reference', { confirmedDjTags: tags }), clip('match', { confirmedDjTags: tags }), clip('unrelated')], { ...empty, similar: true }, 'reference');
    expect(result.map(r => r.node.id)).toEqual(['match']);
    expect(result[0].reasons[0]).toContain('Shared labels');
    expect(searchSamples([clip('one')], { ...empty, similar: true }, 'missing')).toEqual([]);
  });
  it('returns no results for a clarification, rather than broadening the search', () => {
    expect(searchSamples([clip('one')], { ...empty, clarification: 'Choose a reference.' })).toEqual([]);
  });
  it('rejects malformed, reversed or absent constraints and strips unknown fields', () => {
    expect(() => parseSampleQuery({ ...empty, maxSeconds: -1 })).toThrow();
    expect(() => parseSampleQuery({ ...empty, minBpm: 130, maxBpm: 100 })).toThrow();
    expect(() => parseSampleQuery({ terms: [] })).toThrow();
    expect(parseSampleQuery({ ...empty, path: '/private' })).toEqual(empty);
  });
});

it.each(['rejected','uncertain'] as const)('does not revive %s sources through DJ labels or filename hints',decision=>{
 const review={labelId:'piano',dimension:'source' as const,decision,scope:'track' as const,at:'2026-10-03T00:00:00Z',evidenceRunId:'run'};
 const node=clip('piano.wav',{confirmedDjTags:{source:['piano'],production:[],character:[]},soundReviews:[review]});
 expect(sampleLabels(node).some(t=>t.label==='piano')).toBe(false);
 expect(searchSamples([node],{...empty,terms:['piano']})).toEqual([]);
 const legacy=clip('piano.wav',{instruments:[{label:'piano',score:.99,status:'likely'}],soundReviews:[review]});
 expect(searchSamples([legacy],{...empty,terms:['piano']})).toEqual([]);
});
it('keeps explicit empty source corrections above filename hints',()=>{
 expect(searchSamples([clip('piano.wav',{confirmedInstruments:[]})],{...empty,terms:['piano']})).toEqual([]);
});
it('suppresses superseded automatic DJ source tags while retaining unrelated character',()=>{
 const node=clip('sound',{confirmedInstruments:['trumpet'],soundProfile:{djTags:[{group:'source',label:'piano',score:.9,model:'Music CLAP'},{group:'character',label:'bright',score:.9,model:'Music CLAP'}]} as NonNullable<DocNode['audio']>['soundProfile']});
 expect(sampleLabels(node).map(t=>t.label)).toEqual(['bright','trumpet']);
});

it('retains explicit human confirmation of a broad instrument',()=>{
 expect(sampleLabels(clip('sample',{confirmedDjTags:{source:['guitar'],production:[],character:[]}}))).toContainEqual({label:'guitar',source:'confirmed'});
});
it('does not revive a rejected source through an older AI suggestion',()=>{
 const node=clip('sample',{soundReviews:[{labelId:'piano',dimension:'source',decision:'rejected',scope:'track',at:'2026-10-03T00:00:00Z',evidenceRunId:'run'}],copilotProperties:{model:'test-model',tags:{source:['piano'],production:[],character:[]}}});
 expect(sampleLabels(node).some(t=>t.label==='piano')).toBe(false);
});

describe('recording-level genre and energy', () => {
  const genreScores = (label: string) => ({ version: GENRE_ENERGY_VERSION, scores: Object.fromEntries(model.genre.classes.map(c => [c, c === label ? .95 : .05 / (model.genre.classes.length - 1)])) });
  const tested = model.genre.classes.find((_, i) => model.genre.tested[i])!;
  const familyMember = model.genre.families.flatMap(f => f.members.filter(m => model.genre.thresholds[model.genre.classes.indexOf(m)] <= 1).map(m => ({ family: f.label, member: m })))[0];
  const track = (id: string, overrides: Partial<NonNullable<DocNode['audio']>>) => clip(id, { durationSeconds: 120, analyzedSeconds: 120, ...overrides });
  it('finds tracks by estimated genre, marking untested labels as maybe', () => {
    const result = searchSamples([track('a', { genreScores: genreScores(tested) }), track('b', { genreScores: genreScores(familyMember.member) })], { ...empty, terms: [tested.replaceAll('-', ' ').replace(' and ', ' & ')] });
    expect(result.map(r => r.node.id)).toEqual(['a']);
    expect(result[0].reasons[0]).toMatch(/^Estimated genre: /);
    const family = searchSamples([track('b', { genreScores: genreScores(familyMember.member) })], { ...empty, terms: [familyMember.family] });
    expect(family.map(r => r.node.id)).toEqual(['b']);
  });
  it('finds tracks by energy words', () => {
    const high = track('high', { energyScore: .99 }), low = track('low', { energyScore: .01 });
    expect(searchSamples([high, low], { ...empty, terms: ['high energy'] }).map(r => r.node.id)).toEqual(['high']);
    expect(searchSamples([high, low], { ...empty, terms: ['chill'] }).map(r => r.node.id)).toEqual(['low']);
  });
  it('ignores previews and confirmed-only searches', () => {
    expect(searchSamples([track('p', { stage: 'preview', energyScore: .99 })], { ...empty, terms: ['high energy'] })).toEqual([]);
    expect(searchSamples([track('c', { energyScore: .99 })], { ...empty, terms: ['high energy'], confirmedOnly: true })).toEqual([]);
  });
});
it('finds a merged look-alike tag under its surviving name',()=>{
  const n=clip('stab',{confirmedDjTags:{source:[],production:['synth stab'],character:[]}});
  expect(searchSamples([n],{...empty,terms:['synth hit']})).toHaveLength(1);
});

describe('cached merged source tags', () => {
  const profile = (both = false): NonNullable<DocNode['audio']>['soundProfile'] => ({
    version: 1, models: [], character: [], roles: [], disagreement: false,
    djTags: [{ group: 'source', label: 'turntable', score: .63, model: 'Trained head' },
      ...(both ? [{ group: 'production' as const, label: 'vinyl scratch', score: .94, model: 'Music CLAP' as const }] : [])],
  });
  it('shows the surviving name in labels and search reasons without mutating cached evidence', () => {
    const n = clip('cached', { soundProfile: profile() }), before = structuredClone(n.audio);
    expect(sampleLabels(n)).toEqual([{ label: 'vinyl scratch', source: 'estimated' }]);
    for (const term of ['turntable', 'vinyl scratch']) {
      expect(searchSamples([n], { ...empty, terms: [term] })[0].reasons).toEqual(['Estimated from audio: vinyl scratch']);
    }
    expect(n.audio).toEqual(before);
  });
  it('counts merged source/effect aliases once when scoring similar samples', () => {
    const reference = clip('reference', { soundProfile: profile() });
    const n = clip('cached', { soundProfile: profile(true) });
    expect(sampleLabels(n)).toEqual([{ label: 'vinyl scratch', source: 'estimated' }]);
    const result = searchSamples([reference, n], { ...empty, similar: true }, reference.id);
    expect(result[0].score).toBe(2);
    expect(result[0].reasons).toEqual(['Shared labels: vinyl scratch (includes estimates)']);
  });
  it.each(['rejected', 'uncertain'] as const)('does not revive a %s merged label through either review dimension', decision => {
    for (const [dimension, labelId] of [['source', 'turntable'], ['effect', 'vinyl scratch']] as const) {
      const n = clip('turntable vinyl scratch.wav', { soundProfile: profile(true), soundReviews: [
        { dimension, labelId, decision, scope: 'track', at: '2026-10-10T12:00:00Z', evidenceRunId: 'old' },
      ] });
      expect(sampleLabels(n)).toEqual([]);
      for (const term of ['turntable', 'vinyl scratch']) expect(searchSamples([n], { ...empty, terms: [term] })).toEqual([]);
    }
  });
  it('keeps confirmation and suggestion provenance under the surviving label', () => {
    const confirmed = clip('confirmed', { soundProfile: profile(true), soundReviews: [
      { dimension: 'source', labelId: 'turntable', decision: 'confirmed', scope: 'track', at: '2026-10-10T12:00:00Z', evidenceRunId: 'old' },
    ] });
    expect(sampleLabels(confirmed)).toEqual([{ label: 'vinyl scratch', source: 'confirmed' }]);
    expect(searchSamples([confirmed], { ...empty, terms: ['vinyl scratch'], confirmedOnly: true })[0].reasons).toEqual(['Confirmed by you: vinyl scratch']);
    const suggested = clip('suggested', { copilotProperties: { model: 'old', tags: { source: ['turntable'], production: ['vinyl scratch'], character: [] } } });
    expect(sampleLabels(suggested)).toEqual([{ label: 'vinyl scratch', source: 'suggested' }]);
  });
  it('applies target-group corrections while leaving ordinary source snapshots independent', () => {
    expect(sampleLabels(clip('cached', { soundProfile: profile(), confirmedDjTags: { source: [], production: [], character: [] } }))).toEqual([]);
    expect(sampleLabels(clip('cached', { soundProfile: profile(), confirmedInstruments: ['piano'] }))).toEqual([
      { label: 'vinyl scratch', source: 'estimated' }, { label: 'piano', source: 'confirmed' },
    ]);
  });
});
