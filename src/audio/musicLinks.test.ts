import { describe, expect, it } from 'vitest';
import type { DocNode } from '../model/types';
import type { MusicAnalysis } from './musicTypes';
import { sanitizeMusicAnalysis } from './musicTypes';
import { buildMusicEdges, musicPairEdges, refreshMusicEdges, soundsLike, MUSIC_NEIGHBOR_LIMIT, MUSIC_NEIGHBORS_PER_KIND } from './musicLinks';
import { instrumentScores } from './instrumentLabels';
import { sanitizeGraphExport } from '../persistence/validateImport';
import { createRecognition } from './recognition';
import center from './soundAlikeCenter.json';
const node = (id: string, features: Partial<MusicAnalysis> = {}): DocNode => ({ id, title: 'same filename', kind: 'document', fileType: 'audio', wordCount: 0, topics: [], entities: [], keywords: [], degree: 0, cluster: 0, status: 'ok', audio: { version: 2, durationSeconds: 100, analyzedSeconds: 60, instruments: [], notes: [], ...features } });
const tempo = (bpm: number, confidence = 0.9) => ({bpm, confidence});
const key = (tonic: number, mode: 'major' | 'minor' = 'major', strength = 0.9) => ({tonic, mode, strength});
describe('musical relationships', () => {
  it('matches equivalent sharp and flat names while preserving their spelling in explanations', () => {
    // A name key counts only when the audio's key estimate agrees (same notes), so both estimates find E♭ minor.
    const a = { ...node('a', { key: key(3, 'minor') }), path: 'Bleacher_D#m.wav' };
    const b = { ...node('b', { key: key(3, 'minor') }), path: 'other_Ebm.wav' };
    const edges = musicPairEdges(a, b);
    expect(edges).toHaveLength(1);
    expect(edges[0].kind).toBe('key');
    expect(edges[0].evidence[0]).toContain('D♯ minor and E♭ minor');
    expect(musicPairEdges(a, { ...node('c'), path: 'other_Em.wav' })).toHaveLength(0);
  });
  it('uses saved corrections for links without presenting them as model detections', () => {
    const confirmedInstruments = ['synthesizer'];
    const a = node('a', { confirmedInstruments, instruments: [{ label: 'gong', score: 0.9, status: 'likely' }] });
    const b = node('b', { confirmedInstruments });
    expect(musicPairEdges(a, b)[0].evidence[0]).toContain('Confirmed by you on both tracks');
    expect(musicPairEdges(a, node('c', { instruments: [{ label: 'gong', score: 0.9, status: 'likely' }] }))).toEqual([]);
    const restored = sanitizeMusicAnalysis({ ...a.audio, confirmedInstruments: ['synthesizer', 'synthesizer', 'made up', 12] });
    expect(restored?.confirmedInstruments).toEqual(['synthesizer']);
    expect(restored?.instruments[0].label).toBe('gong');
  });
  it('links close tempos regardless of key or instrument and reports actual BPM', () => {
    const edges = musicPairEdges(node('a',{tempo:tempo(118)}),node('b',{tempo:tempo(121)}));
    expect(edges.map(e=>e.kind)).toEqual(['tempo']);expect(edges[0].evidence[0]).toContain('118.0 and 121.0');
  });
  it('labels half time explicitly and excludes uncertain tempo', () => {
    const half = musicPairEdges(node('a',{tempo:tempo(60)}),node('b',{tempo:tempo(120)}));
    expect(half[0].evidence[0]).toContain('Half/double-time');
    expect(half[0].weight).toBeLessThan(musicPairEdges(node('a',{tempo:tempo(120)}),node('b',{tempo:tempo(120)}))[0].weight);
    expect(musicPairEdges(node('a',{tempo:tempo(120,0.2)}),node('b',{tempo:tempo(120)}))).toHaveLength(0);
  });
  it('links same, relative, and neighboring keys but not unrelated or uncertain keys', () => {
    const a=node('a',{key:key(0)});
    for(const k of [key(0),key(9,'minor'),key(5),key(7)]) expect(musicPairEdges(a,node('b',{key:k})).map(e=>e.kind)).toEqual(['key']);
    for(const k of [key(6),key(0,'major',0.3)]) expect(musicPairEdges(a,node('b',{key:k}))).toHaveLength(0);
  });
  it('links tracks that share tags the panel lists, ranked below confirmed matches', () => {
    const tagged = (id: string, tags: { group: 'character' | 'production'; label: string; score: number; model?: 'Trained head' | 'Trained head (maybe)' }[]) =>
      node(id, { soundProfile: { version: 1, character: [], roles: [], disagreement: false, models: [], djTags: tags.map(t => ({ model: 'Trained head', ...t })) } as MusicAnalysis['soundProfile'] });
    const a = tagged('a', [{ group: 'character', label: 'bright', score: .9 }, { group: 'production', label: 'vinyl scratch', score: .8 }]);
    const b = tagged('b', [{ group: 'character', label: 'bright', score: .7 }, { group: 'production', label: 'vinyl scratch', score: .6 }]);
    const [edge] = musicPairEdges(a, b);
    expect(edge).toMatchObject({ kind: 'sound' });
    expect(edge.evidence[0]).toContain('bright (character), vinyl scratch (production / effect)');
    expect(edge.evidence[0]).toContain('Not confirmed by you');
    expect(edge.weight).toBeLessThan(.85);
    // A specific maybe-level effect still links below likely evidence. A lone
    // broad maybe-level character is insufficient without another useful clue.
    const maybe = musicPairEdges(a, tagged('d', [{ group: 'production', label: 'vinyl scratch', score: .9, model: 'Trained head (maybe)' }]))[0];
    expect(maybe.kind).toBe('sound');
    expect(maybe.weight).toBeLessThan(edge.weight);
    // The candidate search finds tag-only pairs too.
    expect(buildMusicEdges([a, b]).map(e => e.kind)).toEqual(['sound']);
  });
  it('links machine source tags the panel lists, but marks them unconfirmed and weaker than confirmed instruments', () => {
    const source = (id: string) => node(id, {
      recognition: createRecognition(100, 'full'),
      instruments: [{ label: 'piano', score: .99, status: 'likely' }],
      soundProfile: { version: 1, character: [], roles: [], disagreement: false, models: [], djTags: [{ group: 'source', label: 'piano', score: .9, model: 'Trained head' }] } as MusicAnalysis['soundProfile'],
    });
    const [edge] = musicPairEdges(source('a'), source('b'));
    expect(edge.kind).toBe('instrument');
    expect(edge.evidence[0]).toContain('model estimates or untested guesses');
    expect(edge.weight).toBeLessThan(.85);
  });
  it('weights listed tag links by origin, not by raw similarity', () => {
    const tagged = (id: string, tags: { group: 'character'; label: string; score: number; model?: 'Trained head' | 'Music CLAP' }[]) =>
      node(id, { soundProfile: { version: 1, character: [], roles: [], disagreement: false, models: [], djTags: tags.map(t => ({ model: 'Trained head' as const, ...t })) } as MusicAnalysis['soundProfile'] });
    const mixed = (id: string) => tagged(id, [{ group: 'character', label: 'bright', score: .51 }, { group: 'character', label: 'bright', score: .95, model: 'Music CLAP' }]);
    const tested = (id: string) => tagged(id, [{ group: 'character', label: 'bright', score: .51 }]);
    expect(musicPairEdges(mixed('a'), mixed('b'))[0].weight).toBe(musicPairEdges(tested('c'), tested('d'))[0].weight);
    expect(musicPairEdges(mixed('a'), mixed('b'))[0].weight).toBeCloseTo(.7);
  });
  it('links shared instruments independently and ignores low-score guesses', () => {
    const a=node('a',{instruments:[{label:'piano',score:0.9,status:'likely'}]});
    expect(musicPairEdges(a,node('b',{instruments:[{label:'piano',score:0.8,status:'likely'}]}))[0].kind).toBe('instrument');
    expect(musicPairEdges(a,node('b',{instruments:[{label:'piano',score:0.1,status:'possible'}]}))).toHaveLength(0);
  });
  it('uses independent multi-label scores and excludes generic Music labels', () => {
    const scores=instrumentScores([2,2,20],{'0':'Piano','1':'Drum kit','2':'Music'});
    expect(scores.piano).toBeGreaterThan(0.8);expect(scores['drum kit']).toBeGreaterThan(0.8);expect(scores).not.toHaveProperty('Music');
  });
  it('requires specific reliable instruments rather than weak guesses, families, or older scans', () => {
    const a = node('a', { instruments: [{ label: 'piano', score: 0.9, status: 'likely' }] });
    expect(musicPairEdges(a, node('b', { instruments: [{ label: 'piano', score: 0.7, status: 'possible' }] }))).toEqual([]);
    expect(musicPairEdges(a, node('b', { version: 1, instruments: [{ label: 'piano', score: 0.9 }] }))).toEqual([]);
    const family = { instruments: [{ label: 'brass instrument', score: 0.9, status: 'likely' as const }] };
    expect(musicPairEdges(node('a', family), node('b', family))).toEqual([]);
    expect(musicPairEdges(node('a', { instruments: [{ label: 'cello', score: 0.9, status: 'likely' }] }), node('b', { instruments: [{ label: 'violin / fiddle', score: 0.9, status: 'likely' }] }))).toEqual([]);
  });
  it('does not create synth relationships from matching weak suggestions', () => {
    const instruments = [{ label: 'synthesizer', status: 'possible' as const, score: 0.115 }];
    expect(musicPairEdges(node('a', { instruments }), node('b', { instruments }))).toEqual([]);
  });
  it('never links matching filenames without audio evidence', () => expect(musicPairEdges(node('a'),node('b'))).toEqual([]));
  it('keeps relation types distinct and bounded for large groups', () => {
    const nodes=Array.from({length:40},(_,i)=>node(String(i),{tempo:tempo(120),key:key(0),instruments:[{label:'piano',score:0.9,status:'likely'}]}));
    const edges=buildMusicEdges(nodes);expect(new Set(edges.map(e=>e.kind)).size).toBe(3);
    expect(edges.length).toBeLessThanOrEqual(40*6*3);
    expect(new Set(edges.map(e=>e.id)).size).toBe(edges.length);
  });
  it('round trips feature estimates and typed relationships safely', () => {
    const nodes=[node('a',{key:key(0)}),node('b',{key:key(0)})];
    const exported=sanitizeGraphExport({version:1,nodes,edges:buildMusicEdges(nodes)});
    expect(exported.nodes[0].audio?.key).toEqual(key(0));expect(exported.edges[0].kind).toBe('key');
    expect(sanitizeMusicAnalysis({...nodes[0].audio,tempo:{bpm:Infinity,confidence:1}})?.tempo).toBeUndefined();
    expect(sanitizeMusicAnalysis({...nodes[0].audio,key:{tonic:99,mode:'major',strength:1}})?.key).toBeUndefined();
  });
});
it('does not equate a repeated pitch with a confirmed musical key', () => {
  expect(musicPairEdges(node('a', { detectedPitch: { pitchClass: 2, confidence: 0.95 } }), node('b', { key: key(2, 'minor') }))).toEqual([]);
});

