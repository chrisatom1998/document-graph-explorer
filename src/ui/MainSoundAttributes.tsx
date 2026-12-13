import { useSyncExternalStore } from 'react';
import type { DocNode } from '../model/types';
import type { MusicAnalysis } from '../audio/musicTypes';
import { KEY_NAMES, keyName } from '../audio/musicTypes';
import { musicNameHints } from '../audio/nameHints';
import { resolveTempoKey } from '../audio/resolvedTempoKey';
import { ONE_SHOT_MAX_SECONDS } from '../audio/clipShapeName';
import { confirmedInstrumentList } from '../audio/instrumentEvidence';
import { canonicalDjLabel, DJ_HIDDEN_LABELS, mergedDjLabel, sanitizeConfirmedDjTags, soundLabelText } from '../audio/djTags';
import { areHiddenSoundTagsShown } from '../audio/hiddenSoundTagsSwitch';
import { projectedCopilotProperties } from '../audio/soundReviewPolicy';
import { fusionPresentation } from '../audio/fusionPresentation';
import { isRuleDescribedLabel } from '../audio/timbreDescriptions';
import { soundReviewKey } from '../audio/soundReviewIdentity';
import { soundTagFixState } from '../audio/soundTagFixes';
import { HIDDEN_UNTIL_TESTED } from '../audio/confidentSoundSummary';
import { TAGGER_POLICY, TAGGER_REVISION, taggerDecisions } from '../audio/tagger';
import { FULL_MIX_REVISION } from '../audio/fullMixHeads';
import type { Dimension } from '../audio/recognition';
import './MainSoundAttributes.css';

type Attribute = { dimension: Dimension; label: string; evidence: Set<string>; review?: string; score?: number;
  /** Best score from a model whose output is probability-like (AST, Jamendo, trained heads); CLAP similarity never counts. */
  probabilityScore?: number };
/** A model score at or above this moves an unreviewed label into the main list. Scores are model-scale, not probabilities. */
export const LIKELY_SCORE = .5;
/** Labels hidden until they pass real clips (HIDDEN_UNTIL_TESTED) are never promoted from a model score; they stay folded away. */
export const isLikely = (row: Attribute) => !row.review && !HIDDEN_UNTIL_TESTED.has(row.label) && (row.score ?? 0) >= LIKELY_SCORE;
const dimensionName: Record<Dimension,string> = {source:'Source',effect:'Effect / sound type',character:'Character',vocal:'Vocal form',role:'Musical role'};
const score = (value: number | null | undefined) => typeof value === 'number' && Number.isFinite(value) ? value.toFixed(3) : 'unavailable';
const canonical = (dimension: Dimension, label: string) => dimension === 'effect' ? canonicalDjLabel('production',label) ?? label : dimension === 'character' ? canonicalDjLabel('character',label) ?? label : label;

