import { RULE_DESCRIBED_LABELS } from './timbreDescriptions';
import {MERGED_DJ_LABELS,mergedDjLabel} from './djTags';
import {describe,expect,it} from 'vitest';
import {confidentSoundSummary,HIDDEN_UNTIL_TESTED,LIKELY_SOUND_CUTOFF,TRACK_SOUND_FLOOR} from './confidentSoundSummary';
import {createRecognition,recordEvidence} from './recognition';
import type {MusicAnalysis} from './musicTypes';
import {FULL_MIX_REVISION} from './fullMixHeads';
import { TAGGER_REVISION } from './tagger';
const audio=():MusicAnalysis=>({version:2,durationSeconds:8,analyzedSeconds:8,instruments:[{label:'piano',score:.99,status:'likely'}],notes:[]});
const head=(score:number):MusicAnalysis=>({...audio(),instruments:[],soundProfile:{version:1,character:[],roles:[],models:[],disagreement:false,djTags:[{group:'production',label:'kick',score,model:'Trained head'}]}});
it.each([.39,.399999,NaN,Infinity,-1,1.01])('excludes invalid or below-floor scores %s',score=>{expect(confidentSoundSummary(head(score))).toEqual([])});
it('uses 0.40 as the track floor and 0.50 as the likely cutoff',()=>{expect([TRACK_SOUND_FLOOR,LIKELY_SOUND_CUTOFF]).toEqual([.4,.5])});
it.each([[.39,undefined],[.4,'possible'],[.49,'possible'],[.5,'likely'],[.9,'likely']] as const)('tiers a track score of %s as %s',(score,tier)=>{expect(confidentSoundSummary(head(score))[0]?.tier).toBe(tier)});
it.each([.4,.49])('keeps the 0.50 floor on one-shots (≤2.25 s): %s hidden',score=>{expect(confidentSoundSummary({...head(score),durationSeconds:1.5,analyzedSeconds:1.5})).toEqual([])});
it('shows a one-shot at 0.50 as likely',()=>{expect(confidentSoundSummary({...head(.5),durationSeconds:1.5,analyzedSeconds:1.5})[0].tier).toBe('likely')});
it('tiers by the best tested score, not an untested model score',()=>{
 const a=head(.45);a.soundProfile!.djTags!.push({group:'production',label:'kick',score:.9,model:'Music CLAP'});expect(confidentSoundSummary(a)[0].tier).toBe('possible');
});
it.each([.5,.500001,1])('includes finite scores at or above the inclusive floor %s',score=>{expect(confidentSoundSummary(head(score))[0]).toMatchObject({label:'kick',origin:'model estimate',scores:[{model:'Trained head score',score}]})});
it('hides labels that only untested models support',()=>{
 const a=audio();a.soundProfile={version:1,character:[],roles:[],models:[],disagreement:false,djTags:[{group:'production',label:'riser',score:.9,model:'Music CLAP'},{group:'character',label:'dark',score:.9,model:'Music CLAP'}]};
 a.recognition=createRecognition(8,'full');recordEvidence(a.recognition,'ast',{start:0,end:8},[{dimension:'source',labelId:'piano',score:.9}]);
 expect(confidentSoundSummary(a)).toEqual([]);
});
it('keeps untested model scores alongside a tested score for the same label',()=>{
 const a=audio();a.instruments=[];a.soundProfile={version:1,character:[],roles:[],models:[],disagreement:false,djTags:[{group:'production',label:'kick',score:.8,model:'Trained head'},{group:'production',label:'kick',score:.6,model:'Music CLAP'}]};
 expect(confidentSoundSummary(a)[0].scores).toEqual([{model:'Trained head score',score:.8},{model:'CLAP similarity',score:.6}]);
});
it('does not promote untested window scores or AI drafts to labels',()=>{
 const a=audio();a.instruments=[];a.recognition=createRecognition(8,'full');recordEvidence(a.recognition,'clap',{start:0,end:8},[{dimension:'effect',labelId:'riser',score:.5},{dimension:'character',labelId:'bright',score:.49}]);a.copilotProperties={model:'draft',tags:{source:['guitar'],production:[],character:[]}};
 expect(confidentSoundSummary(a)).toEqual([]);
});
it('preserves human confirmations and latest rejection/unsure precedence without mutation',()=>{
 const a=audio();a.confirmedInstruments=['piano','guitar'];a.confirmedDjTags={source:['piano'],production:['riser'],character:['distorted','bright']};a.soundReviews=[{dimension:'source',labelId:'piano',decision:'rejected',scope:'track',at:'now',evidenceRunId:'old'},{dimension:'character',labelId:'distorted',decision:'uncertain',scope:'track',at:'now',evidenceRunId:'old'},{dimension:'effect',labelId:'riser',decision:'rejected',scope:'track',at:'now',evidenceRunId:'old'}];const before=JSON.stringify(a);
 expect(confidentSoundSummary(a)).toEqual([{dimension:'source',label:'guitar',origin:'confirmed by you'},{dimension:'character',label:'bright',origin:'confirmed by you'}]);expect(JSON.stringify(a)).toBe(before);
});
it('keeps standalone saved confirmations without a profile and respects reconfirmation',()=>{
 const a=audio();a.instruments=[];a.soundReviews=[{dimension:'effect',labelId:'riser',decision:'uncertain',scope:'track',at:'now',evidenceRunId:'old'},{dimension:'effect',labelId:'riser',decision:'confirmed',scope:'track',at:'now',evidenceRunId:'old'},{dimension:'vocal',labelId:'singing',decision:'confirmed',scope:'track',at:'now',evidenceRunId:'old'}];expect(confidentSoundSummary(a).map(x=>x.label)).toEqual(['riser','singing']);
});
it('does not mutate recognition evidence when hiding untested window scores',()=>{
 const a=audio();a.instruments=[];a.recognition=createRecognition(8,'full');recordEvidence(a.recognition,'ast',{start:0,end:4},[{dimension:'source',labelId:'piano',score:.5}]);recordEvidence(a.recognition,'ast',{start:4,end:8},[{dimension:'source',labelId:'piano',score:.7}]);recordEvidence(a.recognition,'clap',{start:0,end:8},[{dimension:'source',labelId:'piano',score:.51}]);const before=JSON.stringify(a);
 expect(confidentSoundSummary(a)).toEqual([]);expect(JSON.stringify(a)).toBe(before);expect(a.recognition.observations.every(o=>o.status==='possible')).toBe(true);
});
it.each(['rejected','uncertain'] as const)('suppresses %s native and profile scores despite passing the floor',decision=>{
 const a=audio();a.soundReviews=[{dimension:'source',labelId:'piano',decision,scope:'track',at:'now',evidenceRunId:'old'},{dimension:'effect',labelId:'riser',decision,scope:'track',at:'now',evidenceRunId:'old'},{dimension:'character',labelId:'distorted',decision,scope:'track',at:'now',evidenceRunId:'old'}];a.soundProfile={version:1,character:['distorted'],roles:[],models:[],disagreement:false,djTags:[{group:'production',label:'riser',score:1},{group:'character',label:'distorted',score:1}]};expect(confidentSoundSummary(a)).toEqual([]);
});
it('does not invent scores for profile strings, AI drafts or unsupported labels',()=>{
 const a=audio();a.instruments=[{label:'invented instrument',score:1}];a.soundProfile={version:1,source:{label:'guitar',basis:'Music CLAP',corroborated:true},character:['bright'],roles:[],models:[],disagreement:false};a.copilotProperties={model:'draft',tags:{source:['piano'],production:['riser'],character:['bright']}};expect(confidentSoundSummary(a)).toEqual([]);
});
it.each([.399999,.4])('applies inclusive boundaries to character and effect tag scores %s',score=>{
 const a=audio();a.instruments=[];a.soundProfile={version:1,character:[],roles:[],models:[],disagreement:false,djTags:[{group:'production',label:'riser',score,model:'Trained head'},{group:'character',label:'bright',score,model:'Trained head'}]};expect(confidentSoundSummary(a).length).toBe(score>=.4?2:0);
});
it('marks labels backed only by maybe-level trained heads, and lets a full head win',()=>{
 const a=audio();a.instruments=[];a.soundProfile={version:1,character:[],roles:[],models:[],disagreement:false,djTags:[{group:'production',label:'snare',score:.9,model:'Trained head (maybe)'},{group:'production',label:'kick',score:.8,model:'Trained head'}]};
 expect(confidentSoundSummary(a).map(s=>[s.label,s.maybe===true])).toEqual([['snare',true],['kick',false],['drums',false]]);
});
it('can display every catalog label once a trained head reports it',async()=>{
 const {default:catalog}=await import('./djCatalog.json');
 const missing=catalog.categories.filter(c=>{
  const a=audio();a.instruments=[];a.soundProfile={version:1,character:[],roles:[],models:[],disagreement:false,djTags:[{group:c.group as 'source'|'production'|'character',label:c.label,score:.9,model:'Trained head'}]};
  const shown=mergedDjLabel(c.group as 'source'|'production'|'character',c.label).label;
  return !confidentSoundSummary(a).some(s=>s.label===shown);
 }).map(c=>c.label);
 // The nine rule-described character words are never shown from a model (timbreDescriptions.ts); every other label can be,
 // merged-away labels under the name they merged into, and labels hidden until they pass real clips.
 expect(missing.sort()).toEqual([...RULE_DESCRIBED_LABELS,...HIDDEN_UNTIL_TESTED,...Object.entries(MERGED_DJ_LABELS).filter(([,m])=>HIDDEN_UNTIL_TESTED.has(m.label)).map(([key])=>key.split(':')[1])].sort());
});
it('shows merged look-alike tags once, under the kept name, and keeps the stronger entry',()=>{
 const a=audio();a.instruments=[];a.soundProfile={version:1,character:[],roles:[],models:[],disagreement:false,djTags:[
  {group:'production',label:'vocal breath',score:.9,model:'Trained head'},{group:'source',label:'breath',score:.7,model:'Trained head (maybe)'},
  {group:'source',label:'noise',score:.8,model:'Trained head'},{group:'production',label:'synth stab',score:.6,model:'Trained head (maybe)'}]};
 const shown=confidentSoundSummary(a);
 expect(shown.map(s=>[s.dimension,s.label,s.maybe===true]).sort()).toEqual([['effect','static noise',false],['effect','synth hit',true],['source','breath',false]]);
 expect(shown.some(s=>['vocal breath','noise','synth stab'].includes(s.label))).toBe(false);
});
it('does not revive a rejected kept tag through its merged-away name',()=>{
 const a=audio();a.instruments=[];a.soundProfile={version:1,character:[],roles:[],models:[],disagreement:false,djTags:[{group:'source',label:'noise',score:.9,model:'Trained head'}]};
 a.soundReviews=[{dimension:'effect',labelId:'static noise',decision:'rejected',scope:'track',at:'2026-10-10T00:00:00.000Z',evidenceRunId:'r'}];
 expect(confidentSoundSummary(a)).toEqual([]);
});
it('shows full-mix-tested Jamendo synthesizer, drums and piano on recordings of at least ten seconds only',async()=>{
 const {FULL_MIX_JAMENDO,FULL_MIX_JAMENDO_SCORE}=await import('./confidentSoundSummary');
 const synth=FULL_MIX_JAMENDO.synthesizer.threshold,drums=FULL_MIX_JAMENDO['drum kit'].threshold,piano=FULL_MIX_JAMENDO['electric piano'].threshold;
 const song=(duration:number)=>{const a:MusicAnalysis={version:2,durationSeconds:duration,analyzedSeconds:duration,instruments:[],notes:[]};a.recognition=createRecognition(duration,'full');
  recordEvidence(a.recognition,'jamendo',{start:0,end:Math.min(10,duration)},[{dimension:'source',labelId:'synthesizer',score:synth},{dimension:'source',labelId:'drum kit',score:drums},{dimension:'source',labelId:'electric piano',score:piano},{dimension:'source',labelId:'saxophone',score:.95}]);return a;};
 // Saxophone has no full-mix Jamendo rule, so it stays an untested model score.
 expect(confidentSoundSummary(song(15)).map(s=>[s.label,s.scores?.find(x=>x.model===FULL_MIX_JAMENDO_SCORE)?.score])).toEqual([['synthesizer',synth],['drums',drums],['piano',piano]]);
 // Shorter loops were never measured: Jamendo stays an untested model score there.
 expect(confidentSoundSummary(song(8))).toEqual([]);
 // A row shorter than the calibrated 10 s window is not promoted, even on a long recording.
 const partial=song(15);partial.recognition=createRecognition(15,'full');
 recordEvidence(partial.recognition,'jamendo',{start:10,end:15},[{dimension:'source',labelId:'synthesizer',score:.99}]);
 expect(confidentSoundSummary(partial)).toEqual([]);
});
it('keeps full-mix Jamendo scores below their measured threshold hidden, and honours rejections',async()=>{
 const {FULL_MIX_JAMENDO}=await import('./confidentSoundSummary');
 const a:MusicAnalysis={version:2,durationSeconds:30,analyzedSeconds:30,instruments:[],notes:[]};a.recognition=createRecognition(30,'full');
 recordEvidence(a.recognition,'jamendo',{start:0,end:10},[{dimension:'source',labelId:'synthesizer',score:FULL_MIX_JAMENDO.synthesizer.threshold-.01}]);
 recordEvidence(a.recognition,'jamendo',{start:10,end:20},[{dimension:'source',labelId:'drum kit',score:.99}]);
 a.soundReviews=[{dimension:'source',labelId:'drums',decision:'rejected',scope:'track',at:'now',evidenceRunId:'old'}];
 expect(confidentSoundSummary(a)).toEqual([]);
});
describe('disputed synthesizer on loops with separate model observations', () => {
  function loop(seconds: number, windows: [number, number][]): MusicAnalysis {
    const recognition = createRecognition(seconds, 'full');
    for (const [start, score] of windows) {
      recordEvidence(recognition, 'jamendo', { start, end: start + 10 }, [{ dimension: 'source', labelId: 'synthesizer', score }]);
    }
    return {
      version: 2, durationSeconds: seconds, analyzedSeconds: seconds, instruments: [], notes: [], recognition,
      tagger: { revision: TAGGER_REVISION, windows: 3, scores: { synthesizer: .04 }, windowScores: { synthesizer: [.02, .04, .03] } },
    };
  }

  it('rejects equal or weaker repeats beyond the excerpt, in either observation order', () => {
    for (const score of [.92, .82]) {
      const windows: [number, number][] = [[0, .92], [5, .61], [25, score]];
      expect(confidentSoundSummary(loop(35, windows))).toEqual([]);
      expect(confidentSoundSummary(loop(35, windows.reverse()))).toEqual([]);
    }
  });

  it('keeps a new or stronger sound outside the excerpt, including at the 60 s boundary', () => {
    expect(confidentSoundSummary(loop(35, [[25, .82]]))).toMatchObject([{ label: 'synthesizer' }]);
    expect(confidentSoundSummary(loop(60, [[0, .7], [15, .83], [50, .9]]))).toMatchObject([
      { label: 'synthesizer', scores: expect.arrayContaining([expect.objectContaining({ score: .9 })]) },
    ]);
    expect(confidentSoundSummary(loop(60, [[0, .7], [15, .83], [50, .8]]))).toEqual([]);
    expect(confidentSoundSummary(loop(75, [[0, .7], [25, .83], [65, .8]]))).toMatchObject([{ label: 'synthesizer' }]);
  });

  it('does not treat a different detector as a repeated observation', () => {
    const a = loop(35, [[0, .99]]);
    a.soundProfile = { version: 1, character: [], roles: [], models: [], disagreement: false,
      djTags: [{ group: 'source', label: 'synthesizer', score: .7, model: 'Trained head',
        windowEvidence: { complete: true, windows: [{ start: 25, end: 35, score: .7 }] } }] };
    expect(confidentSoundSummary(a)).toMatchObject([{ label: 'synthesizer', scores: [{ model: 'Trained head score', score: .7 }] }]);
  });
});
it('keeps the calibrated-label list in sync with the shipped detectors',async()=>{
 const {readFileSync}=await import('node:fs');const {CALIBRATED_LABELS}=await import('./confidentSoundSummary');
 const shipped=new Set(['learned.json','short-clip.json'].flatMap(f=>{
   const model=JSON.parse(readFileSync(`public/sound-model/${f}`,'utf8'));
   const centers=(model.neighbours?.heads??[]).filter((h:{centroidK?:number})=>h.centroidK!==undefined);
   return [...model.heads,...centers].map(h=>h.label);
 }));
 expect([...CALIBRATED_LABELS].sort()).toEqual([...shipped].sort());
});
const clapOnly=(label:string,group:'source'|'production'|'character',score:number,durationSeconds=8):MusicAnalysis=>({...audio(),durationSeconds,analyzedSeconds:durationSeconds,instruments:[],soundProfile:{version:1,character:[],roles:[],models:[],disagreement:false,djTags:[{group,label,score,model:'Music CLAP'}]}});
it('blocks raw prompts only for the durations covered by each new sample classifier', async () => {
 const {SAMPLE_ONLY_CALIBRATION} = await import('./confidentSoundSummary');
 expect([...SAMPLE_ONLY_CALIBRATION.keys()].sort()).toEqual(['animal sound','vocal scream','wind ambience']);
 for(const [label,limit] of SAMPLE_ONLY_CALIBRATION) {
  const group = label==='animal sound' ? 'source' : 'production';
  expect(limit).toBe(60);
  expect(confidentSoundSummary(clapOnly(label,group,.9,limit)),label).toEqual([]);
  expect(confidentSoundSummary(clapOnly(label,group,.9,limit+.01)),label)
    .toContainEqual(expect.objectContaining({label,uncalibrated:true,tier:'possible'}));
 }
});
it('shows an untested label from raw CLAP only as unverified/possible on long recordings',()=>{
 expect(confidentSoundSummary(clapOnly('banjo','source',.5))[0]).toMatchObject({label:'banjo',tier:'possible',uncalibrated:true});
 // downlifter merged into falling (Chris, 2026-10-10), so its fallback shows under the surviving name.
 expect(confidentSoundSummary(clapOnly('downlifter','production',.62))[0]).toMatchObject({label:'falling',dimension:'character',tier:'possible',uncalibrated:true});
});
it.each([[.49,8],[.6,1.5]] as const)('does not fall back below the 0.50 fallback floor or on one-shots (score %s, %s s)',(score,seconds)=>{
 expect(confidentSoundSummary(clapOnly('banjo','source',score,seconds))).toEqual([]);
});
it('never falls back to raw CLAP for a label that has a tested detector',()=>{
 expect(confidentSoundSummary(clapOnly('kick','production',.9))).toEqual([]);
});
it('never shows fallback tags for labels measured as almost always wrong',()=>{
 expect(confidentSoundSummary(clapOnly('dry','character',.7))).toEqual([]);
});
it('shows full-mix head labels as tested on recordings of at least one full window, and lets the bass head decide bass',()=>{
 const a:MusicAnalysis={version:2,durationSeconds:30,analyzedSeconds:30,instruments:[],notes:[],instrumentScan:{complete:true,analyzedSeconds:30,windows:5},
  soundProfile:{version:1,character:[],roles:[],models:[],disagreement:false,djTags:[{group:'source',label:'bass guitar',score:.9,model:'Trained head'},{group:'source',label:'organ',score:.9,model:'Trained head'}]},
  fullMix:{revision:FULL_MIX_REVISION!,windows:5,labels:[{label:'guitar',score:.62,segments:[]}],decides:['bass']}};
 const shown=confidentSoundSummary(a);
 expect(shown.map(s=>s.label).sort()).toEqual(['guitar','organ']);
 expect(shown.find(s=>s.label==='guitar')).toMatchObject({tier:'likely',scores:[{model:'Full-mix head score',score:.62}]});
 expect(confidentSoundSummary({...a,fullMix:{...a.fullMix!,revision:'old'}}).map(s=>s.label).sort()).toEqual(['bass guitar','organ']);
 expect(confidentSoundSummary({...a,durationSeconds:8,analyzedSeconds:8}).map(s=>s.label).sort()).toEqual(['bass guitar','organ']);
 expect(confidentSoundSummary({...a,instrumentScan:{complete:false,analyzedSeconds:10,windows:1}}).map(s=>s.label).sort()).toEqual(['bass guitar','organ']);
});
it('hides labels that failed on real clips unless the listener confirmed them',()=>{
 const a=audio();a.instruments=[];a.soundProfile={version:1,character:[],roles:[],models:[],disagreement:false,djTags:[
  {group:'production',label:'reverse effect',score:.95,model:'Trained head'},{group:'character',label:'distorted',score:.95,model:'Trained head'},{group:'production',label:'riser',score:.95,model:'Trained head'}]};
 expect(confidentSoundSummary(a).map(s=>s.label)).toEqual(['riser']);
 a.soundReviews=[{dimension:'effect',labelId:'reverse effect',decision:'confirmed',scope:'track',at:'2026-10-10T00:00:00.000Z',evidenceRunId:'r'}];
 expect(confidentSoundSummary(a).map(s=>s.label).sort()).toEqual(['reverse effect','riser']);
});

