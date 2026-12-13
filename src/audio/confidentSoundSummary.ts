import { confirmedInstrumentList, sourceReviewAllows } from './instrumentEvidence';
import { AMBIENCE_KIDS, AMBIENCE_UMBRELLA, canonicalDjLabel, DJ_HIDDEN_LABELS, DRUM_KIT_LABELS, DRUMS_UMBRELLA, MERGED_DJ_LABELS, mergedDjLabel, type DjGroup } from './djTags';
import { fusionPresentation } from './fusionPresentation';
import { areHiddenSoundTagsShown } from './hiddenSoundTagsSwitch';
import type { MusicAnalysis } from './musicTypes';
import { dimensionLabels, type Dimension, type Interval } from './recognition';
import { SHORT_CLIP_MAX_SECONDS } from './shortClipModel';
import calibratedLabelList from './calibratedLabels.json';
import sampleOnlyLimits from './sampleOnlyCalibration.json';
import unverifiedBlocked from './unverifiedBlocked.json';
import { djReviewAllows, latestSoundReview, resolvedNonSourceLabels } from './soundReviewPolicy';
import { soundReviewKey } from './soundReviewIdentity';
import { FULL_MIX_FAMILY, FULL_MIX_REVISION } from './fullMixHeads';
import { TAGGER_MAX_WINDOWS, TAGGER_MAYBE_SCORE, TAGGER_POLICY, TAGGER_REVISION, TAGGER_SCORE, TAGGER_WINDOW_SECONDS, requiresKeyboardAgreement, taggerCutoff, taggerDecisions, taggerIntervals, taggerPolicyForDuration, taggerTail, type TaggerTag } from './tagger';
import { nativeScoreOutside, type NativeWindowEvidence } from './nativeWindowEvidence';
import { isRuleDescribedLabel } from './timbreDescriptions';

/** Display policy: does not change stored evidence, acceptance or cache identity. Graph links read these tags (soundMatchLabels,
 * musicLinks), so a display change also changes which instrument links a track can form, by design. */
export const SOUND_DISPLAY_POLICY = 'tested-models-tiers-v20';
/** The shipping bar (Chris, 2026-10-10): a detector shows as a normal tag when its held-out precision AND recall on clips and
 * samples are both at least this; below it, a useful detector shows as a faded "maybe". Full songs are a no-regression check
 * only. scripts/head-scorecard.py and scripts/dj-effects/ship.py use the same bar; the tagger's `tested` flags use the 60/30
 * ship line since 2026-10-11 (see TaggerTag.tested). */
export const SOUND_TAG_BAR = .5;
/** A detector score at or above this shows as "likely" (and is the only floor for short clips). */
export const LIKELY_SOUND_CUTOFF = .5;
/** Longer recordings also show "possible" tags from this raw score up to the likely cutoff. Scores are not calibrated probabilities. */
export const TRACK_SOUND_FLOOR = .4;
/** @deprecated kept for older callers: the likely cutoff. */
export const SOUND_DISPLAY_FLOOR = LIKELY_SOUND_CUTOFF;
export type SoundTier = 'likely' | 'possible';
export interface DisplaySound { dimension: Dimension; label: string; origin: 'confirmed by you' | 'model estimate'; scores?: {model:string;score:number}[]; /** Only maybe-level detectors back it. */ maybe?: boolean; /** Model estimates only: possible = best tested score between the track floor and the likely cutoff. */ tier?: SoundTier;
  /** No tested detector exists for this label: shown from the raw CLAP catalog similarity (>= the track floor, after
   * the catalog's own margin check), always as "possible", on recordings longer than one-shots only. */
  uncalibrated?: boolean;
  /** The native aggregate may include unheard sections, but its saved evidence cannot establish a score there. */
  coverageUnknown?: boolean }

/** The strict filter always keeps listener confirmations. An estimate needs tested, likely evidence with known coverage. */
export function isReliableSound(sound: DisplaySound): boolean {
  return sound.origin === 'confirmed by you' ||
    (sound.tier === 'likely' && !sound.maybe && !sound.uncalibrated && !sound.coverageUnknown);
}

/** Labels that have a held-out-tested detector (learned.json / short-clip.json); kept in sync by add-maybe-heads.py and a test. */
export const CALIBRATED_LABELS: ReadonlySet<string> = new Set(calibratedLabelList as string[]);
/** A detector introduced only for samples cannot replace a raw prompt on a full song. */
export const SAMPLE_ONLY_CALIBRATION: ReadonlyMap<string, number> = new Map(Object.entries<number>(sampleOnlyLimits));
const calibratedForDuration = (label: string, seconds: number) =>
  CALIBRATED_LABELS.has(label) && seconds <= (SAMPLE_ONLY_CALIBRATION.get(label) ?? Infinity) + 1e-6;