/** All saved label evidence, visibly attributed. This does not decide the Sounds tags or mutate analysis. */
export function soundAttributeRows(audio: MusicAnalysis, node: Pick<DocNode,'title'|'path'>, purpose: 'details' | 'suggestions' = 'details'): Attribute[] {
  const rows = new Map<string,Attribute>();
  // Index the latest decision once for all detector outputs. A listener's chosen
  // spelling and dimension own the row, even if a model used a different alias.
  const reviews = new Map(audio.soundReviews?.map(r => [soundReviewKey(r.dimension, r.labelId), r]));
  const fixed = soundTagFixState(audio.soundTagFixes);
  const confirmedTags = sanitizeConfirmedDjTags(audio.confirmedDjTags);
  // The native instrument picker can save labels (e.g. cymbal) outside the DJ source catalog.
  // Resolve the same list as the Sounds row and compare identities after merging display names.
  const confirmed = confirmedInstrumentList(confirmedTags ? { ...audio, confirmedDjTags: confirmedTags } : audio);
  const sourceKeys = new Set(confirmed?.map(label => soundReviewKey('source', label)));
  const add = (dimension: Dimension, raw: string, evidence: string, evidenceScore?: number, probabilityLike = false) => {
    let label = canonical(dimension,raw);
    if (dimension === 'source' || dimension === 'effect' || dimension === 'character') {
      const merged = mergedDjLabel(dimension === 'effect' ? 'production' : dimension,label);
      dimension = merged.group === 'production' ? 'effect' : merged.group;
      label = merged.label;
    }
    const key = soundReviewKey(dimension, label);
    const existing = rows.get(key);
    const row = existing ?? {dimension,label,evidence:new Set<string>()};
    if (typeof evidenceScore === 'number' && Number.isFinite(evidenceScore)) {
      row.score = Math.max(row.score ?? 0, evidenceScore);
      if (probabilityLike) row.probabilityScore = Math.max(row.probabilityScore ?? 0, evidenceScore);
    }
    row.evidence.add(evidence);
    if (existing) return;
    const review = reviews.get(key);
    row.review = review ? `${review.decision === 'uncertain' ? 'unsure' : review.decision} by you`
      : sourceKeys.has(key) ? 'confirmed by you'
      : dimension === 'source' && confirmed !== undefined ? 'superseded by your source corrections'
      : dimension !== 'source' && confirmedTags !== undefined ? confirmedTags[dimension === 'character' ? 'character' : 'production'].includes(label) ? 'confirmed by you' : 'superseded by your sound corrections'
      : undefined;
    if (dimension === 'vocal' && !review) {
      const voiceReview=reviews.get(soundReviewKey('source','voice'));
      if(voiceReview && voiceReview.decision!=='confirmed')row.review=`voice ${voiceReview.decision==='uncertain'?'unsure':voiceReview.decision} by you`;
      else if(confirmed!==undefined&&!confirmed.includes('voice'))row.review='superseded by your source corrections';
    }
    const fix = fixed.get(key);
    if (fix && !row.review) row.review = fix.show ? 'confirmed by you' : 'removed by you';
    rows.set(key,row);
  };
  for (const label of confirmed ?? []) add('source',label,'Saved source correction');
  for (const group of ['production','character'] as const) for (const label of confirmedTags?.[group] ?? []) add(group === 'production' ? 'effect' : 'character',label,'Saved sound correction');
  for (const review of reviews.values()) add(review.dimension,review.labelId,'Saved review; latest decision takes precedence');
  for (const fix of fixed.values()) add(fix.dimension, fix.label, 'Saved correction to this clip’s Sounds row');
  // Raw scores are evidence only. Save the work of formatting all outputs when
  // building the short list of suggestions, which cannot use them.
  if (purpose === 'details') {
    const { tagger, fullMix } = audio;
    if (tagger) for (const { output, dimension, label } of TAGGER_POLICY.tags) {
      const peak = tagger.scores[output];
      if (!Number.isFinite(peak)) continue;
      const current = tagger.revision === TAGGER_REVISION;
      const windows = tagger.windowScores?.[output];
      const tail = tagger.tail?.scores[output];
      const parts = [current ? 'Trained tagger' : 'Earlier tagger', `raw peak score ${score(peak)}`];
      if (windows && windows.length > 1) parts.push(`window scores ${windows.map(score).join(', ')}`);
      if (tail !== undefined) parts.push(`tail score ${score(tail)}`);
      add(dimension, label, parts.join(' · '), current ? Math.max(peak, tail ?? 0) : undefined);
    }
    if (fullMix) for (const { label, score: value } of fullMix.labels) {
      const current = fullMix.revision === FULL_MIX_REVISION;
      add('source', label, `${current ? 'Full-mix head' : 'Earlier full-mix head'} · score ${score(value)}`, current ? value : undefined);
    }
  }
  for (const item of audio.instruments) add('source',item.label,`Audio instrument model · ${item.status ?? 'estimate'} · score ${score(item.score)}`,item.score,true);
  if (audio.instrumentPrediction) { const p=audio.instrumentPrediction; add('source',p.label,`${p.model ?? 'Audio model'} · closest match, unconfirmed · score ${score(p.score)} · margin ${score(p.margin)}`,p.score); }
  const evidence = new Map(audio.recognition?.evidence.map(e=>[e.id,e]));
  const windows = new Map<string,{dimension:Dimension;label:string;model:string;status:string;scores:number[];probabilityLike:boolean}>();
  for (const observation of audio.recognition?.observations ?? []) {
    const matches = observation.evidenceIds.map(id=>evidence.get(id)).filter(e=>e && e.dimension===observation.dimension && e.labelId===observation.labelId);
    if (!matches.length) add(observation.dimension,observation.labelId,`Audio observation · ${observation.status} · score unavailable`);
    for (const e of matches) if (e) {
      const model=e.modelId+(e.derivedFrom?` (derived from ${e.derivedFrom.labelId})`:''), key=`${e.dimension}:${e.labelId}:${model}:${observation.status}`;
      const group=windows.get(key)??{dimension:e.dimension,label:e.labelId,model,status:observation.status,scores:[],probabilityLike:(e.modelId==='ast'||e.modelId==='jamendo')&&!e.derivedFrom};
      if(Number.isFinite(e.score))group.scores.push(e.score); windows.set(key,group);
    }
  }
  for(const group of windows.values())add(group.dimension,group.label,`${group.model} audio · ${group.status} · score range ${group.scores.length?`${score(Math.min(...group.scores))}–${score(Math.max(...group.scores))}`:'unavailable'}`,group.scores.length?Math.max(...group.scores):undefined,group.probabilityLike);
  const profile=audio.soundProfile;
  if(profile?.resemblance)add('source',profile.resemblance,'Audio profile · resemblance only, not identification');
  if(profile?.source)add('source',profile.source.label,`${profile.source.basis} audio estimate${profile.source.corroborated?' · corroborated, not confirmed':''}`);
  if(profile?.voice){add('source','voice',`${profile.voice.basis} audio estimate`);if(profile.voice.style)add('vocal',profile.voice.style,`${profile.voice.basis} audio style estimate`);}
  for(const label of profile?.character??[])add('character',label,'Audio profile · estimated character');
  for(const label of profile?.roles??[])add('role',label,'Audio profile · estimated role');
  for(const tag of profile?.djTags??[])add(tag.group==='source'?'source':tag.group==='production'?'effect':'character',tag.label,`${tag.model??'Audio model'} · unconfirmed · score ${score(tag.score)}`,tag.score,tag.model==='AudioSet AST'||tag.model==='MTG-Jamendo'||tag.model==='Trained head');
  for(const model of profile?.models??[])for(const candidate of model.candidates){
    const dimension=canonicalDjLabel('character',candidate.label)?'character':canonicalDjLabel('production',candidate.label)?'effect':'source';
    add(dimension,candidate.label,`${model.model} · ${model.complete?'model guess':'partial model guess'} · score ${score(candidate.score)}`,candidate.score,model.complete&&(model.model==='AudioSet AST'||model.model==='MTG-Jamendo'));
  }
  const fusion=fusionPresentation(audio.fusion,audio.durationSeconds,audio.recognition?.mode??'full');
  const classifier = new Map<string,{label:string;state:string;source:string;eligible:boolean;head:number[];decision:number[]}>();
  if(fusion)for(const window of fusion.windows)for(const d of window.decisions){
    const key=`${d.label}:${d.state}:${d.source}:${d.eligible}`;
    const group=classifier.get(key)??{label:d.label,state:d.state,source:d.source,eligible:d.eligible,head:[],decision:[]};
    if(d.headProbability!==null)group.head.push(d.headProbability);
    if(d.decisionProbability!==null)group.decision.push(d.decisionProbability);
    classifier.set(key,group);
  }
  const range=(values:number[])=>values.length?`${score(Math.min(...values))}–${score(Math.max(...values))}`:'unavailable';
  for(const d of classifier.values())add('source',d.label,
    `${fusion!.qualified?'Source classifier':audio.fusion?.imported?'Imported, unverified classifier':'Experimental, disabled classifier'} · ${d.state} · ${d.source} · head score range ${range(d.head)} · decision score range ${range(d.decision)}${d.eligible?'':' · head not enabled'}`);
  const hints=musicNameHints(node);
  for(const label of hints.instruments?.value??[])add('source',label,`From ${hints.instruments!.source} · not audio evidence`);
  for(const item of projectedCopilotProperties(audio).current)add(item.group==='source'?'source':item.group==='production'?'effect':'character',item.label,`${audio.copilotProperties?.model??'AI'} metadata suggestion · not a listening assessment`);
  // Model evidence for the rule-described words (warm, airy…) is not shown; a reviewed one stays as your decision.
  return [...rows.values()].filter(row => row.review || row.dimension !== 'character' || !isRuleDescribedLabel(row.label));
}