it('uses name tags for relationships while preserving conflicting audio estimates', () => {
  // a's audio key is F major, the relative major of its name's D minor (same notes), so the name key is backed.
  const a = { ...node('a', { tempo: tempo(70), key: key(5, 'major') }), path: 'Synths/Action_Dm_140.wav' };
  // b's estimate is missing, but it lasts exactly 8 bars at 140 BPM, so the audio backs its name; a's 70 BPM estimate
  // is half time of its name. A name BPM the audio does not back is not used (see the bug-hunt test below).
  const b = { ...node('b', { durationSeconds: 8 * 240 / 140, key: key(2, 'minor') }), path: 'Synths/Other_Dm_140.wav' };
  const edges = musicPairEdges(a, b);
  expect(edges.map(e => e.kind)).toEqual(['tempo', 'key', 'instrument']);
  expect(edges.every(e => e.evidence[0].includes('Name tags are not verified audio detections'))).toBe(true);
  expect(edges[0].evidence[0]).toContain('140.0 and 140.0');
  expect(a.audio?.tempo?.bpm).toBe(70);
  expect(a.audio?.key?.tonic).toBe(5);
});
it('keeps user-confirmed instruments above folder clues', () => {
  const a = { ...node('a', { confirmedInstruments: ['trumpet'] }), path: 'Synths/clip.wav' };
  const b = { ...node('b'), path: 'Synths/other.wav' };
  expect(musicPairEdges(a, b)).toEqual([]);
});
it('keeps name-derived instrument links after an unsure machine-label review', () => {
  const review = { dimension: 'source' as const, labelId: 'oboe', decision: 'uncertain' as const, scope: 'track' as const, at: '2026-10-03T00:00:00Z', evidenceRunId: 'run' };
  const a = { ...node('a', { soundReviews: [review] }), path: 'Piano Loop.wav' };
  const b = { ...node('b'), path: 'Piano Hit.wav' };
  const edges = musicPairEdges(a, b);
  expect(edges.map(e => e.kind)).toContain('instrument');
  expect(edges.find(e => e.kind === 'instrument')?.evidence[0]).toContain('piano');
});
it('links strong voice detections without promoting uncertain vocal guesses', () => {
 const a=node('a',{instruments:[{label:'voice',score:.93,status:'likely'}]});
 const b=node('b',{instruments:[{label:'voice',score:.88,status:'likely'}]});
 expect(musicPairEdges(a,b)[0].evidence[0]).toContain('Shared instruments: voice');
 expect(musicPairEdges(a,node('c',{instruments:[{label:'voice',score:.7,status:'possible'}]}))).toEqual([]);
 expect(sanitizeMusicAnalysis(a.audio)?.instruments[0].label).toBe('voice');
});
it('does not restore an explicitly rejected or uncertain source through filename hints',()=>{
 for(const decision of ['rejected','uncertain'] as const) {
  const a={...node('a',{soundReviews:[{dimension:'source',labelId:'piano',decision,scope:'track',at:'2026-10-03T00:00:00Z',evidenceRunId:'r'}]}),path:'piano.wav'};
  expect(musicPairEdges(a,{...node('b'),path:'piano.wav'}).filter(e=>e.kind==='instrument')).toEqual([]);
 }
});
it('uses explicit DJ corrections over filename hints and raw instrument guesses',()=>{
 const a={...node('a',{confirmedDjTags:{source:[],production:[],character:[]},instruments:[{label:'piano',score:.99,status:'likely'}]}),path:'piano.wav'};
 const b={...node('b'),path:'piano.wav'};
 expect(musicPairEdges(a,b).filter(edge=>edge.kind==='instrument')).toEqual([]);
 const confirmed={...node('confirmed',{confirmedDjTags:{source:['piano'],production:[],character:[]}}),path:'synth.wav'};
 expect(musicPairEdges(confirmed,node('other',{confirmedDjTags:{source:['piano'],production:[],character:[]}})).find(edge=>edge.kind==='instrument')?.evidence[0]).toContain('Confirmed by you on both tracks');
});

