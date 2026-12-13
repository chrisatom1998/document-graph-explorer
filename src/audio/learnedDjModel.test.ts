import { expect, it } from 'vitest';
import { isShortClapWindow, learnedDjScores, oneShotClipScores, sanitizeLearnedDjModel } from './learnedDjModel';
import { selectDjTags, applyReviewedDecisions } from './djTags';
import { combineSoundModels } from './ensemble';
const vector=(axis:number)=>Array.from({length:512},(_,i)=>i===axis?1:0);
it('uses the same eight-sample tolerance on either side of a decoded ten-second window', () => {
  expect(isShortClapWindow(480000 - 9)).toBe(true);
  expect(isShortClapWindow(480000 - 8)).toBe(false);
  expect(isShortClapWindow(480000)).toBe(false);
});
it('keeps a tested original one-shot classifier when only the longer sample classifier changed', () => {
  const sample = { group: 'source', label: 'synthesizer', weights: vector(0), bias: -.5, threshold: .6 };
  const original = { ...sample, weights: vector(1), oneShot: true };
  const trained = sanitizeLearnedDjModel({ version: 1, encoder: 'test', revision: 'test', examples: [],
    heads: [{ ...sample, longTrack: original }] })!;
  const score = (axis: number, durationSeconds: number) => learnedDjScores(vector(axis), trained, { durationSeconds });
  expect(oneShotClipScores(score(0, 1), trained)).toEqual([]);
  expect(oneShotClipScores(score(1, 2.25), trained)).toMatchObject([{ label: 'synthesizer' }]);
  expect(score(1, 2.251)).toEqual([]);
  expect(score(0, 60)).toMatchObject([{ label: 'synthesizer' }]);
  expect(score(0, 61)).toEqual([]);
  expect(score(1, 61)).toMatchObject([{ label: 'synthesizer' }]);
});
it('keeps the previous song classifier and leaves sample-only heads out above 60 seconds', () => {
  const sample = { group: 'source', label: 'voice', weights: vector(0), bias: -.5, threshold: .6 };
  const longTrack = { ...sample, weights: vector(1), minWindows: 2 };
  const raw = { version: 1, encoder: 'test', revision: 'test', examples: [],
    heads: [{ ...sample, longTrack }, { ...sample, label: 'guitar', longTrack: null }, { ...sample, label: 'strings' }] };
  const trained = sanitizeLearnedDjModel(raw)!;
  const labels = (axis: number, durationSeconds: number) => learnedDjScores(vector(axis), trained, { durationSeconds }).map(s => s.label);
  expect(labels(0, 60)).toEqual(['voice', 'guitar', 'strings']);
  expect(labels(0, 60.001)).toEqual(['strings']);
  expect(labels(1, 45)).toEqual([]);
  expect(learnedDjScores(vector(1), trained, { durationSeconds: 75 })).toMatchObject([{ label: 'voice', minWindows: 2 }]);
  for (const bad of [{ label: 'drums' }, { group: 'production' }, { weights: [1] }, { threshold: NaN }, { longTrack }]) {
    expect(sanitizeLearnedDjModel({ ...raw, heads: [{ ...sample, longTrack: { ...longTrack, ...bad } }] })).toBeUndefined();
  }
});
const model=()=>sanitizeLearnedDjModel({version:1,encoder:'test',revision:'test',examples:[
 {id:'breath',vector:vector(0),labels:{source:['breath'],production:['vocal breath'],character:[]},knownLabels:['source:breath','production:vocal breath','production:synth lead'],provenance:'explicit human confirmation'},
 {id:'synth',vector:vector(1),labels:{source:[],production:['synth lead'],character:[]},knownLabels:['source:breath','production:vocal breath','production:synth lead'],provenance:'explicit human confirmation'},
]})!;
it('learns labels from reviewed examples and rejects an incorrect base tag on a matching clip',()=>{
 const scores=learnedDjScores(vector(0),model());
 const tags=selectDjTags([...scores,{group:'dj-type',label:'synth lead',score:.7}]);
 expect(tags.map(t=>t.label)).toContain('vocal breath');
 expect(tags.map(t=>t.label)).not.toContain('synth lead');
 expect(tags.every(t=>t.model==='Reviewed examples')).toBe(true);
 const profile=combineSoundModels([],{},[...scores,{group:'dj-type',label:'synth lead',score:.7}],{ast:true,jamendo:true,clap:true});
 expect(profile.source?.label).toBe('breath');
 expect(profile.djTags?.map(t=>t.label)).not.toContain('synth lead');
});
it('abstains on unrelated audio and contradictory annotations',()=>{
 expect(learnedDjScores(vector(2),model())).toEqual([]);
 const conflicting=model();conflicting.examples[1].vector=vector(0);
 expect(learnedDjScores(vector(0),conflicting)).toEqual([]);
});
it('does not treat a newly added category as a negative in earlier reviews',()=>{
 const trained=model();trained.examples[1].knownLabels.push('production:laser');
 expect(learnedDjScores(vector(0),trained).some(s=>s.label==='laser')).toBe(false);
});
it('validates learned assets and ignores labels outside the app catalog',()=>{
  expect(sanitizeLearnedDjModel({version:1,encoder:'x',revision:'x',examples:[{id:'bad',vector:[1]}]})).toBeUndefined();
  const missingProvenance={id:'missing',vector:vector(0),labels:{source:[],production:[],character:[]},knownLabels:[]};
  expect(sanitizeLearnedDjModel({version:1,encoder:'x',revision:'x',examples:[missingProvenance]})).toBeUndefined();
  expect(sanitizeLearnedDjModel({version:1,encoder:'x',revision:'x',examples:[{...missingProvenance,provenance:'assistant review'}]})).toBeUndefined();
  const bad=model();bad.examples[0].vector[0]=Infinity;expect(sanitizeLearnedDjModel(bad)).toBeUndefined();
 expect(applyReviewedDecisions([],[{group:'dj-learned',label:'made-up',score:1,learnedGroup:'production',decision:'include'}])).toEqual([]);
});
it('keeps learned attribution and production labels when saving a collection',async()=>{
 const {sanitizeMusicAnalysis}=await import('./musicTypes');
 const profile=combineSoundModels([],{},learnedDjScores(vector(0),model()),{ast:true,jamendo:true,clap:true});
 const restored=sanitizeMusicAnalysis({version:2,durationSeconds:1,analyzedSeconds:1,instruments:[],notes:[],soundProfile:profile});
 expect(restored?.soundProfile?.source?.basis).toBe('Reviewed examples');
 expect(restored?.soundProfile?.models.find(m=>m.model==='Reviewed examples')?.candidates.map(c=>c.label)).toContain('vocal breath');
 expect(restored?.soundProfile?.djTags?.find(t=>t.label==='vocal breath')?.model).toBe('Reviewed examples');
});