/**
 * Unreviewed labels a probability-like model scores at LIKELY_SCORE or more, for the Sounds row's separate
 * untested suggestions. Display only. `exclude` holds labels and alias identities already in the Sounds row.
 */
export function likelyExtraSounds(audio: MusicAnalysis, node: Pick<DocNode,'title'|'path'>, exclude: ReadonlySet<string>): Attribute[] {
  const seen = new Set(exclude);
  // The display policy has already considered these detections, including its
  // score and agreement gates. A raw score cannot undo a veto via another row.
  // Keep all scores accessible in Technical details.
  for (const tag of audio.soundProfile?.djTags ?? []) {
    if (tag.model === 'Trained head' || tag.model === 'Trained head (maybe)') {
      seen.add(soundReviewKey(tag.group === 'production' ? 'effect' : tag.group, tag.label));
    }
  }
  for (const { tag } of taggerDecisions(audio.tagger, audio.durationSeconds) ?? []) {
    for (const label of tag.decides) seen.add(soundReviewKey(tag.dimension, label));
    for (const alias of tag.alsoDecides ?? []) seen.add(soundReviewKey(alias.dimension, alias.label));
  }
  return soundAttributeRows(audio,node,'suggestions')
    .filter(row => !row.review && !HIDDEN_UNTIL_TESTED.has(row.label) && (row.probabilityScore ?? 0) >= LIKELY_SCORE)
    .sort((a,b) => (b.probabilityScore ?? 0) - (a.probabilityScore ?? 0))
    .filter(({dimension, label}) => {
      const key = soundReviewKey(dimension, label);
      if (seen.has(label) || seen.has(key)) return false;
      const group = dimension === 'effect' ? 'production' : dimension;
      if (!areHiddenSoundTagsShown() && DJ_HIDDEN_LABELS.has(`${group}:${label}`)) return false;
      seen.add(label);
      seen.add(key);
      return true;
    })
    .slice(0, 6);
}