const reviewed = (production: string[] = [], character: string[] = []) => ({ source: [], production, character });
it('matches reviewed effects and character without matching unsupported or unknown properties', () => {
  const a = node('a', { confirmedDjTags: reviewed(['riser'], ['metallic']) });
  const b = node('b', { confirmedDjTags: reviewed(['riser'], ['metallic']) });
  const edge = musicPairEdges(a,b).find(e=>e.kind==='sound')!;
  expect(edge.evidence[0]).toContain('riser (production / effect)');
  expect(edge.evidence[0]).toContain('metallic (character)');
  expect(musicPairEdges(a,node('unknown'))).toEqual([]);
  expect(musicPairEdges(a,node('different',{confirmedDjTags:reviewed(['impact'],['warm'])}))).toEqual([]);
  const raw = node('raw',{soundProfile:{version:1,character:['metallic'],roles:[],disagreement:false,models:[],djTags:[{group:'production',label:'riser',score:.99}]}});
  const estimated = musicPairEdges(a,raw).find(e=>e.kind==='sound')!;
  expect(estimated.weight).toBeLessThan(.85);
  expect(estimated.evidence[0]).toContain('Not confirmed by you');expect(estimated.evidence[0]).toContain('untested model guess');
});
it('latest rejected and unsure reviews invalidate links and confirmation restores them', () => {
  const a = node('a', { confirmedDjTags: reviewed([], ['metallic']) });
  const b = node('b', { confirmedDjTags: reviewed([], ['metallic']) });
  const initial = buildMusicEdges([a,b]);
  expect(initial).toHaveLength(1);
  for(const decision of ['rejected','uncertain'] as const) {
    const review = {dimension:'character' as const,labelId:'metallic',decision,scope:'track' as const,at:'2026-10-04T00:00:00Z',evidenceRunId:'r'};
    const changed = {...a,audio:{...a.audio!,soundReviews:[review]}};
    expect(refreshMusicEdges([changed,b],initial)).toEqual([]);
    expect(refreshMusicEdges([{...changed,audio:{...changed.audio,soundReviews:[review,{...review,decision:'confirmed'}]}},b],initial)).toHaveLength(1);
  }
});
it.each(['rejected', 'uncertain'] as const)('removes cymbal sound edges after a source-alias %s review', decision => {
  const cymbal = (id: string) => node(id, { soundProfile: { version: 1, character: [], roles: [], models: [], disagreement: false,
    djTags: [{ group: 'production', label: 'cymbal', score: .9, model: 'Trained head' }] } });
  const a = cymbal('a'), b = cymbal('b');
  const initial = musicPairEdges(a, b);
  // A shown cymbal also shows the drums umbrella, so the two tracks share an instrument too.
  expect(initial).toMatchObject([{ kind: 'instrument', weight: .7 }, { kind: 'sound', weight: .7 }]);
  const blocked = { ...a, audio: { ...a.audio!, soundReviews: [{ dimension: 'source' as const, labelId: 'cymbals', decision,
    scope: 'track' as const, at: '2026-10-07T12:00:00Z', evidenceRunId: 'old' }] } };
  expect(musicPairEdges(blocked, b)).toEqual([]);
  expect(refreshMusicEdges([blocked, b], initial)).toEqual([]);
  const confirmed = { ...blocked, audio: { ...blocked.audio, soundReviews: [...blocked.audio.soundReviews,
    { ...blocked.audio.soundReviews[0], dimension: 'effect' as const, labelId: 'cymbal', decision: 'confirmed' as const }] } };
  // A hand-confirmed cymbal shows as picked, without the drums umbrella; b's model cymbal still shows drums alone.
  expect(musicPairEdges(confirmed, b)).toMatchObject([{ kind: 'sound', weight: .7 }]);
});
it.each(['rejected', 'uncertain', 'confirmed'] as const)('preserves the latest %s cymbal review through analysis and graph round trips', decision => {
  const first = { dimension: 'source' as const, labelId: 'cymbals', decision: 'confirmed' as const,
    scope: 'track' as const, at: '2026-10-07T12:00:00Z', evidenceRunId: 'same-run' };
  const latest = { ...first, dimension: 'effect' as const, labelId: 'cymbal hit', decision };
  const cymbal = (id: string) => node(id, { soundReviews: [first, latest],
    soundProfile: { version: 1, character: [], roles: [], models: [], disagreement: false,
      djTags: [{ group: 'production', label: 'cymbal', score: .9, model: 'Trained head' }] } });
  const a = cymbal('a'), b = cymbal('b');
  const expectedReviews = [first, { ...latest, labelId: 'cymbal' }];
  const restoredAudio = sanitizeMusicAnalysis(JSON.parse(JSON.stringify(a.audio)))!;
  expect(restoredAudio.soundReviews).toEqual(expectedReviews);
  const imported = sanitizeGraphExport(JSON.parse(JSON.stringify({ version: 1, nodes: [a, b], edges: musicPairEdges(a, b) })));
  expect(imported.nodes.map(n => n.audio?.soundReviews)).toEqual([expectedReviews, expectedReviews]);
  const edges = musicPairEdges(imported.nodes[0], imported.nodes[1]);
  if (decision === 'confirmed') expect(edges).toMatchObject([{ kind: 'sound', weight: .85 }]);
  else expect(edges).toEqual([]);
});
it('preserves document and authored edges and de-duplicates refreshes', () => {
  const a=node('a',{tempo:tempo(120)}); const b=node('b',{tempo:tempo(120)});
  const doc={...node('doc'),fileType:'txt' as const,audio:undefined};
  const manual={id:'manual',source:'a',target:'b',kind:'reference' as const,authored:true,weight:1,evidence:['mine']};
  const semantic={id:'semantic',source:'a',target:'doc',kind:'semantic' as const,weight:.8,evidence:[]};
  const edges=refreshMusicEdges([a,b,doc],[manual,semantic]);
  expect(refreshMusicEdges([a,b,doc],edges)).toEqual(edges);
  expect(edges).toContain(manual); expect(edges).toContain(semantic);
  expect(edges.filter(e=>e.kind==='tempo')).toHaveLength(1);
});
it('bounds both endpoints, keeps ordering deterministic, and handles tiny buckets', () => {
  const nodes=Array.from({length:120},(_,i)=>node(String(i),{tempo:tempo(120),key:key(i%12),confirmedInstruments:['piano'],confirmedDjTags:reviewed([],['metallic'])}));
  const edges=buildMusicEdges(nodes);
  expect(buildMusicEdges([...nodes].reverse())).toEqual(edges);
  for(const n of nodes) {
    const incident=edges.filter(e=>e.source===n.id||e.target===n.id);
    expect(new Set(incident.map(e=>e.source===n.id?e.target:e.source)).size).toBeLessThanOrEqual(MUSIC_NEIGHBOR_LIMIT);
    for(const kind of ['tempo','key','instrument','sound']) expect(incident.filter(e=>e.kind===kind).length).toBeLessThanOrEqual(MUSIC_NEIGHBORS_PER_KIND);
  }
  expect(buildMusicEdges([nodes[0]])).toEqual([]);
  expect(buildMusicEdges(nodes.slice(0,2)).length).toBeGreaterThan(0);
});
it('weights audio confidence and name hints below reviewed instruments', () => {
  const named={...node('named'),path:'Piano.wav'};
  const confirmed=node('confirmed',{confirmedInstruments:['piano']});
  expect(musicPairEdges(named,confirmed)[0].weight).toBe(.45);
  expect(musicPairEdges(named,confirmed)[0].evidence[0]).toContain('instrument hints');
  expect(musicPairEdges(node('a',{tempo:tempo(120,.5)}),node('b',{tempo:tempo(120,.9)}))[0].weight).toBe(.5);
  for(const bad of [NaN,Infinity,0,-120]) expect(musicPairEdges(node('a',{tempo:tempo(bad)}),node('b',{tempo:tempo(bad)}))).toEqual([]);
});
it('round trips reviewed sound relationships and prevents stale imported edges', () => {
 const nodes=[node('a',{confirmedDjTags:reviewed([],['metallic'])}),node('b',{confirmedDjTags:reviewed([],['metallic'])})];
 const restored=sanitizeGraphExport(JSON.parse(JSON.stringify({version:1,nodes,edges:buildMusicEdges(nodes)})));
 expect(restored.edges[0].kind).toBe('sound');
 expect(refreshMusicEdges(restored.nodes,restored.edges)).toEqual(restored.edges);
});