// Trained heads ship without reviewed examples; their tags carry their own name and
// never displace something the user reviewed.
it('adds a trained-head tag under its own name without overriding a reviewed example', async () => {
  const { applyReviewedDecisions } = await import('./djTags');
  const vector = Array.from({ length: 512 }, (_, i) => (i === 0 ? 1 : 0));
  const model = sanitizeLearnedDjModel({ version: 1, encoder: 'e', revision: 'r', examples: [],
    heads: [{ group: 'production', label: 'kick', weights: vector.map(v => v * 6), bias: 0, threshold: .6 }] })!;
  const scores = learnedDjScores(vector, model);
  expect(scores).toEqual([expect.objectContaining({ group: 'dj-learned', label: 'kick', learnedGroup: 'production', decision: 'include', basis: 'head' })]);
  // Below the reviewed-example gate of 0.88 it is still kept, because the head has its own measured threshold.
  const head = { ...scores[0], score: .7 };
  expect(applyReviewedDecisions([], [head])).toEqual([{ group: 'production', label: 'kick', score: .7, model: 'Trained head' }]);
  const reviewed = { group: 'production' as const, label: 'kick', score: .9, model: 'Reviewed examples' as const };
  expect(applyReviewedDecisions([reviewed], [head])).toEqual([reviewed]);
  // A head that stays under its threshold says nothing.
  expect(learnedDjScores(vector.map(v => -v), model)).toEqual([]);
});
it('on a short recording keeps electric guitar only when it outscores acoustic guitar', () => {
  const electric = Array.from({ length: 512 }, (_, i) => (i === 0 ? 2 : 0));
  const acoustic = Array.from({ length: 512 }, (_, i) => (i === 0 ? 4 : 0));
  const model = sanitizeLearnedDjModel({ version: 1, encoder: 'e', revision: 'r', examples: [], heads: [
    { group: 'source', label: 'electric guitar', weights: electric, bias: 0, threshold: .5 },
    { group: 'source', label: 'acoustic guitar', weights: acoustic, bias: 0, threshold: .5 },
  ] })!;
  const clip = Array.from({ length: 512 }, (_, i) => (i === 0 ? 1 : 0));
  // Acoustic wins the embedding. A 10 s window still reports both heads that clear their cutoffs.
  expect(learnedDjScores(clip, model).map(s => s.label).sort()).toEqual(['acoustic guitar', 'electric guitar']);
  // The short-recording gate drops electric guitar and leaves acoustic guitar, which has no sibling gate.
  expect(learnedDjScores(clip, model, { shortRecording: true }).map(s => s.label)).toEqual(['acoustic guitar']);
  const flipped = sanitizeLearnedDjModel({ version: 1, encoder: 'e', revision: 'r', examples: [], heads: [
    { group: 'source', label: 'electric guitar', weights: acoustic, bias: 0, threshold: .5 },
    { group: 'source', label: 'acoustic guitar', weights: electric, bias: 0, threshold: .5 },
  ] })!;
  expect(learnedDjScores(clip, flipped, { shortRecording: true }).map(s => s.label).sort()).toEqual(['acoustic guitar', 'electric guitar']);
  // No acoustic head in the model: the cutoff stands on its own.
  const alone = sanitizeLearnedDjModel({ version: 1, encoder: 'e', revision: 'r', examples: [], heads: [
    { group: 'source', label: 'electric guitar', weights: electric, bias: 0, threshold: .5 },
  ] })!;
  expect(learnedDjScores(clip, alone, { shortRecording: true }).map(s => s.label)).toEqual(['electric guitar']);
});
it('carries a maybe-level head through to a maybe tag, and rejects a malformed maybe flag', async () => {
  const { applyReviewedDecisions } = await import('./djTags');
  const vector = Array.from({ length: 512 }, (_, i) => (i === 0 ? 1 : 0));
  const head = { group: 'production', label: 'snare', weights: vector.map(v => v * 6), bias: 0, threshold: .6 };
  const model = sanitizeLearnedDjModel({ version: 1, encoder: 'e', revision: 'r', examples: [], heads: [{ ...head, maybe: true }] })!;
  const [score] = learnedDjScores(vector, model);
  expect(score).toMatchObject({ label: 'snare', basis: 'head', maybe: true });
  expect(applyReviewedDecisions([], [score])[0].model).toBe('Trained head (maybe)');
  expect(sanitizeLearnedDjModel({ version: 1, encoder: 'e', revision: 'r', examples: [], heads: [{ ...head, maybe: 'yes' }] })).toBeUndefined();
});
const bank=(...vs:number[][])=>btoa(String.fromCharCode(...vs.flatMap(v=>v.map(x=>Math.round(x*127)&255))));
const mix=(a:number,b:number,w:number)=>vector(a).map((x,i)=>x*w+vector(b)[i]*(1-w));
const neighbourModel=(extra:object={})=>({version:1,encoder:'test',revision:'test',examples:[],neighbours:{k:1,
  background:bank(vector(2),vector(3),vector(0)),heads:[{group:'production',label:'shaker loop',examples:bank(vector(0),mix(0,4,.9)),skipBackground:[2],cutoff:.2,...extra}]}});
