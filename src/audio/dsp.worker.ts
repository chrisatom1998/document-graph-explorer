import { StructureFeatures, detectStructure, type TrackStructure } from './structure';
import { versionPrintFrames } from './versionPrint';
import { onsetCandidates, type OnsetCandidate } from './eventWindows';
import { TimbreFeatures, type TimbreSummary } from './timbre';

declare const self: DedicatedWorkerGlobalScope;

export type DspWorkerRequest =
  | { id: number; kind: 'structure-add'; sessionId: number; samples: Float32Array }
  | { id: number; kind: 'structure-finish'; sessionId: number }
  | { id: number; kind: 'structure-abort'; sessionId: number }
  | { id: number; kind: 'version-print-frames'; samples: Float32Array; frames: number }
  | { id: number; kind: 'onset-candidates'; samples: Float32Array; offset: number }
  | { id: number; kind: 'timbre'; excerpts: Float32Array[] };

export type DspWorkerResponse =
  | { id: number; result: true | TrackStructure | undefined | Uint8Array | OnsetCandidate[] | TimbreSummary }
  | { id: number; error: string };

const structureSessions = new Map<number, StructureFeatures>();

self.onmessage = ({ data }: MessageEvent<DspWorkerRequest>) => {
  const { id } = data;
  try {
    if (data.kind === 'structure-add') {
      let features = structureSessions.get(data.sessionId);
      if (!features) {
        features = new StructureFeatures();
        structureSessions.set(data.sessionId, features);
      }
      features.add(data.samples);
      self.postMessage({ id, result: true });
      return;
    }
    if (data.kind === 'structure-finish') {
      const features = structureSessions.get(data.sessionId);
      structureSessions.delete(data.sessionId);
      const result = features ? detectStructure(features.blocks) : undefined;
      self.postMessage({ id, result });
      return;
    }
    if (data.kind === 'structure-abort') {
      structureSessions.delete(data.sessionId);
      self.postMessage({ id, result: true });
      return;
    }
    if (data.kind === 'version-print-frames') {
      const bytes = versionPrintFrames(data.samples, data.frames);
      self.postMessage({ id, result: bytes }, [bytes.buffer]);
      return;
    }
    if (data.kind === 'onset-candidates') {
      const candidates = onsetCandidates(data.samples, data.offset);
      self.postMessage({ id, result: candidates });
      return;
    }
    if (data.kind === 'timbre') {
      const features = new TimbreFeatures();
      for (const excerpt of data.excerpts) features.add(excerpt);
      self.postMessage({ id, result: features.summary() });
      return;
    }
  } catch (error) {
    self.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
  }
};