describe('drums umbrella (Chris, 2026-10-31)',()=>{
 const kit=(...tags:{label:string;score:number;model:'Trained head'|'Trained head (maybe)'}[]):MusicAnalysis=>({...audio(),instruments:[],soundProfile:{version:1,character:[],roles:[],models:[],disagreement:false,djTags:tags.map(t=>({group:'production' as const,...t}))}});
 it('shows drums beside any drum-kit tag, keeping the kit tag',()=>{
  for(const label of ['kick','snare','hi-hat','closed hi-hat','ride cymbal','tom','rimshot','drum loop','breakbeat']){
   const shown=confidentSoundSummary(kit({label,score:.8,model:'Trained head'})).map(s=>`${s.dimension}:${s.label}`);
   expect(shown).toContain('source:drums');expect(shown.some(s=>s.startsWith('effect:'))).toBe(true);
  }
 });
 it('leaves hand percussion and effects alone',()=>{
  for(const label of ['cowbell','conga','bongo','shaker','tambourine','clave','finger snap','percussion hit','top loop','reverse cymbal'])
   expect(confidentSoundSummary(kit({label,score:.8,model:'Trained head'})).map(s=>s.label)).not.toContain('drums');
 });
 it('retains the drum-kit fallback on a one-shot without a tagger result',()=>{
  const shot={...kit({label:'kick',score:.9,model:'Trained head'}),durationSeconds:1,analyzedSeconds:1};
  expect(confidentSoundSummary(shot).map(s=>s.label)).toEqual(expect.arrayContaining(['kick','drums']));
 });
 it('takes the strongest kit tag and stays a maybe when only maybes back it',()=>{
  expect(confidentSoundSummary(kit({label:'snare',score:.9,model:'Trained head (maybe)'})).find(s=>s.label==='drums')).toMatchObject({dimension:'source',maybe:true});
  const both=confidentSoundSummary(kit({label:'snare',score:.9,model:'Trained head (maybe)'},{label:'kick',score:.6,model:'Trained head'})).filter(s=>s.label==='drums');
  expect(both).toHaveLength(1);expect(both[0].maybe).toBeUndefined();
 });
 it('respects a listener who rejected drums',()=>{
  const a=kit({label:'kick',score:.8,model:'Trained head'});
  a.soundReviews=[{dimension:'source',labelId:'drums',decision:'rejected',scope:'track',at:'2026-10-31T12:00:00Z',evidenceRunId:'r'}];
  expect(confidentSoundSummary(a).map(s=>s.label)).toEqual(['kick']);
  });
});