describe('sounds-alike links', () => {
  const unit = (hot: number[]) => { const v = new Array(512).fill(0); hot.forEach((i, k) => { v[i] = 1 - k * .01; }); const n = Math.hypot(...v); return v.map(x => x / n); };
  it('links near-identical audio fingerprints with no shared labels, and leaves unrelated audio alone', () => {
    const a = node('a', { embedding: unit([1, 2, 3]) });
    const b = node('b', { embedding: unit([1, 2, 3, 4]) });
    const c = node('c', { embedding: unit([300, 301, 302]) });
    const edges = buildMusicEdges([a, b, c]).filter(e => e.kind === 'similar');
    expect(edges).toHaveLength(1);
    expect([edges[0].source, edges[0].target].sort()).toEqual(['a', 'b']);
    expect(edges[0].weight).toBeGreaterThan(.8);
    expect(musicPairEdges(a, c)).toEqual([]);
  });
});

describe('links follow the Sounds and Other model guesses lists', () => {
  const guessed = (id: string) => node(id, { soundProfile: { version: 1, character: [], roles: [], disagreement: false, models: [], djTags: [{ group: 'production', label: 'synth bass', score: .3 }, { group: 'character', label: 'rhythmic stabs', score: .3 }, { group: 'source', label: 'synthesizer', score: .3 }] } });
  it('links two sounds that share an untested guess, at a weaker strength than confirmed labels', () => {
    const edges = musicPairEdges(guessed('a'), guessed('b'));
    const sound = edges.find(e => e.kind === 'sound')!;
    expect(sound.evidence[0]).toContain('synth bass (production / effect)');
    expect(sound.evidence[0]).toContain('rhythmic stabs (character)');
    expect(sound.weight).toBeLessThan(.5);
    const instrument = edges.find(e => e.kind === 'instrument')!;
    expect(instrument.evidence[0]).toContain('synthesizer');
    expect(instrument.weight).toBeLessThan(.5);
  });
  it('does not link sounds whose lists share nothing', () => {
    const other = node('c', { soundProfile: { version: 1, character: [], roles: [], disagreement: false, models: [], djTags: [{ group: 'production', label: 'riser', score: .3 }] } });
    expect(musicPairEdges(guessed('a'), other).filter(e => e.kind === 'sound' || e.kind === 'instrument')).toEqual([]);
  });
});

