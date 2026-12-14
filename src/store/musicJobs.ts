import {create} from 'zustand';
import type { DocNode } from '../model/types';

interface MusicJobs {
  jobs: Record<string, string>;
  minimized: boolean;
  pendingAudioTags: ReadonlySet<string> | null;
}
export const useMusicJobs = create<MusicJobs>(() => ({ jobs: {}, minimized: false, pendingAudioTags: null }));

/** Foreground imports and Full scans share one queue. Quick jobs can outlive it. */
export function setPendingAudioTags(ids: ReadonlySet<string> | null) {
  useMusicJobs.setState({ pendingAudioTags: ids });
}

/** An existing result stays visible during reanalysis. Only a live pass owns a preview. */
export function usePendingAudioTags(node: DocNode) {
  return useMusicJobs(s => node.fileType === 'audio' && (!node.audio || node.audio.stage === 'preview')
    && (!!s.jobs[node.id] || !!s.pendingAudioTags?.has(node.id)));
}

const controllers=new Map<string,AbortController>();
export function beginMusicJob(id:string){
 controllers.get(id)?.abort();
 const controller=new AbortController();controllers.set(id,controller);
 useMusicJobs.setState(s=>({jobs:{...s.jobs,[id]:'Preparing audio'}}));
 return controller;
}
export function isCurrentMusicJob(id:string,controller:AbortController){return controllers.get(id)===controller&&!controller.signal.aborted;}
export function updateMusicJob(id:string,controller:AbortController,note:string){if(isCurrentMusicJob(id,controller))useMusicJobs.setState(s=>({jobs:{...s.jobs,[id]:note}}));}
export function finishMusicJob(id:string,controller:AbortController){
 if(controllers.get(id)!==controller)return;
 controllers.delete(id);useMusicJobs.setState(s=>{const jobs={...s.jobs};delete jobs[id];return {jobs};});
}
export function cancelMusicJob(id:string){const c=controllers.get(id);if(c){c.abort();finishMusicJob(id,c);}}
export function cancelAllMusicJobs(){
  // Stop only the background jobs. A separate Full import can be running.
  for(const id of controllers.keys())cancelMusicJob(id);
}