describe('ambience umbrella (Chris, 2026-11-01)',()=>{
 const amb=(...tags:{label:string;score:number;model:'Trained head'|'Trained head (maybe)'}[]):MusicAnalysis=>({...audio(),instruments:[],soundProfile:{version:1,character:[],roles:[],models:[],disagreement:false,djTags:tags.map(t=>({group:'production' as const,...t}))}});
 it('shows ambience beside any background-ambience tag, keeping the child tag',()=>{
  for(const label of ['rain ambience','water ambience','bird ambience','crowd ambience','machine ambience']){
   const shown=confidentSoundSummary(amb({label,score:.8,model:'Trained head'})).map(s=>`${s.dimension}:${s.label}`);
   expect(shown).toContain('effect:ambience');expect(shown).toContain(`effect:${label}`);
  }
 });
 it('leaves other effects alone',()=>{
  for(const label of ['riser','whoosh','static noise','vinyl crackle'])
   expect(confidentSoundSummary(amb({label,score:.8,model:'Trained head'})).map(s=>s.label)).not.toContain('ambience');
 });
 it('shows one ambience, a maybe only when only maybes back it',()=>{
  expect(confidentSoundSummary(amb({label:'rain ambience',score:.9,model:'Trained head (maybe)'})).find(s=>s.label==='ambience')).toMatchObject({dimension:'effect',maybe:true});
  const both=confidentSoundSummary(amb({label:'rain ambience',score:.9,model:'Trained head (maybe)'},{label:'bird ambience',score:.6,model:'Trained head'})).filter(s=>s.label==='ambience');
  expect(both).toHaveLength(1);expect(both[0].maybe).toBeUndefined();
 });
 it('respects a listener who rejected ambience',()=>{
  const a=amb({label:'rain ambience',score:.8,model:'Trained head'});
  a.soundReviews=[{dimension:'effect',labelId:'ambience',decision:'rejected',scope:'track',at:'2026-11-01T12:00:00Z',evidenceRunId:'r'}];
  expect(confidentSoundSummary(a).map(s=>s.label)).toEqual(['rain ambience']);
 });
});
it('does not revive the retired texture head through a raw CLAP texture prompt (it would fold into atmospheric pad)',()=>{
 expect(confidentSoundSummary(clapOnly('texture','production',.7))).toEqual([]);
});
