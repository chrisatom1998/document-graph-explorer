import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openMusicDecoder } from './decodeMusic';

// Each worker has a separate filesystem. The first input byte identifies both
// the file's duration and its sample, so reads from the wrong file are visible.
const { FFmpeg, workers } = vi.hoisted(() => {
  const workers: FFmpeg[] = [];
  class FFmpeg {
    files = new Map<string, Uint8Array | string>();
    terminated = false;
    constructor() { workers.push(this); }
    load = vi.fn(async () => true);
    terminate() { this.terminated = true; }
    async writeFile(path: string, data: Uint8Array) {
      if (this.terminated || this.files.size) throw new Error('Worker was not clean');
      this.files.set(path, data);
    }
    async readFile(path: string) {
      const data = this.files.get(path);
      if (this.terminated || !data) throw new Error('File missing');
      return data;
    }
    deleteFile = vi.fn(async (path: string) => this.files.delete(path));
    async ffprobe(args: string[]) {
      const input = this.files.get(args[args.indexOf('-o') - 1]) as Uint8Array;
      if (input[0]) this.files.set('probe.json', JSON.stringify({ format: { duration: input[0] } }));
      return -1;
    }
    exec = vi.fn(async (args: string[]) => {
      const input = this.files.get(args[args.indexOf('-i') + 1]) as Uint8Array;
      for (const output of args.filter(arg => arg.endsWith('.f32'))) {
        this.files.set(output, new Uint8Array(new Float32Array([input[0]]).buffer));
      }
      return 0;
    });
  }
  return { FFmpeg, workers };
});
vi.mock('@ffmpeg/ffmpeg', () => ({ FFmpeg }));

const open = (batch: object, id: number, signal?: AbortSignal) =>
  openMusicDecoder(new Blob([new Uint8Array([id])]), 'same-name.wav', signal, batch);

beforeEach(() => { workers.length = 0; vi.useFakeTimers(); });
afterEach(() => { vi.runOnlyPendingTimers(); vi.useRealTimers(); });

it('hands off a clean decoder before preview finishes without sharing audio, metadata or cancellation', async () => {
  const batch = {};
  const abort = new AbortController();
  const first = await open(batch, 1, abort.signal);
  const snapshot = await first.snapshot?.();
  expect(workers[0].files.size).toBe(0);
  const next = await open(batch, 2);
  abort.abort();
  first.close();
  vi.advanceTimersByTime(15_000);
  expect(workers).toHaveLength(1);
  expect(workers[0].load).toHaveBeenCalledOnce();
  expect(workers[0].terminated).toBe(false);
  expect(next.durationSeconds).toBe(2);
  expect((await next.read(0, 1, 16000))[0]).toBe(2);
  expect(snapshot?.rates.get(16000)?.[0]).toBe(1);
  next.close();
  const unknown = await open(batch, 0);
  expect(unknown.durationSeconds).toBe(0);
  unknown.close();
  expect(workers[0].terminated).toBe(true);
});

it('leases each worker exclusively and reopens the original for an uncached rate after handoff', async () => {
  const batch = {};
  const first = await open(batch, 1);
  await first.snapshot?.();
  const next = await open(batch, 2);
  expect((await first.read(0, 1, 22050))[0]).toBe(1);
  first.close();
  expect(workers).toHaveLength(2);
  expect(workers[1].terminated).toBe(true);
  expect((await next.read(0, 1, 32000))[0]).toBe(2);
  next.close();
  expect(workers[0].terminated).toBe(false);
});

it('cancels a replacement during setup without touching a worker already serving another sound', async () => {
  const batch = {};
  const abort = new AbortController();
  const first = await open(batch, 1, abort.signal);
  await first.snapshot?.();
  const next = await open(batch, 2);
  let stoppedDuringSetup = false;
  const write = vi.spyOn(FFmpeg.prototype, 'writeFile').mockImplementationOnce(async () => {
    abort.abort();
    stoppedDuringSetup = workers[1].terminated;
  });
  try {
    await expect(first.read(0, 1, 22050)).rejects.toMatchObject({ name: 'AbortError' });
    expect(stoppedDuringSetup).toBe(true);
    expect((await next.read(0, 1, 16000))[0]).toBe(2);
  } finally { write.mockRestore(); first.close(); next.close(); }
});

it('keeps at most two idle workers, isolates batches and expires or cancels idle sessions', async () => {
  const abort = new AbortController();
  for (const id of [1, 2, 3]) {
    const decoder = await open({}, id, id === 2 ? abort.signal : undefined);
    await decoder.snapshot?.();
    decoder.close();
  }
  expect(workers.map(w => w.terminated)).toEqual([true, false, false]);
  abort.abort();
  expect(workers[1].terminated).toBe(true);
  vi.advanceTimersByTime(15_000);
  expect(workers[2].terminated).toBe(true);
});

it('retires a worker after 50 decodes even across files', async () => {
  const batch = {};
  for (let i = 0; i < 51; i++) {
    const decoder = await open(batch, 1);
    await decoder.snapshot?.();
    decoder.close();
  }
  expect(workers.map(w => w.exec.mock.calls.length)).toEqual([50, 1]);
  expect(workers[0].terminated).toBe(true);
});

it('discards failed decodes and failed cleanup without losing successfully decoded samples', async () => {
  const batch = {};
  const failed = await open(batch, 1);
  workers[0].exec.mockResolvedValueOnce(1);
  await expect(failed.snapshot?.()).rejects.toThrow('could not be decoded');
  failed.close();
  const dirty = await open(batch, 2);
  workers[1].deleteFile.mockImplementation(async path => {
    if (path === 'probe.json') throw new Error('Cleanup failed');
    return workers[1].files.delete(path);
  });
  expect((await dirty.read(0, 1, 16000))[0]).toBe(2);
  dirty.close();
  expect(workers.map(w => w.terminated)).toEqual([true, true]);
  const next = await open(batch, 3);
  expect(workers).toHaveLength(3);
  next.close();
});

it('never lends a worker cancelled during cleanup to another file', async () => {
  const batch = {};
  const abort = new AbortController();
  const decoder = await open(batch, 1, abort.signal);
  workers[0].deleteFile.mockImplementation(async path => {
    if (path === 'probe.json') abort.abort();
    return workers[0].files.delete(path);
  });
  await expect(decoder.snapshot?.()).rejects.toMatchObject({ name: 'AbortError' });
  expect(workers[0].terminated).toBe(true);
  const next = await open(batch, 2);
  expect(workers).toHaveLength(2);
  next.close();
});