/** Unit vectors around a few distinct directions, with small deterministic noise. */
function fingerprint(group: number, member: number): number[] {
  let seed = group * 7919 + member * 104729 + 1;
  const noise = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 - .5; };
  const v = Array.from({ length: 512 }, (_, i) => (Math.floor(i / 64) === group ? 1 : 0) + .6 * noise());
  const n = Math.hypot(...v);
  return v.map(x => x / n);
}
const sounding = (id: string, group: number, member: number, extra: Partial<MusicAnalysis> = {}) => node(id, { embedding: fingerprint(group, member), ...extra });
describe('sound-alike links: reasons and scale', () => {
  it('links tracks that sound alike, explains why, and leaves different sounds apart', () => {
    const nodes = [0, 1, 2].flatMap(g => [0, 1, 2].map(m => sounding(`g${g}m${m}`, g, m)));
    const edges = buildMusicEdges(nodes);
    const similar = edges.filter(e => e.kind === 'similar');
    expect(similar.length).toBeGreaterThan(0);
    for (const e of similar) expect(e.source.slice(0, 2)).toBe(e.target.slice(0, 2));
    expect(similar[0].evidence[0]).toMatch(/^Sounds alike: the two recordings' sound fingerprints are \d+% similar\./);
    expect(buildMusicEdges([...nodes].reverse())).toEqual(edges);
  });
  it('names the tested tags and confirmations both tracks share', () => {
    const tags = { confirmedDjTags: { source: [], production: ['riser'], character: ['metallic'] } };
    const edge = buildMusicEdges([sounding('a', 0, 0, tags), sounding('b', 0, 1, tags), sounding('c', 3, 0)]).find(e => e.kind === 'similar')!;
    expect([edge.source, edge.target]).toEqual(['a', 'b']);
    expect(edge.evidence[0]).toContain('Both also have: riser (production / effect), metallic (character), confirmed by you on both tracks.');
  });
  it('says "some confirmed by you" when a shared tag is confirmed on one track only', () => {
    const tags = { confirmedDjTags: { source: [], production: ['riser'], character: [] } };
    const edge = buildMusicEdges([sounding('a', 0, 0, tags), sounding('b', 0, 1, { soundProfile: { version: 1, character: [], roles: [], disagreement: false, models: [], djTags: [{ group: 'production', label: 'riser', score: .9, model: 'Trained head' }] } })]).find(e => e.kind === 'similar');
    expect(edge!.evidence[0]).toContain('riser (production / effect), some confirmed by you.');
  });
  it('keeps tempo and file-name links between tracks that sound different', () => {
    const beat = { tempo: tempo(120), key: key(0) };
    const nodes = [sounding('a0', 0, 0, beat), sounding('a1', 0, 1), sounding('a2', 0, 2), sounding('b0', 1, 0, beat), sounding('b1', 1, 1), sounding('b2', 1, 2)];
    expect(buildMusicEdges(nodes).filter(e => e.source === 'a0' && e.target === 'b0').map(e => e.kind)).toEqual(['tempo', 'key']);
    // Loops cut to 8 bars at 140 BPM: the audio length backs the tempo in their names.
    const loop = (n: DocNode): DocNode => ({ ...n, audio: { ...n.audio!, durationSeconds: 8 * 240 / 140 } });
    const named = buildMusicEdges([{ ...loop(sounding('x', 0, 0)), path: 'Drums/Kick Loop 140bpm.wav' }, { ...loop(sounding('y', 1, 0)), path: 'Drums/Snare Loop 140bpm.wav' }]);
    expect(named.map(e => e.kind)).toEqual(['tempo']);
  });
  it('keeps each track within its sound-alike budget', () => {
    const nodes = Array.from({ length: 60 }, (_, i) => sounding(String(i).padStart(2, '0'), i % 4, i));
    const edges = buildMusicEdges(nodes);
    for (const n of nodes) expect(edges.filter(e => e.kind === 'similar' && (e.source === n.id || e.target === n.id)).length).toBeLessThanOrEqual(MUSIC_NEIGHBORS_PER_KIND);
  });
  it('stays bounded and deterministic for libraries too large to compare every pair', () => {
    const nodes = Array.from({ length: 1200 }, (_, i) => sounding(String(i).padStart(4, '0'), i % 8, i));
    const started = performance.now();
    const edges = buildMusicEdges(nodes);
    expect(performance.now() - started).toBeLessThan(20000);
    const similar = edges.filter(e => e.kind === 'similar');
    expect(similar.length).toBeGreaterThan(nodes.length / 2);
    for (const e of similar) expect(Number(e.source) % 8).toBe(Number(e.target) % 8);
  });
  it('stays fast when many tracks share one fingerprint', () => {
    const same = fingerprint(0, 0);
    const nodes = Array.from({ length: 3000 }, (_, i) => node(String(i).padStart(4, '0'), { embedding: same }));
    const started = performance.now();
    const similar = buildMusicEdges(nodes).filter(e => e.kind === 'similar');
    expect(performance.now() - started).toBeLessThan(20000);
    expect(similar.length).toBeGreaterThan(0);
  });
});

describe('sound-alike score: centered fingerprints and music styles', () => {
  it('preserves large-library fallback links when short clips carry style estimates', () => {
    const nodes = Array.from({ length: 850 }, (_, i) => sounding(`n${String(i).padStart(4, '0')}`, i % 8, i,
      { durationSeconds: 4, analyzedSeconds: 4 }));
    const expected = buildMusicEdges(nodes);
    expect(expected.some(e => e.kind === 'similar')).toBe(true);
    const styled = nodes.map(n => ({ ...n, audio: { ...n.audio!, styles: [{ label: 'Electronic---Techno', score: .9 }] } }));
    expect(buildMusicEdges(styled)).toEqual(expected);
  });
  it('keeps styled large-library searches deterministic, fast, and within degree caps', () => {
    const nodes = Array.from({ length: 1200 }, (_, i) => sounding(`n${String(i).padStart(4, '0')}`, i % 8, i, {
      styles: [{ label: `style-${i % 8}`, score: .6 }, { label: 'shared-style', score: .2 }],
    }));
    const started = performance.now();
    const edges = buildMusicEdges(nodes);
    expect(performance.now() - started).toBeLessThan(20000);
    expect(edges.some(e => e.kind === 'similar')).toBe(true);
    expect(new Set(edges.map(e => e.id)).size).toBe(edges.length);
    for (const n of nodes) {
      const incident = edges.filter(e => e.source === n.id || e.target === n.id);
      expect(new Set(incident.map(e => e.source === n.id ? e.target : e.source)).size).toBeLessThanOrEqual(MUSIC_NEIGHBOR_LIMIT);
      expect(incident.filter(e => e.kind === 'similar').length).toBeLessThanOrEqual(MUSIC_NEIGHBORS_PER_KIND);
    }
    const reordered = [...nodes].reverse().map(n => ({ ...n, audio: { ...n.audio!, styles: [...n.audio!.styles!].reverse() } }));
    expect(buildMusicEdges(reordered)).toEqual(edges);
  });
  it('finds a blended neighbor beyond 800 tracks even when raw fingerprint buckets miss it', () => {
    let seed = 125;
    const unit = (v: number[]) => { const norm = Math.hypot(...v); return v.map(x => x / norm); };
    const random = () => unit(Array.from({ length: 512 }, () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 2 ** 32 - .5;
    }));
    const filler = Array.from({ length: 799 }, (_, i) => node(`f${i}`, { embedding: random() }));
    const a = random(), other = random();
    const dot = a.reduce((sum, x, i) => sum + x * other[i], 0);
    const orthogonal = unit(other.map((x, i) => x - dot * a[i]));
    const b = a.map((x, i) => .58 * x + Math.sqrt(1 - .58 ** 2) * orthogonal[i]);
    const styles = [{ label: 'Electronic---Techno', score: .8 }];
    const pair = [node('a', { embedding: a, styles }), node('b', { embedding: b, styles })];
    const expected = musicPairEdges(pair[0], pair[1]).find(e => e.kind === 'similar');
    expect(expected).toBeDefined();
    expect(expected!.weight).toBeCloseTo(.58);
    // This fixture has no shared raw hash bucket or other relation token. Only
    // the score-matched, style-augmented candidate pass can recover its link.
    const nodes = [...pair, ...filler];
    expect(buildMusicEdges(nodes)).toContainEqual(expected);
    expect(buildMusicEdges([...nodes].reverse())).toEqual(buildMusicEdges(nodes));
  });
  // Unit fingerprints that share the common music component, with a chosen cosine between their remaining parts.
  const mean = center.mean;
  const orthogonal = (seed: number) => {
    const v = mean.map((_, i) => Math.sin(i * (seed + 1) * 1.7 + seed));
    const dot = v.reduce((t, x, i) => t + x * mean[i], 0) / mean.reduce((t, x) => t + x * x, 0);
    const r = v.map((x, i) => x - dot * mean[i]); const n = Math.hypot(...r); return r.map(x => x / n);
  };
  const rest = Math.sqrt(1 - mean.reduce((t, x) => t + x * x, 0));
  const e1 = orthogonal(1), e2raw = orthogonal(2);
  const d12 = e2raw.reduce((t, x, i) => t + x * e1[i], 0);
  const e2 = (() => { const r = e2raw.map((x, i) => x - d12 * e1[i]); const n = Math.hypot(...r); return r.map(x => x / n); })();
  const pair = (cos: number) => [mean.map((m, i) => m + rest * e1[i]), mean.map((m, i) => m + rest * (cos * e1[i] + Math.sqrt(1 - cos * cos) * e2[i]))];
  const styles = [{ label: 'Electronic---Techno', score: .6 }, { label: 'Electronic---Minimal', score: .2 }];
  it('lets matching music styles carry a borderline pair of full tracks over the floor', () => {
    const [x, y] = pair(.55);
    expect(musicPairEdges(node('a', { embedding: x }), node('b', { embedding: y })).filter(e => e.kind === 'similar')).toEqual([]);
    const edge = musicPairEdges(node('a', { embedding: x, styles }), node('b', { embedding: y, styles })).find(e => e.kind === 'similar');
    expect(edge).toBeDefined();
    // Strength and text keep the plain fingerprint cosine.
    expect(edge!.evidence[0]).toMatch(/fingerprints are \d+% similar/);
  });
  it('ignores styles on short sounds, where the style model has too little context', () => {
    const [x, y] = pair(.55);
    const short = { durationSeconds: 4, analyzedSeconds: 4, styles };
    expect(musicPairEdges(node('a', { embedding: x, ...short }), node('b', { embedding: y, ...short })).filter(e => e.kind === 'similar')).toEqual([]);
  });
  it('does not link full tracks whose styles differ when their fingerprints are only loosely alike', () => {
    const [x, y] = pair(.55);
    const other = [{ label: 'Classical---Baroque', score: .7 }];
    expect(musicPairEdges(node('a', { embedding: x, styles }), node('b', { embedding: y, styles: other })).filter(e => e.kind === 'similar')).toEqual([]);
  });
});

