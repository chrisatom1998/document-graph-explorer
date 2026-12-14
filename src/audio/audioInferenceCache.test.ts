import { beforeEach, afterEach, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({ values: new Map<string, unknown>(), unavailable: false, readDone: Promise.resolve() }));
vi.mock('../persistence/db', () => ({ getDb: async () => {
  if (state.unavailable) throw new Error('Storage unavailable');
  const store = {
    get: async (key: string) => state.values.get(key),
    put: async (value: unknown, key: string) => { state.values.set(key, value); },
    delete: async (key: string) => { state.values.delete(key); },
    getAllKeys: async () => [...state.values.keys()],
  };
  return { get: async (_store: string, key: string) => store.get(key), transaction: (_name: string, mode: string) =>
    ({ store, done: mode === 'readonly' ? state.readDone : Promise.resolve() }) };
} }));
let encoder: string; let review: string;
beforeEach(() => {
  vi.resetModules(); state.values.clear(); state.unavailable = false; state.readDone = Promise.resolve();
  encoder = 'a'.repeat(64); review = 'b'.repeat(64);
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ sha256: { 'model.onnx': encoder, 'config.json': 'c'.repeat(64), 'learned.json': review, 'prompts.json': review } })));
});
afterEach(() => vi.unstubAllGlobals());
const samples = () => new Float32Array([.1, .2, .3]);

it('finishes the read transaction before synchronous inference can hold up other workers', async () => {
  const { cachedAudioInference, isScoreMap } = await import('./audioInferenceCache');
  let release!: () => void;
  state.readDone = new Promise<void>(resolve => { release = resolve; });
  const lookup = vi.spyOn(state.values, 'get');
  const compute = vi.fn(async () => ({ piano: .7 }));
  const pending = cachedAudioInference('music-model', 'ast', samples(), isScoreMap, compute);
  try {
    await vi.waitFor(() => expect(lookup).toHaveBeenCalled());
    expect(compute).not.toHaveBeenCalled();
  } finally { lookup.mockRestore(); release(); }
  await expect(pending).resolves.toEqual({ piano: .7 });
});

it('persists raw features across workers and applies new reviews without recomputing the encoder', async () => {
  const compute = vi.fn(async () => Array.from({ length: 512 }, (_, i) => i === 0 ? 1 : 0));
  let cache = await import('./audioInferenceCache');
  const first = await cache.cachedAudioInference('sound-model', 'clap', samples(), cache.isAudioEmbedding, compute);
  review = 'd'.repeat(64); vi.resetModules(); // A model update restarts the worker.
  cache = await import('./audioInferenceCache');
  const hit = vi.fn();
  expect(await cache.cachedAudioInference('sound-model', 'clap', samples(), cache.isAudioEmbedding, compute, hit)).toEqual(first);
  expect(compute).toHaveBeenCalledTimes(1); expect(hit).toHaveBeenCalledTimes(1);
  encoder = 'e'.repeat(64); vi.resetModules(); cache = await import('./audioInferenceCache');
  await cache.cachedAudioInference('sound-model', 'clap', samples(), cache.isAudioEmbedding, compute);
  expect(compute).toHaveBeenCalledTimes(2);
});

it('reads existing features for all four models without refetching the worker’s pinned manifests', async () => {
  const directories = ['music-model', 'jamendo-model', 'tagger-model', 'sound-model'];
  const compute = vi.fn(async () => ({ piano: .8 }));
  const first = await import('./audioInferenceCache');
  for (const dir of directories) await first.cachedAudioInference(dir, dir, samples(), first.isScoreMap, compute);
  vi.resetModules();
  review = 'd'.repeat(64);
  const { musicCacheKey, musicWorkerFingerprint } = await import('./musicAnalysisCache');
  const key = await musicCacheKey(new Blob(['sample']), 'full');
  expect(key).toBeDefined();
  const worker = await import('./audioInferenceCache');
  const blockedFetch = vi.fn(async () => { throw new Error('Manifest timed out'); });
  vi.stubGlobal('fetch', blockedFetch);
  worker.pinInferenceManifests(musicWorkerFingerprint(key!));
  const hit = vi.fn();
  for (const dir of directories) await worker.cachedAudioInference(dir, dir, samples(), worker.isScoreMap, compute, hit);
  expect(blockedFetch).not.toHaveBeenCalled();
  expect(hit).toHaveBeenCalledTimes(directories.length);
  expect(compute).toHaveBeenCalledTimes(directories.length);
});

