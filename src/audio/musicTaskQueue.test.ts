import { expect, it, vi } from 'vitest';
import { MusicTaskQueue } from './musicTaskQueue';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(r => { resolve = r; });
  return { promise, resolve };
}

it('previews every waiting song before allowing two deeper checks', async () => {
  const queue = new MusicTaskQueue(2);
  const first = deferred();
  const second = deferred();
  const third = deferred();
  const deep = deferred();
  const started: string[] = [];
  const schedule = (priority: 'preview' | 'analysis', name: string, task: ReturnType<typeof deferred>) =>
    queue.schedule(priority, async () => { started.push(name); await task.promise; });
  const a = schedule('preview', 'preview A', first);
  const b = schedule('preview', 'preview B', second);
  const c = schedule('preview', 'preview C', third);
  const x = schedule('analysis', 'deep A', deep);
  const y = schedule('analysis', 'deep B', deep);
  const z = schedule('analysis', 'deep C', deep);
  await Promise.resolve();
  expect(started).toEqual(['preview A', 'preview B']);
  first.resolve();
  await a;
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(started).toEqual(['preview A', 'preview B', 'preview C']);
  second.resolve();
  await b;
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(started).toHaveLength(3); // The remaining preview owns the barrier.
  third.resolve();
  await c;
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(started).toEqual(['preview A', 'preview B', 'preview C', 'deep A', 'deep B']);
  deep.resolve();
  await Promise.all([x, y, z]);
  expect(started.at(-1)).toBe('deep C');
});

it('cancels a queued song promptly without ever opening its decoder', async () => {
  const queue = new MusicTaskQueue(1);
  const active = deferred();
  const running = queue.schedule('preview', () => active.promise);
  const controller = new AbortController();
  let opened = false;
  const queued = queue.schedule('preview', async () => { opened = true; }, controller.signal);
  const rejection = expect(queued).rejects.toMatchObject({ name: 'AbortError' });
  controller.abort();
  await rejection;
  active.resolve();
  await running;
  expect(opened).toBe(false);
});

it('continues the folder after a preview fails', async () => {
  const queue = new MusicTaskQueue(1);
  const failed = queue.schedule('preview', async () => { throw Error('Cannot decode'); });
  const next = queue.schedule('analysis', async () => 'next song');
  await expect(failed).rejects.toThrow('Cannot decode');
  expect(await next).toBe('next song');
});

it('pipelines a deeper check beside previews without starving either lane', async () => {
  const queue = new MusicTaskQueue(2, () => true);
  const first = deferred(), second = deferred(), third = deferred(), deep = deferred();
  const started: string[] = [];
  const schedule = (priority: 'preview' | 'analysis', name: string, task: ReturnType<typeof deferred>) =>
    queue.schedule(priority, async () => { started.push(name); await task.promise; });
  const a = schedule('preview', 'preview A', first);
  const b = schedule('preview', 'preview B', second);
  const c = schedule('preview', 'preview C', third);
  const x = schedule('analysis', 'deep A', deep);
  const y = schedule('analysis', 'deep B', deep);
  first.resolve();
  await a;
  await vi.waitFor(() => expect(started).toEqual(['preview A', 'preview B', 'deep A']));
  second.resolve();
  await b;
  await vi.waitFor(() => expect(started).toEqual(['preview A', 'preview B', 'deep A', 'preview C']));
  third.resolve();
  await c;
  // When previews are exhausted, both slots can finish analysis.
  await vi.waitFor(() => expect(started.at(-1)).toBe('deep B'));
  deep.resolve();
  await Promise.all([x, y]);
});

it('cancels queued pipelined analysis and releases its slot after a failure', async () => {
  const queue = new MusicTaskQueue(2, () => true);
  const preview = deferred(), deep = deferred();
  const a = queue.schedule('preview', () => preview.promise);
  const b = queue.schedule('analysis', async () => { await deep.promise; throw Error('Model failed'); });
  const failure = expect(b).rejects.toThrow('Model failed');
  const controller = new AbortController();
  const cancelled = queue.schedule('analysis', async () => { throw Error('Must not start'); }, controller.signal);
  const rejection = expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
  const next = queue.schedule('analysis', async () => 'next song');
  controller.abort();
  await rejection;
  deep.resolve();
  await failure;
  expect(await next).toBe('next song');
  preview.resolve();
  await a;
});

it('keeps a single-slot queue serialized even when pipelining is requested', async () => {
  const queue = new MusicTaskQueue(1, () => true);
  const first = deferred();
  const started: string[] = [];
  const a = queue.schedule('preview', async () => { started.push('preview A'); await first.promise; });
  const b = queue.schedule('analysis', async () => { started.push('deep A'); });
  const c = queue.schedule('preview', async () => { started.push('preview B'); });
  first.resolve();
  await Promise.all([a, b, c]);
  expect(started).toEqual(['preview A', 'preview B', 'deep A']);
});

it('overlaps only one prepared clip with the two decoder slots and releases it on failure', async () => {
  const queue = new MusicTaskQueue(2, () => true);
  const busy = deferred(), prepared = deferred(), next = deferred();
  const preview = queue.schedule('preview', () => busy.promise);
  const analyzing = queue.schedule('analysis', () => busy.promise);
  const needsDecoder = vi.fn(async () => 'uncached');
  const waiting = queue.schedule('analysis', needsDecoder, undefined, () => false);
  const fromMemory = vi.fn(async () => { await prepared.promise; throw Error('bad clip'); });
  const failed = expect(queue.schedule('analysis', fromMemory, undefined, () => true)).rejects.toThrow('bad clip');
  const reserve = vi.fn(() => true);
  const later = queue.schedule('analysis', () => next.promise, undefined, reserve);
  await Promise.resolve();
  expect(fromMemory).toHaveBeenCalledOnce();
  expect(reserve).not.toHaveBeenCalled();
  expect(needsDecoder).not.toHaveBeenCalled();
  prepared.resolve();
  await failed;
  await vi.waitFor(() => expect(reserve).toHaveBeenCalledOnce());
  expect(needsDecoder).not.toHaveBeenCalled();
  next.resolve();
  busy.resolve();
  await Promise.all([preview, analyzing, later]);
  expect(await waiting).toBe('uncached');
});

it('uses a prepared clip in the regular analysis slot before more previews can evict it', async () => {
  const queue = new MusicTaskQueue(2, () => true);
  const a = deferred(), b = deferred(), cached = deferred();
  const first = queue.schedule('preview', () => a.promise);
  const second = queue.schedule('preview', () => b.promise);
  const reopen = vi.fn(async () => 'reopened');
  const miss = queue.schedule('analysis', reopen, undefined, () => false);
  const reserve = vi.fn(() => true);
  const hit = queue.schedule('analysis', () => cached.promise, undefined, reserve);
  expect(reserve).not.toHaveBeenCalled();
  a.resolve();
  await first;
  await vi.waitFor(() => expect(reserve).toHaveBeenCalledOnce());
  expect(reopen).not.toHaveBeenCalled();
  b.resolve();
  await second;
  expect(await miss).toBe('reopened');
  cached.resolve();
  await hit;
});
