import { fusionConfiguration, installedFusionIdentity, supportsFusionInput, fusionRuntimeSupported } from './fusionRelease';
import { fusionPresentation } from './fusionPresentation';
import {getDb} from '../persistence/db';
import { taggerInferenceThreads } from './musicRuntime';
import {sanitizeMusicAnalysis,INSTRUMENT_ANALYSIS_REVISION,TEMPO_ANALYSIS_REVISION,KEY_ANALYSIS_REVISION,type MusicAnalysis,type MusicAnalysisMode} from './musicTypes';
import { MODEL_IDS,recognitionConfiguration,type ModelJob } from './recognition';
const PREFIX='music-analysis:v2:';
// About 30 KB per track. Parsed documents already keep each track's analysis;
// these copies serve tracks that were removed, renamed or moved and come back.
export const MUSIC_CACHE_LIMIT=1000;
const LIMIT=MUSIC_CACHE_LIMIT;
/** Scoped to an ingestion batch: reuse bytes and manifests across Quick/Full without
 * hiding model updates from the next batch. Failed fetches are never retained. */
export function createMusicCacheContext() {
 const hashes = new WeakMap<Blob, Promise<string>>();
 let manifests: Promise<unknown[]> | undefined;
 return {
  fingerprint(blob: Blob): Promise<string> {
   let pending = hashes.get(blob);
   if (!pending) {
    pending = blob.arrayBuffer().then(bytes => crypto.subtle.digest('SHA-256', bytes))
     .then(hash => Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join(''));
    hashes.set(blob, pending);
    void pending.catch(() => { if (hashes.get(blob) === pending) hashes.delete(blob); });
   }
   return pending;
  },
  manifests(): Promise<unknown[]> {
   if (!manifests) {
    const attempt = Promise.all(['music-model','jamendo-model','sound-model','tagger-model'].map(async directory => {
     const response = await fetch(`${import.meta.env.BASE_URL}${directory}/manifest.json`, {cache:'no-cache', signal:AbortSignal.timeout(2000)});
     if (!response.ok) throw new Error('Model manifest unavailable');
     const manifest = await response.json();
     if (!manifest.sha256 || typeof manifest.sha256 !== 'object' || Array.isArray(manifest.sha256) || !Object.entries(manifest.sha256).length
      || !Object.entries(manifest.sha256).every(([name, hash]) => name.length > 0 && typeof hash === 'string' && /^[a-f0-9]{64}$/i.test(hash))) throw new Error('Model hashes unavailable');
     return [directory, manifest.revision ?? '', Object.entries(manifest.sha256).sort(([a], [b]) => a.localeCompare(b))];
    }));
    manifests = attempt;
    void attempt.catch(() => { if (manifests === attempt) manifests = undefined; });
   }
   return manifests;
  },
 };
}
export type MusicCacheContext = ReturnType<typeof createMusicCacheContext>;
export async function musicCacheKey(blob:Blob, mode:MusicAnalysisMode, context = createMusicCacheContext()):Promise<string|undefined>{
 try {
  const [hash, manifests] = await Promise.all([context.fingerprint(blob), context.manifests()]);
  const tagger = taggerInferenceThreads() === 4 ? ['tagger-threads-4'] : [];
  return PREFIX+JSON.stringify([hash,mode,INSTRUMENT_ANALYSIS_REVISION,TEMPO_ANALYSIS_REVISION,KEY_ANALYSIS_REVISION,recognitionConfiguration(mode),manifests,fusionConfiguration(),blob.type,...tagger]);
 }catch{return undefined;}
}
const intervalKey=({start,end}:{start:number;end:number})=>`${start}:${end}`;
function closedJob(job:ModelJob):boolean {
 if(job.status!=='complete'||!job.planned.length)return false;
 const planned=new Set(job.planned.map(intervalKey));
 const attempted=new Set(job.attempted.map(intervalKey));
 const successful=new Set(job.successful.map(intervalKey));
 return job.attempted.every(interval=>planned.has(intervalKey(interval)))
  && job.successful.every(interval=>planned.has(intervalKey(interval))&&attempted.has(intervalKey(interval)))
  && [...planned].every(key=>attempted.has(key)&&successful.has(key));
}
/** A sub-2.048s clip deliberately skips Jamendo; its completed instrument scan is still reusable. */
function shortClipJamendoUnsupported(job:ModelJob,duration:number):boolean {
 return job.modelId==='jamendo'&&duration<2.048&&job.status==='unsupported'&&!!job.unsupportedReason
  && !job.attempted.length&&!job.successful.length;
}
function completeCurrent(audio:MusicAnalysis|undefined,mime?:string):boolean {
 const recognition=audio?.recognition;
 if(!audio?.instrumentScan?.complete||audio.stage==='preview'||recognition?.status!=='complete'||recognition.configurationHash!==recognitionConfiguration(recognition.mode,audio.durationSeconds))return false;
 const release=installedFusionIdentity();
 const needsFusion=!!release && fusionRuntimeSupported() && supportsFusionInput(audio.durationSeconds,recognition.mode,mime);
 if(release && audio.classifierConfiguration!==fusionConfiguration())return false;
 if(needsFusion && !fusionPresentation(audio.fusion,audio.durationSeconds,recognition.mode,release)?.qualified)return false;
 if(!needsFusion && audio.fusion)return false;
 // A key from an older method (or the fallback when the key network could not load) is re-estimated.
 if(audio.keyRevision!==undefined&&audio.keyRevision<KEY_ANALYSIS_REVISION)return false;
 if(recognition.jobs.length!==MODEL_IDS.length||new Set(recognition.jobs.map(job=>job.modelId)).size!==MODEL_IDS.length)return false;
 return recognition.jobs.every(job=>closedJob(job)||shortClipJamendoUnsupported(job,audio.durationSeconds));
}
export async function readMusicCache(key:string,mime?:string):Promise<MusicAnalysis|undefined>{
 try {const entry=await (await getDb()).get('settings',key) as {audio?:unknown}|undefined;
  const audio=sanitizeMusicAnalysis(entry?.audio, { trustedCache: true });
  return completeCurrent(audio,mime)?audio:undefined;
 }catch{return undefined;}
}
export async function writeMusicCache(key:string,audio:MusicAnalysis,mime?:string):Promise<void>{
 if(!completeCurrent(audio,mime))return;
 const {confirmedDjTags:_tags,confirmedInstruments:_instruments,copilotProperties:_copilot,soundReviews:_reviews,soundTagFixes:_fixes,...automatic}=audio;
 void _tags;void _instruments;void _copilot;void _reviews;void _fixes;
  try {
  const db=await getDb(),tx=db.transaction('settings','readwrite');
  void tx.done.catch(()=>{});
  await tx.store.put({audio:automatic,savedAt:Date.now()},key);
  const keys=(await tx.store.getAllKeys()).filter(k=>k.startsWith(PREFIX));
  await tx.done;
  if(keys.length>LIMIT){
   // Read dates in bounded batches on a readonly tx so 1,000+ track payloads are not held in RAM
   // at once and the settings store is not write-locked during the scan; trim to 90% for hysteresis.
   const readTx=db.transaction('settings','readonly');
   void readTx.done.catch(()=>{});
   const entries:{key:string;savedAt:number}[]=[];
   for(let i=0;i<keys.length;i+=64){
    const batch=await Promise.all(keys.slice(i,i+64).map(async k=>({key:k,savedAt:((await readTx.store.get(k)) as {savedAt?:number})?.savedAt??0})));
    entries.push(...batch);
   }
   await readTx.done;
   entries.sort((a,b)=>a.savedAt-b.savedAt);
   const delTx=db.transaction('settings','readwrite');
   void delTx.done.catch(()=>{});
   for(const entry of entries.slice(0,entries.length-Math.floor(LIMIT*.9)))await delTx.store.delete(entry.key);
   await delTx.done;
  }
 }catch{/* Cache failures never prevent analysis. */}
}
export function musicCacheFingerprint(key:string):string {return JSON.stringify(JSON.parse(key.slice(PREFIX.length)).slice(2,7));}
/** Loaded weights depend on revisions and manifests, not on Quick/Full: interleaved modes share workers. */
export function musicWorkerFingerprint(key: string): string {
 const parts = JSON.parse(key.slice(PREFIX.length));
 // The worker also uses these verified manifest entries to key its feature cache.
 return JSON.stringify({ revisions: parts.slice(2, 5), manifests: parts[6] });
}