describe('more like this (soundsLike)', () => {
  it('ranks every same-sounding clip, not only the 3 linked, and leaves different sounds out', () => {
    const nodes = [0, 1].flatMap(g => [0, 1, 2, 3, 4, 5].map(m => sounding(`g${g}m${m}`, g, m)));
    const hits = soundsLike('g0m0', nodes)!;
    expect(hits.map(h => h.id).sort()).toEqual(['g0m1', 'g0m2', 'g0m3', 'g0m4', 'g0m5']);
    for (let i = 1; i < hits.length; i++) expect(hits[i - 1].score).toBeGreaterThanOrEqual(hits[i].score);
    const linked = buildMusicEdges(nodes).filter(e => e.kind === 'similar' && (e.source === 'g0m0' || e.target === 'g0m0'));
    expect(linked.length).toBeLessThan(hits.length);
    expect(soundsLike('g0m0', nodes, [], 2)).toHaveLength(2);
  });
  it('is undefined for a clip without a fingerprint and skips clips without one', () => {
    const nodes = [node('bare'), sounding('a', 0, 0), sounding('b', 0, 1), node('other')];
    expect(soundsLike('bare', nodes)).toBeUndefined();
    expect(soundsLike('missing', nodes)).toBeUndefined();
    expect(soundsLike('a', nodes)!.map(h => h.id)).toEqual(['b']);
  });
  it('counts only audio files and leaves out exact copies of the seed', () => {
    const stray: DocNode = { ...sounding('text', 0, 2), fileType: 'markdown' as DocNode['fileType'] };
    const copy = { ...sounding('copy', 0, 0) };
    const nodes = [sounding('a', 0, 0), sounding('b', 0, 1), stray, copy];
    const duplicate = { id: 'a->copy:version', source: 'a', target: 'copy', kind: 'version' as const, weight: 1, evidence: ['Same recording: test.'] };
    expect(soundsLike('a', nodes)!.map(h => h.id)).toEqual(['copy', 'b']);
    expect(soundsLike('a', nodes, [duplicate])!.map(h => h.id)).toEqual(['b']);
    expect(soundsLike('text', nodes)).toBeUndefined();
  });
});