/** Raw-CLAP fallback floor. Measured on 9,000 clips: at 0.40 only 23% of fallback tags agreed with the clip's own
 * labels, at 0.50 41% (docs/evaluations/open-vocab-2026-10-05/unverified-fallback-cost.json), so the floor is raised. */
export const UNVERIFIED_SOUND_FLOOR = .5;
/** Labels whose fallback tags were measured as almost always wrong (>= 15 firings, < 10% agreement): never shown. */
export const UNVERIFIED_BLOCKED: ReadonlySet<string> = new Set(unverifiedBlocked.blocked);
/** Labels hidden from every model until a detector passes held-out REAL clips (Chris, 2026-10-10). On 2,927 free-tag-set
 * test clips the shipped tagger scored distorted 4% precision and reverse effect 0 of 76 found; its high scores came from
 * code-made renders. A listener's own confirmation still shows. Remove a label once a run passes 50/50 on real clips. */
export const HIDDEN_UNTIL_TESTED: ReadonlySet<string> = new Set(['distorted', 'reverse effect']);
/** One-shots (≤ SHORT_CLIP_MAX_SECONDS) keep the 0.50 rule; longer audio uses the 0.40 floor. */
export const soundDisplayFloor=(durationSeconds:number|undefined)=>Number.isFinite(durationSeconds)&&durationSeconds!>SHORT_CLIP_MAX_SECONDS?TRACK_SOUND_FLOOR:LIKELY_SOUND_CUTOFF;
export const soundTier=(score:number):SoundTier=>score>=LIKELY_SOUND_CUTOFF?'likely':'possible';
const profileNames:Record<string,string>={'AudioSet AST':'AST score','MTG-Jamendo':'Jamendo score','Music CLAP':'CLAP similarity','Reviewed examples':'Reviewed-example similarity','Trained head':'Trained head score','Trained head (maybe)':'Trained head score (maybe)'};
/** Only these scores come from detectors that passed held-out testing; other models still show under Model scores. */
export const TESTED_SCORES=new Set(['Trained head score','Baseline fallback score']);
const MAYBE_SCORES=new Set(['Trained head score (maybe)',TAGGER_MAYBE_SCORE]);
const TRAINED_HEAD_SCORES=new Set(['Trained head score','Trained head score (maybe)']);
/** The trained tagger (src/audio/tagger.ts) passed held-out testing on the tags it decides; below SOUND_TAG_BAR it shows as "maybe". */
TESTED_SCORES.add(TAGGER_SCORE);
/** Jamendo (music-trained) window scores that passed a held-out full-mix check: thresholds were picked on half the
 * frozen OpenMIC test selection and checked on the other half (scripts/calibrate-full-mix-jamendo.py). Only recordings of at
 * least one full ten-second window qualify; shorter loops and one-shots were never measured. */
export const FULL_MIX_JAMENDO_SCORE='Jamendo score (tested on full mixes)';
export const FULL_MIX_MIN_SECONDS=10;
export const FULL_MIX_JAMENDO:Record<string,{label:string;threshold:number}>={
  synthesizer:{label:'synthesizer',threshold:.4},
  'drum kit':{label:'drums',threshold:.4},
  'drum machine':{label:'drums',threshold:.4},
  // Fitted on the train split of Creative Commons SoundCloud tracks that name their instruments
  // (scripts/soundcloud/fit.py, docs/evaluations/soundcloud-2026-10-06).
  piano:{label:'piano',threshold:.4},
  'electric piano':{label:'piano',threshold:.4},
};
TESTED_SCORES.add(FULL_MIX_JAMENDO_SCORE);
/** OpenMIC fusion heads that the accepted release keeps on its Jamendo baseline (no decision probability, so never
 * shown) but whose own head probability passed a held-out full-mix check: thresholds picked on half of the 900 OpenMIC
 * calibration clips and checked on the other half (scripts/dj-fix/calibrate.py). Whole ten-second windows only. */
export const FULL_MIX_HEAD_SCORE='Trained head score (tested on full mixes)';
export const FULL_MIX_HEADS:Record<string,number>={guitar:.4,violin:.4};
TESTED_SCORES.add(FULL_MIX_HEAD_SCORE);
/** On full mixes, the window fusion voice head vetoes other voice estimates when every complete 10 s window is below
 *  this (OpenMIC calibration: voice-present clips all >= 0.33; CLAP head showed voice on instrumental pads at < 0.12). */
export const FULL_MIX_VOICE_VETO=.1;
/** On recordings of at least one full window, these labels need a higher tested score than the track floor: their
 * false alarms on full mixes were measured the same way (scripts/dj-fix/calibrate.py). */
export const FULL_MIX_MIN_TESTED_SCORE:Record<string,number>={trumpet:.5,cello:.55};
/** Full-mix instrument heads (src/audio/fullMixHeads.ts), fitted on 10 s OpenMIC train windows and thresholded on
 * artist-held-out folds. Their stored score maps each head's own threshold to the likely cutoff (0.5). */
