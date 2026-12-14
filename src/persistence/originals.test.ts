import { beforeEach, expect, it, vi } from 'vitest';
import { deleteOriginals, getOriginal, holdOriginalForPlayback, onOriginalAdded, putOriginalIfMissing } from './originals';

const db = vi.hoisted(() => ({
  getKey: vi.fn(), get: vi.fn(), put: vi.fn(),
  transaction: () => ({ store: { delete: vi.fn() }, done: Promise.resolve() }),
}));
vi.mock('./db', () => ({ getDb: async () => db }));
beforeEach(() => vi.clearAllMocks());

it('notifies only mounted listeners for the re-added content before storage finishes', async () => {
  const mounted = vi.fn(), removed = vi.fn();
  const stop = onOriginalAdded('hit', mounted);
  const unmount = onOriginalAdded('hit', removed);
  unmount();
  const blob = new Blob(['audio']);
  await putOriginalIfMissing('other', 'other.wav', blob);
  expect(mounted).not.toHaveBeenCalled();
  const saving = putOriginalIfMissing('hit', 'hit.wav', blob);
  expect(mounted).toHaveBeenCalledWith(blob);
  expect(removed).not.toHaveBeenCalled();
  stop();
  await saving;
  await putOriginalIfMissing('hit', 'hit.wav', blob);
  expect(mounted).toHaveBeenCalledOnce();
});

it('plays a new clip immediately while its original is still being saved', async () => {
  let complete!: () => void;
  db.put.mockImplementationOnce(() => new Promise<void>(resolve => { complete = resolve; }));
  const blob = new Blob(['audio'], { type: 'audio/wav' });
  const writing = putOriginalIfMissing('pending', 'drum.wav', blob);
  expect((await getOriginal('pending'))?.blob).toBe(blob);
  await vi.waitFor(() => expect(db.put).toHaveBeenCalledOnce());
  expect((await getOriginal('pending'))?.blob).toBe(blob);
  expect(db.get).not.toHaveBeenCalled();
  complete();
  await writing;
  await getOriginal('pending');
  expect(db.get).toHaveBeenCalledWith('originals', 'pending');
});

it('plays through storage failure until both the import and the continuing scan finish', async () => {
  const original = { name: 'kick.wav', blob: new Blob(['kick']) };
  const releaseImport = holdOriginalForPlayback('kick', original);
  db.put.mockRejectedValueOnce(new Error('Quota exceeded'));
  await putOriginalIfMissing('kick', original.name, original.blob);
  expect((await getOriginal('kick'))?.blob).toBe(original.blob);
  const releaseScan = holdOriginalForPlayback('kick', original);
  releaseImport();
  expect((await getOriginal('kick'))?.blob).toBe(original.blob);
  releaseScan();
  expect(await getOriginal('kick')).toBeUndefined();
});

it('drops temporary playback on removal and keeps a replacement safe from late cleanup', async () => {
  const old = holdOriginalForPlayback('again', { name: 'old', blob: new Blob(['old']) });
  await deleteOriginals(['again']);
  expect(await getOriginal('again')).toBeUndefined();
  const next = holdOriginalForPlayback('again', { name: 'new', blob: new Blob(['new']) });
  old();
  expect((await getOriginal('again'))?.name).toBe('new');
  next();
  expect(await getOriginal('again')).toBeUndefined();
});

it('drops an incoming reference on write failure or removal without a late write', async () => {
  db.put.mockRejectedValueOnce(new Error('Quota exceeded'));
  await putOriginalIfMissing('failed', 'hit.wav', new Blob(['sample']));
  expect(await getOriginal('failed')).toBeUndefined();
  let finishLookup!: () => void;
  db.getKey.mockImplementationOnce(() => new Promise<void>(resolve => { finishLookup = resolve; }));
  const writing = putOriginalIfMissing('removed', 'hit.wav', new Blob(['sample']));
  await vi.waitFor(() => expect(finishLookup).toBeDefined());
  await deleteOriginals(['removed']);
  finishLookup();
  await writing;
  expect(db.put).toHaveBeenCalledOnce();
  expect(await getOriginal('removed')).toBeUndefined();
});