/** One shared setting, so it survives the panel remounting when analysis updates or another sound is selected. */
let showUnconfirmedSetting = false;
const settingListeners = new Set<() => void>();
const subscribeSetting = (listener: () => void) => { settingListeners.add(listener); return () => { settingListeners.delete(listener); }; };
export const setShowUnconfirmedSetting = (value: boolean) => { showUnconfirmedSetting = value; settingListeners.forEach(listener => listener()); };
/** Collapsed by default; shared the same way so the choice survives switching sounds. */
let attributesOpenSetting = false;
export const setAttributesOpenSetting = (value: boolean) => { attributesOpenSetting = value; settingListeners.forEach(listener => listener()); };

export default function MainSoundAttributes({audio,node}:{audio:MusicAnalysis;node:Pick<DocNode,'title'|'path'>&Partial<Pick<DocNode,'fileType'>>}) {
  const rows=soundAttributeRows(audio,node), hints=musicNameHints(node);
  // A one-shot has no tempo, and the estimate on a clip under 2 s is never used (resolveTempoKey): do not print it here either.
  const audioTempo=resolveTempoKey({path:node.path,title:node.title,fileType:node.fileType,audio}).tempo
    && !(audio.durationSeconds>0 && audio.durationSeconds<ONE_SHOT_MAX_SECONDS) ? audio.tempo : undefined;
  const showUnconfirmed=useSyncExternalStore(subscribeSetting,()=>showUnconfirmedSetting,()=>false);
  const open=useSyncExternalStore(subscribeSetting,()=>attributesOpenSetting,()=>false);
  // Rows you have reviewed always stay, as do unreviewed labels a model scores at 50% or more; the rest fold away.
  const unconfirmed=rows.filter(r=>!r.review&&!isLikely(r)), shown=showUnconfirmed?rows:rows.filter(r=>r.review||isLikely(r));
  const recognition=audio.recognition;
  const incomplete = audio.stage === 'preview' || !!recognition && (recognition.status !== 'complete' || !!recognition.truncated || recognition.jobs.some(job => job.status !== 'complete'))
    || !!audio.instrumentScan && !audio.instrumentScan.complete || audio.soundProfile?.models.some(model => !model.complete)
    || !!audio.fusion && (audio.fusion.counts.failed > 0 || audio.fusion.counts.unsupported > 0 || audio.fusion.omittedWindows > 0);
  const audioKey=audio.key && hints.key?.value.tonic===audio.key.tonic && hints.key.value.mode===audio.key.mode ? hints.key.displayName : audio.key ? keyName(audio.key) : undefined;
  return <section className="main-sound-attributes" aria-label="All sound attributes">
    <h4><button type="button" className="main-sound-attributes__head" aria-expanded={open} aria-controls="main-sound-attributes-body" onClick={()=>setAttributesOpenSetting(!open)}>All sound attributes</button></h4>
    <div id="main-sound-attributes-body" hidden={!open}>
    <dl className="main-sound-attributes__measurements">
      <div><dt>Audio tempo</dt><dd>{audioTempo?`${audioTempo.bpm} BPM · confidence ${score(audioTempo.confidence)}`:'Uncertain / unavailable'}{audioTempo?.alternatives?.length?` · alternatives ${audioTempo.alternatives.join(' / ')} BPM`:''}</dd></div>
      <div><dt>Audio key</dt><dd>{audio.key?`${audioKey} · strength ${score(audio.key.strength)}`:'Uncertain / unavailable'}</dd></div>
      <div><dt>Audio pitch</dt><dd>{audio.detectedPitch?`${KEY_NAMES[audio.detectedPitch.pitchClass]} · confidence ${score(audio.detectedPitch.confidence)} · pitch alone does not establish a key`:'Uncertain / unavailable'}</dd></div>
      {hints.tempo&&<div><dt>Tempo from {hints.tempo.source}</dt><dd>{hints.tempo.value} BPM · not audio evidence</dd></div>}
      {hints.key&&<div><dt>Key from {hints.key.source}</dt><dd>{hints.key.displayName} · not audio evidence</dd></div>}
      {hints.pitch&&<div><dt>Pitch from {hints.pitch.source}</dt><dd>{KEY_NAMES[hints.pitch.value]} · not audio evidence</dd></div>}
    </dl>
    {unconfirmed.length>0&&<button type="button" className="main-sound-attributes__toggle" aria-pressed={showUnconfirmed} onClick={()=>setShowUnconfirmedSetting(!showUnconfirmed)}>{showUnconfirmed?'Hide':'Show'} unconfirmed ({unconfirmed.length})</button>}
    {shown.length>0&&<ul className="main-sound-attributes__labels">{shown.map(row=><li key={`${row.dimension}:${row.label}`}>
      <strong>{soundLabelText(row.label)}</strong> <span>· {dimensionName[row.dimension]} · {row.review??(isLikely(row)?'model score ≥ 0.50':'unconfirmed evidence')}</span>
      <ul>{[...row.evidence].map(e=><li key={e}>{e}</li>)}</ul>
    </li>)}</ul>}
    {incomplete&&<p role="status">Some audio analysis is incomplete or unavailable.</p>}
    {audio.soundProfile?.disagreement&&<p>Instrument models disagree; the estimate is uncertain.</p>}
    {(['source','effect','character','vocal','role'] as const).filter(d=>!rows.some(r=>r.dimension===d)).map(d=><p key={d}>{dimensionName[d]}: unknown or unsupported by the available evidence.</p>)}
    </div>
  </section>;
}