export const OPENMIC_HEAD_SCORE='Full-mix head score';
TESTED_SCORES.add(OPENMIC_HEAD_SCORE);
const nativeNames={ast:'AST score',jamendo:'Jamendo score',clap:'CLAP similarity',rhythm:'Tempo score',tonal:'Key score'};
export function confidentSoundSummary(audio: MusicAnalysis, fusionMode?: string): DisplaySound[] {
  return shortHeadVetoes(detectorSummary(audio, fusionMode), audio);
}

/** Agreement must inspect the native evidence before applying any veto that depends on the tagger. */
function detectorSummary(audio: MusicAnalysis, fusionMode?: string): DisplaySound[] {
  const result=new Map<string,DisplaySound>();
  const tagger=taggerDecisions(audio.tagger,audio.durationSeconds);
  const coverage=taggerIntervals(audio.tagger,audio.durationSeconds);
  // A tag marked `tail` also heard the extra window over a short clip's tail (taggerTailStart).
  const extra = taggerTail(audio.tagger, audio.durationSeconds);
  const tailCoverage=extra&&coverage.length?[...coverage,{start:extra.start,end:extra.end}]:coverage;
  const coveredBy=(list:Interval[])=>({start,end}:Interval)=>{
    if(!Number.isFinite(start)||!Number.isFinite(end)||start<0||end<=start||end>audio.durationSeconds+1e-6)return false;
    let through=start;
    for(const interval of list){
      if(interval.end<=through)continue;
      if(interval.start>through+1e-6)return false;
      through=interval.end;if(through>=end-1e-6)return true;
    }
    return false;
  };
  const covered=coveredBy(coverage),coveredTail=coveredBy(tailCoverage);
  const coversRecording=covered({start:0,end:audio.durationSeconds}),coversRecordingTail=coveredTail({start:0,end:audio.durationSeconds});
  // Keep each model's score supported outside the excerpt separate from its recording-wide maximum. A louder
  // in-excerpt false alarm must not be revived by a weaker observation elsewhere. Missing ranges cannot prove coverage.
  const outsideTagger=new Map<string,Map<string,number>>();
  const unknownOutsideTagger=new Map<string,Set<string>>();
  const floor=soundDisplayFloor(audio.durationSeconds);
  const fullMix=Number.isFinite(audio.durationSeconds)&&audio.durationSeconds>=FULL_MIX_MIN_SECONDS;
  const validScore=(score:unknown):score is number=>typeof score==='number'&&Number.isFinite(score)&&score>=floor&&score<=1;
  const qualifies=(dimension:Dimension,label:string,model:string,score:number)=>validScore(score)&&(MAYBE_SCORES.has(model)
    ||(TESTED_SCORES.has(model)&&score>=(fullMix&&dimension==='source'?FULL_MIX_MIN_TESTED_SCORE[label]??floor:floor)));
  const confirmed=confirmedInstrumentList(audio);
  const canonical=(dimension:Dimension,label:string)=>dimension==='character'?canonicalDjLabel('character',label)??label:dimension==='effect'?canonicalDjLabel('production',label)??label:label;
  const tagKeys=(tag:TaggerTag)=>[...tag.decides.map(label=>({dimension:tag.dimension,label})),...(tag.alsoDecides??[])]
    .flatMap(({dimension,label})=>{
      const name=canonical(dimension,label),group=GROUP_OF[dimension],merged=group?mergedDjLabel(group,name):undefined;
      // Replacement applies to the stored identity, its surviving display identity and the names merged into it,
      // so an untested old name (foley hit) cannot revive a sound the tagger decided against before the final fold.
      const survivor=merged?`${DIMENSION_OF[merged.group]}:${merged.label}`:undefined;
      return [`${dimension}:${name}`,...(survivor?[survivor,...(mergedInto().get(survivor)??[])]:[])];
    });
  const tailKeys=new Set(TAGGER_POLICY.tags.filter(t=>t.tail&&extra?.scores[t.output]!==undefined).flatMap(tagKeys));
  // When two detectors disagree on a loop, a repeated copy of the same
  // observation outside the excerpt cannot break the tie. A sound that
  // starts or grows stronger outside it still has independent evidence.
  const disputedLoops = new Set((tagger ?? []).flatMap(d =>
    d.needsAgreement && !d.shown && d.tag.long?.rule === 'agree' && d.tag.long.throughSeconds
      ? tagKeys(d.tag) : []));
  const allowed=(dimension:Dimension,label:string)=>{
    if(dimension==='source')return sourceReviewAllows(audio,label);
    if(dimension==='character')return djReviewAllows(audio,'character',label);
    if(dimension==='effect')return djReviewAllows(audio,'production',label);
    const review=latestSoundReview(audio.soundReviews,dimension,label);return !review||review.decision==='confirmed';
  };
  const human=(dimension:Dimension,raw:string)=>{const label=canonical(dimension,raw);if(allowed(dimension,label))result.set(`${dimension}:${label}`,{dimension,label,origin:'confirmed by you'})};
  for(const label of confirmed??[])human('source',label);
  for(const t of resolvedNonSourceLabels(audio))if(t.source==='confirmed')human(t.group==='character'?'character':'effect',t.label);
  for(const r of audio.soundReviews??[])if(r.decision==='confirmed'&&r.dimension!=='source'&&r.dimension!=='effect'&&r.dimension!=='character')human(r.dimension,r.labelId);
  const estimate=(dimension:Dimension,raw:string,score:unknown,model:string,windowEvidence?:NativeWindowEvidence)=>{
    const label=canonical(dimension,raw);
    const supported=dimensionLabels[dimension].includes(label)||(dimension==='effect'&&!!canonicalDjLabel('production',label));
    if(!supported||!validScore(score)||!allowed(dimension,label))return;
    // warm, airy, metallic… cannot be accuracy-tested, so they come from DSP rules (timbreDescriptions.ts), never from a model.
    if(dimension==='character'&&isRuleDescribedLabel(label))return;
    if(dimension==='source'&&confirmed!==undefined)return;
    if(dimension!=='source'&&audio.confirmedDjTags!==undefined)return;
    const key=`${dimension}:${label}`,old=result.get(key);if(old?.origin==='confirmed by you')return;
    const item=old??{dimension,label,origin:'model estimate' as const,scores:[]};
    item.scores??=[];delete item.coverageUnknown;
    model=profileNames[model]??model;
    const tail=tailKeys.has(key);
    if(tagger?.length&&!(tail?coversRecordingTail:coversRecording)&&model!==TAGGER_SCORE&&model!==TAGGER_MAYBE_SCORE){
      const isCovered = tail ? coveredTail : covered;
      const outside = nativeScoreOutside(windowEvidence, isCovered);
      const inside = disputedLoops.has(key) && windowEvidence?.complete && validScore(outside.score)
        ? nativeScoreOutside(windowEvidence, w => !isCovered(w)).score : undefined;
      if(validScore(outside.score) && (inside === undefined || outside.score > inside)){
        const scores=outsideTagger.get(key)??new Map<string,number>();
        scores.set(model,Math.max(scores.get(model)??0,outside.score));outsideTagger.set(key,scores);
      }
      // Only a tag the existing display policy could show earns this conservative fallback; untested guesses cannot.
      if(outside.unknown&&qualifies(dimension,label,model,score)){
        const models=unknownOutsideTagger.get(key)??new Set<string>();models.add(model);unknownOutsideTagger.set(key,models);
      }
    }
    const same=item.scores!.find(s=>s.model===model);if(same)same.score=Math.max(same.score,score);else item.scores!.push({model,score});result.set(key,item);
  };
  // The recognition ledger and fusion report one window at a time. Collect
  // disputed votes per detector before comparing the peaks on either side of
  // the excerpt, just as for a profile head with a complete list of windows.
  const loopVotes = new Map<string, {
    dimension: Dimension; label: string; model: string; score: number; evidence: NativeWindowEvidence;
  }>();
  const estimateWindow = (dimension: Dimension, label: string, score: unknown, model: string, { start, end }: Interval) => {
    if (!validScore(score)) return;
    const window = { start, end, score };
    if (!disputedLoops.size || !disputedLoops.has(`${dimension}:${canonical(dimension, label)}`)) {
      estimate(dimension, label, score, model, { windows: [window], complete: true });
      return;
    }
    const key = `${dimension}:${label}:${model}`;
    const vote = loopVotes.get(key);
    if (vote) {
      vote.score = Math.max(vote.score, score);
      vote.evidence.windows.push(window);
    } else {
      loopVotes.set(key, { dimension, label, model, score, evidence: { windows: [window], complete: true } });
    }
  };
  // A current observation must reference matching evidence; orphan/historical score rows do not become labels.
  if(audio.recognition){const evidenceById=new Map(audio.recognition.evidence.map(e=>[e.id,e]));for(const observation of audio.recognition.observations){
    if(!['source','effect','character'].includes(observation.dimension))continue;
    for(const id of observation.evidenceIds){const e=evidenceById.get(id);if(!e||e.dimension!==observation.dimension||e.labelId!==observation.labelId)continue;
      estimateWindow(e.dimension,e.labelId,e.score,nativeNames[e.modelId]+(e.derivedFrom?` (${e.derivedFrom.labelId} supports ${e.labelId})`:''),e);
      // Calibrated on whole 10 s windows only: a shorter (e.g. imported) row is not promoted.
      const rule=fullMix&&e.modelId==='jamendo'&&e.dimension==='source'&&e.end-e.start>=FULL_MIX_MIN_SECONDS-1e-6?FULL_MIX_JAMENDO[e.labelId]:undefined;
      if(rule&&e.score>=rule.threshold)estimateWindow('source',rule.label,e.score,FULL_MIX_JAMENDO_SCORE,e);}
  }}else{
    for(const i of audio.instruments)estimate('source',i.label,i.score,'Instrument model',i.windowEvidence??(i.segments?{windows:i.segments,complete:false}:undefined));
    if(audio.instrumentPrediction)estimate('source',audio.instrumentPrediction.label,audio.instrumentPrediction.score,audio.instrumentPrediction.model??'Instrument model');
    for(const model of audio.soundProfile?.models??[])for(const candidate of model.candidates)if(dimensionLabels.source.includes(candidate.label))estimate('source',candidate.label,candidate.score,model.model);
  }
  // Only a complete sound scan: a partial one could hide (bass) evidence from windows the heads never scored.
  const heads=fullMix&&FULL_MIX_REVISION&&audio.instrumentScan?.complete&&audio.fullMix?.revision===FULL_MIX_REVISION?audio.fullMix:undefined;
  if(heads)for(const l of heads.labels)estimate('source',l.label,l.score,OPENMIC_HEAD_SCORE,l.windowEvidence);
  // Profile tags carry their own source-specific display score. Bare character/source strings and AI drafts do not.
  const catalogClap=new Set<string>();
  for(const tag of audio.soundProfile?.djTags??[]){const dim:Dimension=tag.group==='source'?'source':tag.group==='character'?'character':'effect';if(tag.model==='Music CLAP')catalogClap.add(`${dim}:${canonical(dim,tag.label)}`);}
  for(const tag of audio.soundProfile?.djTags??[])estimate(tag.group==='source'?'source':tag.group==='character'?'character':'effect',tag.label,tag.score,tag.model??'Sound tag model',tag.windowEvidence);
  const fusion=fusionPresentation(audio.fusion,audio.durationSeconds,fusionMode??audio.recognition?.mode??'full');
  if(fusion?.qualified)for(const w of fusion.windows)for(const d of w.decisions){
    if(d.state!=='unavailable')estimateWindow('source',d.label,d.decisionProbability,`${d.source==='learned-head'?'Trained head':'Baseline fallback'} score${d.state==='positive'?'':' (below policy acceptance)'}`,w);
    const head=FULL_MIX_HEADS[d.label];
    if(fullMix&&head!==undefined&&w.status==='complete'&&w.end-w.start>=FULL_MIX_MIN_SECONDS-1e-6&&d.source!=='learned-head'&&typeof d.headProbability==='number'&&d.headProbability>=head)estimateWindow('source',d.label,d.headProbability,FULL_MIX_HEAD_SCORE,w);
  }
  for (const { dimension, label, score, model, evidence } of loopVotes.values()) {
    estimate(dimension, label, score, model, evidence);
  }
  // A head that replaces the other models for its instrument: only its own score stands for that instrument.
  // The trained tagger decides after it, so a label both claim follows the tagger.
  if(heads)for(const label of heads.decides)for(const name of FULL_MIX_FAMILY[label]??[label]){
    const key=`source:${name}`,item=result.get(key);if(item?.origin!=='model estimate')continue;
    const own=item.scores!.filter(x=>x.model===OPENMIC_HEAD_SCORE);if(own.length)item.scores=own;else result.delete(key);}
  // The trained tagger replaces evidence inside its excerpt. Native positives from unscored sections remain;
  // a recording-wide negative would claim the tagger listened to audio it never received.
  // An 'agree' rule (long recordings) also needs the existing detectors to show the tag: they are asked without the tagger.
  // Compute native-only decisions lazily, once. A proposed parent cannot corroborate itself.
  let native: Map<string, DisplaySound> | undefined;
  const detectors = () => native ??= new Map(detectorSummary({ ...audio, tagger: undefined }, fusionMode)
    .map(s => [`${s.dimension}:${s.label}`, s]));
  const corroborates = (key: string, proposal: TaggerTag) => {
    const item = detectors().get(key);
    if (item?.origin !== 'model estimate' || !isReliableSound(item)) return false;
    // The independent CLAP head can support the same label. For related labels
    // honor explicit negatives, e.g. a rejected kick cannot rescue weak drums.
    // A hit that already has its own reliable head and enough matching tagger
    // evidence can support the drum family. Never recurse into other parents.
    return !tagger?.some(d => d.tag !== proposal && !d.shown && tagKeys(d.tag).includes(key)
      && !d.needsCorroboration?.includes(key));
  };
  const taggerShown=new Set<string>();
  if(tagger)for(const{tag,shown,score,additive,needsAgreement,needsCorroboration}of tagger){
    const keys=new Set(tagKeys(tag)),primary=`${tag.dimension}:${canonical(tag.dimension,tag.label)}`;
    // A model can replace an entire family of estimates. A listener's decision only
    // covers the sound they reviewed and its aliases (bass and double bass are distinct).
    const review = latestSoundReview(audio.soundReviews, tag.dimension, tag.label);
    if (review && review.decision !== 'confirmed') { result.delete(primary); continue; }
    const confirmedAlias=[...keys].some(key=>result.get(key)?.origin==='confirmed by you');
    const agreed = !confirmedAlias && (shown || needsCorroboration?.some(key => corroborates(key, tag)))
      && (!needsAgreement || [...keys].some(key => detectors().has(key)));
    // 'sole' (taggerPolicy trust) covers recordings up to the tagger's 30 s reach, the lengths it was picked on; on a
    // longer one the tagger hears only the middle, so native positives outside it still stand.
    const sole=tag.trust==='sole'&&audio.durationSeconds<=TAGGER_MAX_WINDOWS*TAGGER_WINDOW_SECONDS+1e-6;
    // 'both' requires an intersection even for the parts that the tagger did not hear.
    const whole=sole||tag.trust==='both';
    // 'either' (taggerPolicy trust): a tagger "no" leaves the other detectors' positives in place.
    if(tag.trust==='either'&&!agreed&&!confirmedAlias)continue;
    for(const key of keys){
      const item=result.get(key);if(item?.origin!=='model estimate')continue;
      if (additive && agreed) {
        // Keep the best score from each native model when a repeated sound is
        // also stored under a merged name, e.g. acoustic guitar -> guitar.
        if (key !== primary && soundReviewKey(item.dimension, item.label) === soundReviewKey(tag.dimension, tag.label)) {
          for (const s of item.scores ?? []) estimate(tag.dimension, tag.label, s.score, s.model);
          if (result.has(primary)) result.delete(key);
        }
        continue;
      }
      if(confirmedAlias||(agreed&&key!==primary)){result.delete(key);continue;}
      // 'sole': the tagger's answer stands for the whole recording, including sections it did not score.
      const outside=whole?undefined:outsideTagger.get(key);
      const unknown=!whole&&item.scores?.some(s=>unknownOutsideTagger.get(key)?.has(s.model));
      item.scores=(item.scores??[]).flatMap(s=>outside?.has(s.model)?[{model:s.model,score:outside.get(s.model)!}]:[]);
      if(unknown&&!item.scores.some(s=>qualifies(item.dimension,item.label,s.model,s.score))){delete item.scores;item.coverageUnknown=true;item.tier='possible';}
      else if(!item.scores.length)result.delete(key);
    }
    if(agreed){estimate(tag.dimension,tag.label,score,tag.tested?TAGGER_SCORE:TAGGER_MAYBE_SCORE);taggerShown.add(primary);}}
  // Alias identity belongs to the sound, not to whether the tagger happens to decide it on this recording.
  // In particular, a long-recording 'detectors' rule or unavailable tagger cannot revive a rejected cymbal alias.
  for(const tag of TAGGER_POLICY.tags.filter(t=>t.alsoDecides?.length)){
    const keys=new Set(tagKeys(tag));
    const review=latestSoundReview(audio.soundReviews,tag.dimension,tag.label);
    if(review&&review.decision!=='confirmed'){for(const key of keys)result.delete(key);}
    else if([...keys].some(key=>result.get(key)?.origin==='confirmed by you'))for(const key of keys)if(result.get(key)?.origin==='model estimate')result.delete(key);
  }
  const tiered=(s:DisplaySound,models:(m:string)=>boolean):DisplaySound=>({...s,tier:soundTier(Math.max(...s.scores!.filter(x=>models(x.model)).map(x=>x.score)))});
  const long=floor===TRACK_SOUND_FLOOR;
  const voiceHeads=fullMix&&fusion?.qualified?fusion.windows.filter(w=>w.status==='complete'&&w.end-w.start>=FULL_MIX_MIN_SECONDS-1e-6)
    .flatMap(w=>w.decisions.filter(d=>d.label==='voice'&&typeof d.headProbability==='number').map(d=>d.headProbability as number)):[];
  // A voice the tagger decided (clips up to its 30 s handoff) was tested on its own and is not vetoed.
  if(voiceHeads.length&&Math.max(...voiceHeads)<FULL_MIX_VOICE_VETO&&!taggerShown.has('source:voice')&&result.get('source:voice')?.origin==='model estimate')result.delete('source:voice');
  const testedBest=(s:DisplaySound)=>Math.max(...s.scores!.filter(x=>TESTED_SCORES.has(x.model)).map(x=>x.score));
  const raised=(s:DisplaySound)=>fullMix&&s.dimension==='source'&&FULL_MIX_MIN_TESTED_SCORE[s.label]!==undefined&&testedBest(s)<FULL_MIX_MIN_TESTED_SCORE[s.label];
  return withoutHiddenTags(drumsUmbrella(ambienceUmbrella(foldMerged([...result.values()].flatMap(s=>s.origin==='confirmed by you'?[s]
    :HIDDEN_UNTIL_TESTED.has(s.label)?[]
    :s.coverageUnknown?[s]
    :s.scores?.some(x=>TESTED_SCORES.has(x.model))?raised(s)?[]:[tiered(s,m=>TESTED_SCORES.has(m))]
    :s.scores?.some(x=>MAYBE_SCORES.has(x.model))?[{...tiered(s,m=>MAYBE_SCORES.has(m)),maybe:true}]
    :long&&!calibratedForDuration(s.label,audio.durationSeconds)&&!UNVERIFIED_BLOCKED.has(s.label)&&catalogClap.has(`${s.dimension}:${s.label}`)&&s.scores?.some(x=>x.model==='CLAP similarity'&&x.score>=UNVERIFIED_SOUND_FLOOR)?[{...s,tier:'possible' as const,uncalibrated:true}]:[]),
    // Merged estimates obey the destination's hidden-label policy and listener choices.
    (dimension,label)=>!HIDDEN_UNTIL_TESTED.has(label)&&allowed(dimension,label)&&(dimension==='source'?confirmed===undefined:audio.confirmedDjTags===undefined)),
    // The umbrella is an estimate under ambience, so it obeys the same rules as any effect estimate.
    ()=>!HIDDEN_UNTIL_TESTED.has(AMBIENCE_UMBRELLA.label)&&allowed(DIMENSION_OF[AMBIENCE_UMBRELLA.group],AMBIENCE_UMBRELLA.label)&&audio.confirmedDjTags===undefined),
    // The umbrella is an estimate under drums, so it obeys the same rules as any source estimate.
    ()=>!HIDDEN_UNTIL_TESTED.has(DRUMS_UMBRELLA.label)&&allowed('source',DRUMS_UMBRELLA.label)&&confirmed===undefined,audio));
}
/** With the hidden-tags switch off, model estimates of a DJ_HIDDEN_LABELS tag are dropped; hand-confirmed tags stay. */
function withoutHiddenTags(sounds:DisplaySound[]):DisplaySound[]{
  if(areHiddenSoundTagsShown())return sounds;
  const group=(d:Dimension):DjGroup|undefined=>d==='source'?'source':d==='effect'?'production':d==='character'?'character':undefined;
  return sounds.filter(s=>{const g=group(s.dimension);return s.origin==='confirmed by you'||!g||!DJ_HIDDEN_LABELS.has(`${g}:${s.label}`);});
}
/** Any shown background-ambience tag (AMBIENCE_KIDS) also shows "ambience", unless ambience already shows at least as
 * strongly. The child tag stays. A listener who rejected ambience, or confirmed their sound tags, gets no umbrella;
 * neither does a child tag the listener confirmed by hand. */
