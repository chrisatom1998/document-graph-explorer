// @vitest-environment jsdom
import {afterEach,beforeEach,expect,it} from 'vitest';
import {cleanup,fireEvent,render,screen,within} from '@testing-library/react';
import MainSoundAttributes, {isLikely,likelyExtraSounds,setAttributesOpenSetting,setShowUnconfirmedSetting,soundAttributeRows} from './MainSoundAttributes';
import MusicFeatures from './MusicFeatures';
import {sanitizeMusicAnalysis, type MusicAnalysis} from '../audio/musicTypes';
import type {DocNode} from '../model/types';
import {createRecognition,recordEvidence} from '../audio/recognition';
import {FUSION_LABELS} from '../audio/fusion';
import { FULL_MIX_REVISION } from '../audio/fullMixHeads';
import { TAGGER_REVISION } from '../audio/tagger';
// Most tests inspect the expanded contents; the collapse itself has its own test below.
beforeEach(()=>{setAttributesOpenSetting(true);});
afterEach(()=>{cleanup();setShowUnconfirmedSetting(false);setAttributesOpenSetting(false);});
const audio=():MusicAnalysis=>({version:2,durationSeconds:8,analyzedSeconds:8,instruments:[],notes:[]});
it('retains the original trained tagger and full-mix scores after corrections without suggesting the labels again', () => {
  const a = audio();
  a.durationSeconds = a.analyzedSeconds = 15;
  a.tagger = {
    revision: TAGGER_REVISION, windows: 1, scores: { 'cat:electric piano': .42, 'cat:violin / fiddle': .62, 'cat:harp': .32 },
    intervals: [{ start: 0, end: 10 }], tail: { start: 5, end: 15, scores: { 'cat:harp': .79 } },
  };
  a.fullMix = { revision: FULL_MIX_REVISION!, windows: 1, labels: [{ label: 'bass', score: .72, segments: [] }], decides: ['bass'] };
  const at = '2026-10-31T12:00:00Z';
  a.soundTagFixes = [
    { dimension: 'source', label: 'electric piano', action: 'remove', at },
    { dimension: 'source', label: 'violin / fiddle', action: 'keep', at },
    { dimension: 'source', label: 'bass', action: 'remove', at },
  ];
  const before = structuredClone(a);
  const node = { title: 'neutral.wav' };
  render(<MainSoundAttributes audio={a} node={node} />);
  const piano = screen.getByText('electric piano').closest('li');
  expect(piano).toHaveTextContent('removed by you');
  expect(piano).toHaveTextContent('Trained tagger · raw peak score 0.420');
  const violin = screen.getByText('violin / fiddle').closest('li');
  expect(violin).toHaveTextContent('confirmed by you');
  expect(violin).toHaveTextContent('raw peak score 0.620');
  expect(screen.queryByText('violin')).toBeNull();
  expect(screen.getByText('harp').closest('li')).toHaveTextContent('raw peak score 0.320 · tail score 0.790');
  expect(screen.getByText('bass').closest('li')).toHaveTextContent('Full-mix head · score 0.720');
  expect(likelyExtraSounds(a, node, new Set())).toEqual([]);
  expect(a).toEqual(before);
});

it('reports each window on a multi-window tagger run without promoting raw detector scores to suggestions', () => {
  const a = audio();
  a.durationSeconds = a.analyzedSeconds = 30;
  a.tagger = { revision: TAGGER_REVISION, windows: 3, scores: { 'cat:guitar': .87 }, windowScores: { 'cat:guitar': [.12, .87, .36] } };
  a.fullMix = { revision: FULL_MIX_REVISION!, windows: 3, labels: [{ label: 'bass', score: .73, segments: [] }], decides: ['bass'] };
  const node = { title: 'neutral.wav' };
  render(<MainSoundAttributes audio={a} node={node} />);
  expect(screen.getByText(/window scores 0.120, 0.870, 0.360/)).toBeVisible();
  expect(likelyExtraSounds(a, node, new Set())).toEqual([]);
});