it('tags a clip near a neighbour head\'s examples and ignores background sounds that carry the tag',()=>{
 const m=sanitizeLearnedDjModel(neighbourModel())!;
 const hit=learnedDjScores(mix(0,2,.8),m);
 expect(hit).toEqual([expect.objectContaining({label:'shaker loop',learnedGroup:'production',basis:'head',decision:'include'})]);
 expect(hit[0].score).toBeGreaterThan(.5);
 expect(learnedDjScores(vector(2),m)).toEqual([]);
 expect(learnedDjScores(mix(0,3,.5),m)).toEqual([]);
 expect(applyReviewedDecisions([],hit).map(t=>t.label)).toContain('shaker loop');
});
it('checks the mean of the two nearest centroids only on complete samples in the approved duration range', () => {
  const prototype = { examples: bank(vector(0), vector(1), vector(4)), centroidK: 2, oneShot: true,
    skipBackground: [], cutoff: .7, throughSeconds: 30 };
  const model = sanitizeLearnedDjModel(neighbourModel(prototype))!;
  const match = mix(0, 1, .5);
  // Top two average .707, all three average .471. Background includes axis 0.
  const result = learnedDjScores(match, model, { durationSeconds: 2 });
  expect(result).toMatchObject([{ label: 'shaker loop', basis: 'head' }]);
  expect(oneShotClipScores(result, model)).toEqual(result);
  expect(learnedDjScores(vector(0), model, { durationSeconds: 2 })).toEqual([]);
  expect(learnedDjScores(match, model, { durationSeconds: 30 })).toEqual(result);
  expect(learnedDjScores(match, model, { durationSeconds: 30.01 })).toEqual([]);
  expect(learnedDjScores(match, model)).toEqual([]);
  expect(oneShotClipScores(result, sanitizeLearnedDjModel(neighbourModel()))).toEqual([]);
});
it('rejects malformed centroid and timing rules', () => {
  for (const extra of [{centroidK:0}, {centroidK:3}, {centroidK:1.5}, {centroidK:2,cutoff:1.01},
    {centroidK:2,skipBackground:[0]}, {throughSeconds:0}, {throughSeconds:Infinity}, {oneShot:'yes'}]) {
    expect(sanitizeLearnedDjModel(neighbourModel({skipBackground:[], ...extra}))).toBeUndefined();
  }
});
it('rejects a learned model with a malformed neighbour bank',()=>{
 expect(sanitizeLearnedDjModel(neighbourModel())).toBeDefined();
 expect(sanitizeLearnedDjModel(neighbourModel({examples:'not base64!'}))).toBeUndefined();
 expect(sanitizeLearnedDjModel(neighbourModel({examples:btoa('abc')}))).toBeUndefined();
 expect(sanitizeLearnedDjModel(neighbourModel({skipBackground:[3]}))).toBeUndefined();
 expect(sanitizeLearnedDjModel(neighbourModel({cutoff:Number.NaN}))).toBeUndefined();
 expect(sanitizeLearnedDjModel({...neighbourModel(),neighbours:{k:0,background:bank(vector(2)),heads:[]}})).toBeUndefined();
});