function ambienceUmbrella(sounds:DisplaySound[],canEstimate:()=>boolean):DisplaySound[]{
  const kids=sounds.filter(s=>s.origin==='model estimate'&&s.dimension==='effect'&&AMBIENCE_KIDS.has(`production:${s.label}`));
  if(!kids.length||!canEstimate())return sounds;
  const target=`${DIMENSION_OF[AMBIENCE_UMBRELLA.group]}:${AMBIENCE_UMBRELLA.label}`,key=(s:DisplaySound)=>`${s.dimension}:${s.label}`;
  let best=sounds.find(s=>key(s)===target);
  for(const s of kids){
    const item:DisplaySound={...s,dimension:DIMENSION_OF[AMBIENCE_UMBRELLA.group],label:AMBIENCE_UMBRELLA.label};
    if(!best||stronger(item,best))best=item;
  }
  const at=sounds.findIndex(s=>key(s)===target);
  return at<0?[...sounds,best!]:sounds.map((s,i)=>i===at?best!:s);
}
/** Any shown drum-kit tag (DRUM_KIT_LABELS) also shows drums, unless drums already shows at least as strongly. The kit
 * tag itself stays. A listener who rejected drums, or confirmed their instrument list, gets no umbrella; neither does a
 * kit tag the listener confirmed by hand.
 * With a current tagger result the tagger alone decides drums (taggerPolicy trust 'both'), so the umbrella stays off:
 * kit tags firing on hand claps, knocks and glass added most of drums' false alarms (FSD50K dev-val practice, Chris
 * chose "tagger only" on 2026-11-12, reports/drums-precision-2026-11-10). It still applies when no current tagger ran. */