it('keeps earlier detector versions available as historical evidence only', () => {
  const a = audio();
  a.tagger = { revision: 'old', windows: 1, scores: { 'cat:guitar': .93 } };
  a.fullMix = { revision: 'old', windows: 1, labels: [{ label: 'bass', score: .96, segments: [] }], decides: [] };
  render(<MainSoundAttributes audio={a} node={{ title: 'neutral.wav' }} />);
  expect(screen.queryByText('guitar')).toBeNull();
  expect(screen.queryByText('bass')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Show unconfirmed (2)' }));
  expect(screen.getByText('Earlier tagger · raw peak score 0.930')).toBeVisible();
  expect(screen.getByText('Earlier full-mix head · score 0.960')).toBeVisible();
});
it('makes weak native labels, roles, voice styles, and all candidates visible without changing tags or data',()=>{
 const a=audio();a.recognition=createRecognition(8,'full');recordEvidence(a.recognition,'ast',{start:0,end:8},[{dimension:'source',labelId:'piano',score:.23}]);
 a.soundProfile={version:1,disagreement:true,character:['bright'],roles:['melody'],voice:{basis:'Music CLAP',style:'vocal chops',corroborated:false},models:[{model:'Music CLAP',complete:false,candidates:['piano','flute','violin','cello','guitar'].map(label=>({label,score:.2}))}]};
 const before=structuredClone(a);render(<MainSoundAttributes audio={a} node={{title:'neutral.wav'}}/>);fireEvent.click(screen.getByRole('button',{name:/Show unconfirmed/}));
 expect(screen.getByText('guitar')).toBeVisible();expect(screen.getByText('vocal chops')).toBeVisible();expect(screen.getByText('melody')).toBeVisible();expect(screen.getByText(/score range 0.230/)).toBeVisible();expect(screen.getByText(/models disagree/)).toBeVisible();expect(a).toEqual(before);
});
it.each(['rejected','uncertain'] as const)('keeps %s labels explicitly subordinate to the saved review',decision=>{
 const a=audio();a.instruments=[{label:'piano',score:.9}];a.soundReviews=[{dimension:'source',labelId:'piano',decision,scope:'track',at:'now',evidenceRunId:'qa'}];
 const row=soundAttributeRows(a,{title:'piano.wav'}).find(x=>x.label==='piano');expect(row?.review).toBe(`${decision==='uncertain'?'unsure':decision} by you`);
});
it('marks stale estimates superseded by explicit empty corrections',()=>{
 const a=audio();a.confirmedDjTags={source:[],production:[],character:[]};a.instruments=[{label:'piano',score:.9}];
 expect(soundAttributeRows(a,{title:'piano.wav'})[0].review).toBe('superseded by your source corrections');
});
it('retains a native instrument absent from the DJ source picker after a saved collection is restored', () => {
  const a = audio();
  a.confirmedInstruments = ['cymbal'];
  a.confirmedDjTags = { source: ['cymbal'], production: [], character: [] };
  const restored = sanitizeMusicAnalysis(JSON.parse(JSON.stringify(a)))!;
  expect(restored.confirmedDjTags?.source).toEqual([]);
  expect(restored.confirmedInstruments).toEqual(['cymbal']);
  expect(soundAttributeRows(restored, { title: 'neutral.wav' })).toEqual([
    expect.objectContaining({ dimension: 'source', label: 'cymbal', review: 'confirmed by you' }),
  ]);
});
it('preserves the same confirmation under a merged instrument name before and after restoring a collection', () => {
  const a = audio();
  a.confirmedInstruments = ['acoustic guitar'];
  a.instruments = [{ label: 'guitar', score: .72, status: 'possible' }, { label: 'bass guitar', score: .81, status: 'possible' }];
  for (const current of [a, sanitizeMusicAnalysis(JSON.parse(JSON.stringify(a)))!]) {
    const rows = soundAttributeRows(current, { title: 'neutral.wav' });
    expect(rows).toEqual([
      expect.objectContaining({ label: 'guitar', score: .72, review: 'confirmed by you' }),
      expect.objectContaining({ label: 'bass guitar', score: .81, review: 'superseded by your source corrections' }),
    ]);
  }
});
it('includes saved DJ sources that have since moved to production', () => {
  const a = audio();
  a.confirmedDjTags = { source: ['turntable'], production: [], character: [] };
  expect(soundAttributeRows(a, { title: 'neutral.wav' })).toEqual([
    expect.objectContaining({ dimension: 'effect', label: 'vinyl scratch', review: 'confirmed by you' }),
  ]);
});
it('preserves a rejected voice source on its dependent style',()=>{
 const a=audio();a.soundProfile={version:1,character:[],roles:[],models:[],disagreement:false,voice:{basis:'Music CLAP',style:'vocal chops',corroborated:false}};
 a.soundReviews=[{dimension:'source',labelId:'voice',decision:'rejected',scope:'track',at:'now',evidenceRunId:'qa'}];
 expect(soundAttributeRows(a,{title:'neutral.wav'}).find(row=>row.dimension==='vocal')?.review).toBe('voice rejected by you');
});
it('keeps filename measurements separate from audio and exposes alternatives and pitch confidence',()=>{
 const a=audio();a.tempo={bpm:90,confidence:.3,alternatives:[180]};a.key={tonic:2,mode:'minor',strength:.7};a.detectedPitch={pitchClass:2,confidence:.8};
 render(<MainSoundAttributes audio={a} node={{title:'piano_120BPM_Cminor.wav'}}/>);
 expect(screen.getByText(/90 BPM · confidence 0.300 · alternatives 180/)).toBeVisible();expect(screen.getByText('120 BPM · not audio evidence')).toBeVisible();expect(screen.getByText(/D minor · strength 0.700/)).toBeVisible();expect(screen.getByText(/confidence 0.800/)).toBeVisible();
});
it.each([
 ['a clip under two seconds','hit.wav',1.2],
 ['a named one-shot of two seconds or more','Pack/One Shots/Bell.wav',4],
])('prints no audio tempo for %s',(_case,title,seconds)=>{
 const a=audio();a.durationSeconds=a.analyzedSeconds=seconds;a.tempo={bpm:142,confidence:.8,alternatives:[71]};
 render(<MainSoundAttributes audio={a} node={{title,fileType:'audio'}}/>);
 expect(screen.getByText('Audio tempo').nextElementSibling).toHaveTextContent('Uncertain / unavailable');
 expect(screen.queryByText(/142 BPM/)).toBeNull();
});
it('shows a brief incomplete warning instead of component diagnostics',()=>{
 const a=audio();a.recognition=createRecognition(8,'full');a.recognition.jobs[0].status='unsupported';a.recognition.jobs[0].unsupportedReason='Input too short';
 render(<MainSoundAttributes audio={a} node={{title:'neutral.wav'}}/>);expect(screen.getByText('Some audio analysis is incomplete or unavailable.')).toBeVisible();expect(screen.queryByText(/ast: unsupported/)).toBeNull();expect(screen.getByText(/Source: unknown or unsupported/)).toBeVisible();
});
it('keeps the attributes inside the collapsed Technical details in the actual music panel',()=>{
 const a=audio();a.instruments=[{label:'piano',score:.22,status:'possible'}];
 const node:DocNode={id:'qa',kind:'document',fileType:'audio',title:'neutral.wav',topics:[],entities:[],keywords:[],wordCount:0,cluster:0,degree:0,status:'ok',audio:a};
 render(<MusicFeatures node={node}/>);const region=screen.getByRole('region',{name:'All sound attributes'});
 expect(region.closest('details')).not.toBeNull();expect(screen.getByText('Technical details').closest('details')).not.toHaveAttribute('open');
 fireEvent.click(screen.getByText('Technical details'));fireEvent.click(screen.getByRole('button',{name:/Show unconfirmed/}));
 expect(within(region).getByText('piano')).toBeVisible();expect(screen.queryByRole('button',{name:/^(Confirm|Reject|Unsure)$/})).toBeNull();
});
it('exposes experimental classifier states without promoting them to verified labels',()=>{
 const a=audio();a.durationSeconds=10;a.fusion={version:1,scope:'window',validation:'unvalidated',identity:{modelSha256:'a'.repeat(64),policySha256:'b'.repeat(64),scorerSha256:'c'.repeat(64)},planned:1,counts:{complete:1,failed:0,unsupported:0,empty:0},omittedWindows:0,windows:[{start:0,end:10,status:'complete',decisions:FUSION_LABELS.map(label=>({label,state:'uncertain',source:'learned-head',headProbability:.2,decisionProbability:.2,eligible:false,positiveGroups:2,negativeGroups:2}))}]};
 const rows=soundAttributeRows(a,{title:'neutral.wav'});expect(rows).toHaveLength(20);expect([...rows[0].evidence][0]).toContain('Experimental, disabled classifier · uncertain');expect([...rows[0].evidence][0]).toContain('head not enabled');
});

it('hides coverage and model-status counts while retaining sound labels and scores',()=>{
 const a=audio();a.recognition=createRecognition(8,'full');a.recognition.status='complete';for(const job of a.recognition.jobs)job.status='complete';a.instrumentScan={complete:true,analyzedSeconds:8,windows:1,mode:'full'};a.soundProfile={version:1,character:[],roles:[],disagreement:false,models:[{model:'Music CLAP',complete:true,candidates:[{label:'piano',score:.7}]}]};const before=structuredClone(a);
 render(<MainSoundAttributes audio={a} node={{title:'neutral.wav'}}/>);expect(screen.getByText('piano')).toBeVisible();expect(screen.getByText(/score 0.700/)).toBeVisible();expect(screen.queryByText('Analysis coverage and limits')).toBeNull();expect(screen.queryByText(/Audio analysis:|saved candidates|s of excerpts|Instrument scan:|ast: complete/)).toBeNull();expect(screen.queryByRole('status')).toBeNull();expect(a).toEqual(before);
});

it('folds unconfirmed evidence behind a toggle while keeping reviewed labels visible',()=>{
 const a=audio();a.instruments=[{label:'piano',score:.9}];a.soundProfile={version:1,character:['bright'],roles:[],models:[],disagreement:false};a.soundReviews=[{dimension:'source',labelId:'piano',decision:'confirmed',scope:'track',at:'now',evidenceRunId:'qa'}];
 render(<MainSoundAttributes audio={a} node={{title:'neutral.wav'}}/>);
 expect(screen.getByText('piano')).toBeVisible();expect(screen.queryByText('bright')).toBeNull();
 const box=screen.getByRole('button',{name:'Show unconfirmed (1)'});expect(box).toHaveAttribute('aria-pressed','false');
 fireEvent.click(box);expect(screen.getByText('bright')).toBeVisible();
 fireEvent.click(screen.getByRole('button',{name:'Hide unconfirmed (1)'}));expect(screen.queryByText('bright')).toBeNull();
});

it('displays stronger model scores without treating them as probabilities and folds weaker ones',()=>{
 const a=audio();a.soundProfile={version:1,character:[],roles:[],disagreement:false,models:[{model:'Music CLAP',complete:true,candidates:[{label:'bright',score:.62},{label:'dark',score:.31}]}]};
 render(<MainSoundAttributes audio={a} node={{title:'neutral.wav'}}/>);
 expect(screen.getByText('bright')).toBeVisible();expect(screen.getByText(/model score ≥ 0\.50/)).toBeVisible();expect(screen.queryByText('dark')).toBeNull();
 expect(screen.getByRole('button',{name:'Show unconfirmed (1)'})).toBeVisible();
});

it('keeps the show-unconfirmed choice when the panel remounts',()=>{
 const a=audio();a.soundProfile={version:1,character:['dark'],roles:[],disagreement:false,models:[]};
 const first=render(<MainSoundAttributes audio={a} node={{title:'neutral.wav'}}/>);
 fireEvent.click(screen.getByRole('button',{name:/Show unconfirmed/}));expect(screen.getByText('dark')).toBeVisible();
 first.unmount();
 render(<MainSoundAttributes audio={a} node={{title:'other.wav'}}/>);
 expect(screen.getByText('dark')).toBeVisible();
 fireEvent.click(screen.getByRole('button',{name:/Hide unconfirmed/}));
});
it('starts collapsed and keeps the open choice when another sound is shown',()=>{
 setAttributesOpenSetting(false);
 const a=audio();a.instruments=[{label:'piano',score:.9}];
 const view=render(<MainSoundAttributes audio={a} node={{title:'one.wav'}}/>);
 const toggle=screen.getByRole('button',{name:'All sound attributes'});
 expect(toggle).toHaveAttribute('aria-expanded','false');expect(screen.getByText('piano')).not.toBeVisible();
 fireEvent.click(toggle);expect(toggle).toHaveAttribute('aria-expanded','true');expect(screen.getByText('piano')).toBeVisible();
 view.unmount();render(<MainSoundAttributes audio={a} node={{title:'two.wav'}}/>);
 expect(screen.getByRole('button',{name:'All sound attributes'})).toHaveAttribute('aria-expanded','true');
});
it('offers only probability-like, unreviewed scores of 0.5+ as likely extras',()=>{
 const a=audio();a.recognition=createRecognition(8,'full');
 recordEvidence(a.recognition,'jamendo',{start:0,end:8},[{dimension:'source',labelId:'oboe',score:.8}]);
 recordEvidence(a.recognition,'clap',{start:0,end:8},[{dimension:'source',labelId:'flute',score:.9}]);
 recordEvidence(a.recognition,'ast',{start:0,end:8},[{dimension:'source',labelId:'piano',score:.7},{dimension:'source',labelId:'cello',score:.3}]);
 a.soundReviews=[{dimension:'source',labelId:'piano',decision:'rejected',scope:'track',at:'now',evidenceRunId:'qa'}];
 const labels=likelyExtraSounds(a,{title:'neutral.wav'},new Set()).map(r=>r.label);
 expect(labels).toEqual(['oboe']); // CLAP similarity, reviewed labels and weak scores never count
 expect(likelyExtraSounds(a,{title:'neutral.wav'},new Set(['oboe']))).toEqual([]);
});
it('never offers labels hidden until they pass real clips as likely extras',()=>{
 const a=audio();a.soundProfile={version:1,character:[],roles:[],models:[],disagreement:false,djTags:[
  {group:'production',label:'reverse effect',score:.95,model:'AudioSet AST'},{group:'character',label:'distorted',score:.95,model:'AudioSet AST'},{group:'production',label:'riser',score:.9,model:'AudioSet AST'}]};
 expect(likelyExtraSounds(a,{title:'neutral.wav'},new Set()).map(r=>r.label)).toEqual(['riser']);
 expect(soundAttributeRows(a,{title:'neutral.wav'}).filter(isLikely).map(r=>r.label)).toEqual(['riser']);
});

it('projects downlifter attribute evidence and likely extras to one falling character row',()=>{
 const a=audio();a.soundProfile={version:1,character:[],roles:[],models:[],disagreement:false,djTags:[{group:'production',label:'downlifter',score:.9,model:'AudioSet AST'},{group:'character',label:'falling',score:.8,model:'AudioSet AST'}]};
 const before=structuredClone(a),node={title:'neutral.wav'};
 expect(soundAttributeRows(a,node)).toHaveLength(1);
 expect(soundAttributeRows(a,node)[0]).toMatchObject({dimension:'character',label:'falling',probabilityScore:.9});
 expect(likelyExtraSounds(a,node,new Set()).map(r=>r.label)).toEqual(['falling']);
 expect(likelyExtraSounds(a,node,new Set(['falling']))).toEqual([]);
 expect(a).toEqual(before);
});
it.each(['confirmed','rejected','uncertain'] as const)('preserves the latest %s review across downlifter and falling attribute evidence',decision=>{
 const a=audio();a.soundProfile={version:1,character:[],roles:[],models:[],disagreement:false,djTags:[{group:'production',label:'downlifter',score:.9,model:'Trained head'}]};
 a.soundReviews=[{dimension:'effect',labelId:'downlifter',decision:'confirmed',scope:'track',at:'now',evidenceRunId:'qa'},{dimension:'character',labelId:'falling',decision,scope:'track',at:'now',evidenceRunId:'qa'}];
 const rows=soundAttributeRows(a,{title:'neutral.wav'});expect(rows).toHaveLength(1);
 expect(rows[0]).toMatchObject({dimension:'character',label:'falling',review:`${decision==='uncertain'?'unsure':decision} by you`});
 expect(likelyExtraSounds(a,{title:'neutral.wav'},new Set())).toEqual([]);
});
it('recognizes a legacy saved downlifter correction after projecting attribute rows',()=>{
 const a=audio();a.confirmedDjTags={source:[],production:['downlifter'],character:[]};
 expect(soundAttributeRows(a,{title:'neutral.wav'})).toEqual([expect.objectContaining({dimension:'character',label:'falling',review:'confirmed by you'})]);
});