it('falls back to a fresh lookup for unrecognized or invalid worker manifests', async () => {
  const worker = await import('./audioInferenceCache');
  worker.pinInferenceManifests('unknown');
  worker.pinInferenceManifests(JSON.stringify({ manifests: [['music-model', 'v1', [['model.onnx', 'invalid']]]] }));
  await worker.cachedAudioInference('music-model', 'ast', samples(), worker.isScoreMap, async () => ({ piano: .7 }));
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(state.values.size).toBe(1);
});

it('keys exact PCM slices and keeps different model tasks separate', async () => {
  const { cachedAudioInference, isScoreMap } = await import('./audioInferenceCache');
  const compute = vi.fn(async () => ({ piano: .7 }));
  const bytes = new Float32Array([9, .1, .2, .3, 8]);
  await cachedAudioInference('music-model', 'ast', bytes.subarray(1, 4), isScoreMap, compute);
  await cachedAudioInference('music-model', 'ast', samples(), isScoreMap, compute);
  expect(compute).toHaveBeenCalledTimes(1);
  await cachedAudioInference('music-model', 'ast', new Float32Array([.1, .2, .31]), isScoreMap, compute);
  await cachedAudioInference('music-model', 'other', samples(), isScoreMap, compute);
  expect(compute).toHaveBeenCalledTimes(3);
});

it('recomputes corrupt entries and works when storage is unavailable', async () => {
  const { cachedAudioInference, isScoreMap } = await import('./audioInferenceCache');
  const compute = vi.fn(async () => ({ piano: .7 }));
  await cachedAudioInference('music-model', 'ast', samples(), isScoreMap, compute);
  const key = [...state.values.keys()][0]; state.values.set(key, { value: { piano: NaN } });
  expect(await cachedAudioInference('music-model', 'ast', samples(), isScoreMap, compute)).toEqual({ piano: .7 });
  state.unavailable = true;
  expect(await cachedAudioInference('music-model', 'ast', samples(), isScoreMap, compute)).toEqual({ piano: .7 });
  expect(compute).toHaveBeenCalledTimes(3);
});

it('does not store failed computations and bounds features without deleting user data', async () => {
  const { cachedAudioInference, isScoreMap } = await import('./audioInferenceCache');
  await expect(cachedAudioInference('music-model', 'ast', samples(), isScoreMap, async () => { throw new Error('Inference failed'); })).rejects.toThrow('Inference failed');
  expect(state.values.size).toBe(0);
  for (let i = 0; i < 4100; i++) state.values.set(`audio-inference:v2:decoder-mono-v1:old-${i}`, { savedAt: i, value: { piano: .2 } });
  state.values.set('user-settings', { preserve: true });
  await cachedAudioInference('music-model', 'ast', samples(), isScoreMap, async () => ({ piano: .7 }));
  const remaining = [...state.values.keys()].filter(k => k.startsWith('audio-inference:'));
  expect(remaining).toHaveLength(Math.floor(4096 * 0.9));
  expect(state.values.has('audio-inference:v2:decoder-mono-v1:old-0')).toBe(false);
  expect(state.values.has('audio-inference:v2:decoder-mono-v1:old-4099')).toBe(true);
  expect(state.values.get('user-settings')).toEqual({ preserve: true });
});

it('bypasses the cache when model fingerprints cannot be verified', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 503 })));
  const { cachedAudioInference, isScoreMap } = await import('./audioInferenceCache');
  const compute = vi.fn(async () => ({ piano: .7 }));
  await cachedAudioInference('music-model', 'ast', samples(), isScoreMap, compute);
  await cachedAudioInference('music-model', 'ast', samples(), isScoreMap, compute);
  expect(compute).toHaveBeenCalledTimes(2); expect(state.values.size).toBe(0);
});
