import { afterEach, describe, expect, it, vi } from 'vitest';
import { StructureFeatures, detectStructure } from './structure';
import { versionPrintFrames } from './versionPrint';
import { onsetCandidates } from './eventWindows';
import { TimbreFeatures } from './timbre';

describe('dspRunner', () => {
  afterEach(async () => {
    vi.useRealTimers();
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

  function installTrackedWorker() {
    let created = 0;
    let terminated = 0;
    const sessions = new Map<number, number[]>();
    const finishedLengths: number[] = [];

    class TrackedDspWorker {
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: ((event: ErrorEvent) => void) | null = null;
      constructor() { created++; }
      postMessage(data: Record<string, unknown>) {
        queueMicrotask(() => {
          const id = data.id as number;
          const sid = data.sessionId as number;
          if (data.kind === 'structure-add') {
            const list = sessions.get(sid) ?? [];
            list.push((data.samples as Float32Array).length);
            sessions.set(sid, list);
            this.onmessage?.({ data: { id, result: true } } as MessageEvent);
          } else if (data.kind === 'structure-finish') {
            const list = sessions.get(sid) ?? [];
            sessions.delete(sid);
            const totalSamples = list.reduce((sum, len) => sum + len, 0);
            finishedLengths.push(totalSamples);
            this.onmessage?.({ data: { id, result: { durationSeconds: totalSamples / 16000, sections: [] } } } as MessageEvent);
          } else if (data.kind === 'structure-abort') {
            sessions.delete(sid);
            this.onmessage?.({ data: { id, result: true } } as MessageEvent);
          }
        });
      }
      terminate() {
        terminated++;
        sessions.clear();
      }
    }

    vi.stubGlobal('window', {});
    vi.stubGlobal('Worker', TrackedDspWorker);
    return {
      get created() { return created; },
      get terminated() { return terminated; },
      finishedLengths,
    };
  }

  it('keeps the DSP worker alive across >60s decode gaps while a structure session is open', async () => {
    vi.useFakeTimers();
    const stats = installTrackedWorker();
    vi.resetModules();
    const runner = await import('./dspRunner');

    const chunk = new Float32Array(16000);
    const session = runner.createDspStructureSession();
    await session.add(chunk.slice());
    await vi.advanceTimersByTimeAsync(90_000);
    expect(stats.terminated).toBe(0);

    await session.add(chunk.slice());
    const structure = await session.finish();
    expect(stats.created).toBe(1);
    expect(stats.terminated).toBe(0);
    expect(stats.finishedLengths).toEqual([32000]);
    expect(structure).toBeDefined();

    await vi.advanceTimersByTimeAsync(60_000);
    expect(stats.terminated).toBe(1);
  });

  it('defers idle teardown until all concurrent structure sessions finish or abort', async () => {
    vi.useFakeTimers();
    const stats = installTrackedWorker();
    vi.resetModules();
    const runner = await import('./dspRunner');

    const chunk = new Float32Array(16000);
    const first = runner.createDspStructureSession();
    const second = runner.createDspStructureSession();
    await first.add(chunk.slice());
    await second.add(chunk.slice());
    await first.finish();

    await vi.advanceTimersByTimeAsync(90_000);
    expect(stats.terminated).toBe(0);

    second.abort();
    await Promise.resolve();
    expect(stats.terminated).toBe(0);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(stats.terminated).toBe(1);
  });

  it('rejects subsequent session calls after disposeDspWorker terminates an open session', async () => {
    const stats = installTrackedWorker();
    vi.resetModules();
    const runner = await import('./dspRunner');

    const chunk = new Float32Array(16000);
    const session = runner.createDspStructureSession();
    await session.add(chunk.slice());
    runner.disposeDspWorker();
    expect(stats.terminated).toBe(1);

    await expect(session.add(chunk.slice())).rejects.toThrow('DSP structure session was reset after worker termination.');
    await expect(session.finish()).rejects.toThrow('DSP structure session was reset after worker termination.');
    expect(stats.created).toBe(1);
  });
});
