import { afterEach, describe, expect, it, vi } from 'vitest';
import { StructureFeatures, detectStructure } from './structure';
import { versionPrintFrames } from './versionPrint';
import { onsetCandidates } from './eventWindows';
import { TimbreFeatures } from './timbre';

describe('dspRunner', () => {
  afterEach(async () => {
    const mod = await import('./dspRunner');
    mod.disposeDspWorker();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('offloads DSP passes to a dedicated worker in browser environments', async () => {
    const posted: string[] = [];
    const sessions = new Map<number, StructureFeatures>();
    class MockDspWorker {
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: ((event: ErrorEvent) => void) | null = null;
      postMessage(data: Record<string, unknown>) {
        posted.push(String(data.kind));
        queueMicrotask(() => {
          const id = data.id as number;
          if (data.kind === 'structure-add') {
            const sid = data.sessionId as number;
            const s = sessions.get(sid) ?? new StructureFeatures();
            sessions.set(sid, s);
            s.add(data.samples as Float32Array);
            this.onmessage?.({ data: { id, result: true } } as MessageEvent);
          } else if (data.kind === 'structure-finish') {
            const sid = data.sessionId as number;
            const s = sessions.get(sid);
            sessions.delete(sid);
            this.onmessage?.({ data: { id, result: s ? detectStructure(s.blocks) : undefined } } as MessageEvent);
          } else if (data.kind === 'version-print-frames') {
            const bytes = versionPrintFrames(data.samples as Float32Array, data.frames as number);
            this.onmessage?.({ data: { id, result: bytes } } as MessageEvent);
          } else if (data.kind === 'onset-candidates') {
            const candidates = onsetCandidates(data.samples as Float32Array, data.offset as number);
            this.onmessage?.({ data: { id, result: candidates } } as MessageEvent);
          } else if (data.kind === 'timbre') {
            const features = new TimbreFeatures();
            for (const ex of data.excerpts as Float32Array[]) features.add(ex);
            this.onmessage?.({ data: { id, result: features.summary() } } as MessageEvent);
          }
        });
      }
      terminate() {}
    }

    vi.stubGlobal('window', {});
    vi.stubGlobal('Worker', MockDspWorker);
    vi.resetModules();
    const runner = await import('./dspRunner');

    const pcm = new Float32Array(16000);
    for (let i = 0; i < pcm.length; i++) pcm[i] = Math.sin(2 * Math.PI * 440 * i / 16000) * 0.5;

    const session = runner.createDspStructureSession();
    await session.add(pcm.slice());
    await session.finish();
    const vp = await runner.runVersionPrintFrames(pcm.slice(), 1);
    const onsets = await runner.runOnsetCandidates(pcm.slice(), 0);
    const timbre = await runner.runTimbreExcerpts([pcm.slice()]);

    expect(posted).toEqual(['structure-add', 'structure-finish', 'version-print-frames', 'onset-candidates', 'timbre']);
    expect(vp).toBeInstanceOf(Uint8Array);
    expect(Array.isArray(onsets)).toBe(true);
    expect(timbre).toBeDefined();
  });
});