function drumsUmbrella(sounds:DisplaySound[],canEstimate:()=>boolean,audio:MusicAnalysis):DisplaySound[]{
  // Only when the tagger actually decides drums on this recording: an output dropped as invalid, or a long-recording
  // rule without the per-window scores it needs, leaves the umbrella on.
  if(taggerDecisions(audio.tagger,audio.durationSeconds)?.some(d=>d.tag.decides.includes(DRUMS_UMBRELLA.label)))return sounds;
  // Only model estimates: a tag the listener confirmed by hand shows exactly as they picked it.
  const kit=sounds.filter(s=>s.origin==='model estimate'&&s.dimension==='effect'&&DRUM_KIT_LABELS.has(`production:${s.label}`));
  if(!kit.length||!canEstimate())return sounds;
  const key=(s:DisplaySound)=>`${s.dimension}:${s.label}`,drums=`${DIMENSION_OF[DRUMS_UMBRELLA.group]}:${DRUMS_UMBRELLA.label}`;
  let best=sounds.find(s=>key(s)===drums);
  for(const s of kit){
    const item:DisplaySound={...s,dimension:DIMENSION_OF[DRUMS_UMBRELLA.group],label:DRUMS_UMBRELLA.label};
    if(!best||stronger(item,best))best=item;
  }
  const at=sounds.findIndex(s=>key(s)===drums);
  return at<0?[...sounds,best!]:sounds.map((s,i)=>i===at?best!:s);
}
/** Below the keyboard handoff, require the CLAP head and the tagger to agree
 * when both are available. For one-shots enabled on the strength of agreement,
 * a missing or invalid tagger cannot qualify a head by itself. Reviewed examples
 * and previously supported longer clips retain their existing fallback. */
function shortHeadVetoes(sounds: DisplaySound[], audio: MusicAnalysis): DisplaySound[] {
  const { durationSeconds, tagger } = audio;
  if (!(durationSeconds > 0) || durationSeconds >= FULL_MIX_MIN_SECONDS) return sounds;
  const oneShot = durationSeconds <= SHORT_CLIP_MAX_SECONDS;
  return sounds.filter(s => {
    if (s.origin === 'confirmed by you' || s.dimension !== 'source') return true;
    // Drums already went through the tagger when it was available. A kit
    // fallback carries the hit's score, not the score of a new drums head.
    if (s.label === DRUMS_UMBRELLA.label) return true;
    const policy = TAGGER_POLICY.tags.find(t => t.dimension === 'source' && t.label === s.label);
    if (!policy) return true;
    const keyboard = requiresKeyboardAgreement(policy, durationSeconds);
    const gatedHit = oneShot && taggerPolicyForDuration(policy, durationSeconds).trust === 'both' && (policy.oneShotOnly || policy.oneShotThreshold !== undefined);
    if (!keyboard && !gatedHit) return true;
    // Untested scores may accompany a head without having decided the label.
    const deciding = (s.scores ?? []).filter(x => TESTED_SCORES.has(x.model) || MAYBE_SCORES.has(x.model));
    if (!deciding.length || !deciding.every(x => TRAINED_HEAD_SCORES.has(x.model))) return true;
    const score = tagger?.revision === TAGGER_REVISION ? tagger.scores[policy.output] : undefined;
    if (score === undefined || !Number.isFinite(score) || score < 0 || score > 1) return !oneShot;
    return score >= taggerCutoff(policy, durationSeconds);
  });
}
const GROUP_OF:Partial<Record<Dimension,DjGroup>>={source:'source',effect:'production',character:'character'};
const DIMENSION_OF:Record<DjGroup,Dimension>={source:'source',production:'effect',character:'character'};
let mergedIntoCache:Map<string,string[]>|undefined;
/** Surviving display identity -> the old identities MERGED_DJ_LABELS folds into it. */
function mergedInto():Map<string,string[]>{
  if(mergedIntoCache)return mergedIntoCache;
  mergedIntoCache=new Map();
  for(const[from,to]of Object.entries(MERGED_DJ_LABELS)){
    const[group,label]=from.split(':') as [DjGroup,string],key=`${DIMENSION_OF[to.group]}:${to.label}`;
    mergedIntoCache.set(key,[...(mergedIntoCache.get(key)??[]),`${DIMENSION_OF[group]}:${label}`]);
  }
  return mergedIntoCache;
}
const strength=(s:DisplaySound)=>[s.origin==='confirmed by you'?3:s.uncalibrated?0:s.maybe?1:2,s.tier==='possible'?0:1,Math.max(0,...(s.scores??[]).map(x=>x.score))];
const stronger=(a:DisplaySound,b:DisplaySound)=>{const x=strength(a),y=strength(b);for(let i=0;i<x.length;i++)if(x[i]!==y[i])return x[i]>y[i];return false;};
/** Shows each merged-away label (MERGED_DJ_LABELS) under the name it merged into, keeping the stronger of the two
 * entries. A tag the listener rejected under the kept name is not revived through the old one. */
function foldMerged(sounds:DisplaySound[],canEstimate:(dimension:Dimension,label:string)=>boolean):DisplaySound[]{
  const out=new Map<string,DisplaySound>();
  for(const s of sounds){
    const group=GROUP_OF[s.dimension],m=group?mergedDjLabel(group,s.label):undefined;
    const item=m&&(m.group!==group||m.label!==s.label)?{...s,dimension:DIMENSION_OF[m.group],label:m.label}:s;
    if(item!==s&&item.origin!=='confirmed by you'&&!canEstimate(item.dimension,item.label))continue;
    const key=`${item.dimension}:${item.label}`,old=out.get(key);
    if(!old||stronger(item,old))out.set(key,item);
  }
  return [...out.values()];
}

