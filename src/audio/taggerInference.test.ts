import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TAGGER_POLICY } from './tagger';

const runtime = vi.hoisted(() => ({ create: vi.fn(), run: vi.fn(), disposeInput: vi.fn(), disposeOutput: vi.fn() }));
vi.mock('onnxruntime-web/webgpu', () => ({
  env: { wasm: {} },
  InferenceSession: { create: runtime.create },
  Tensor: class { dispose = runtime.disposeInput; },
}));

const classes = TAGGER_POLICY.tags.map(tag => tag.output);

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  runtime.create.mockResolvedValue({ run: runtime.run });
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({
    classes, sha256: { 'model.onnx': TAGGER_POLICY.modelSha256 },
  }) })));
});
afterEach(() => vi.unstubAllGlobals());

async function classify(scores: number[]) {
  runtime.run.mockResolvedValue({ [TAGGER_POLICY.input.output]: {
    data: Float32Array.from(scores), dispose: runtime.disposeOutput,
  } });
  const { classifyTagger } = await import('./taggerInference');
  return classifyTagger(new Float32Array(320000));
}

describe('tagger inference output validation', () => {
  it('shares the warm four-thread session with the first real inference', async () => {
    const { preloadTagger, classifyTagger } = await import('./taggerInference');
    const ort = await import('onnxruntime-web/webgpu');
    runtime.run.mockResolvedValue({ [TAGGER_POLICY.input.output]: {
      data: new Float32Array(classes.length), dispose: runtime.disposeOutput,
    } });
    await Promise.all([preloadTagger(4), classifyTagger(new Float32Array(320000), 4)]);
    expect(ort.env.wasm.numThreads).toBe(4);
    expect(ort.InferenceSession.create).toHaveBeenCalledOnce();
  });

  it.each([false, true])('rejects a silently downgraded session before scoring (release fails: %s)', async releaseFails => {
    const { preloadTagger, classifyTagger } = await import('./taggerInference');
    const { THREADED_RUNTIME_STALLED } = await import('./musicRuntime');
    const ort = await import('onnxruntime-web/webgpu');
    const release = vi.fn(async () => { if (releaseFails) throw new Error('Release failed'); });
    runtime.create.mockImplementationOnce(async () => {
      ort.env.wasm.numThreads = 1;
      return { run: runtime.run, release };
    });
    await expect(classifyTagger(new Float32Array(320000), 4)).rejects.toThrow(THREADED_RUNTIME_STALLED);
    expect(release).toHaveBeenCalledOnce();
    expect(runtime.run).not.toHaveBeenCalled();
    await preloadTagger(1);
    expect(runtime.create).toHaveBeenCalledTimes(2);
  });

  it('reports a stalled thread pool for a single-thread retry, preserving normal errors', async () => {
    const { preloadTagger } = await import('./taggerInference');
    const { THREADED_RUNTIME_STALLED } = await import('./musicRuntime');
    const ort = await import('onnxruntime-web/webgpu');
    const timeout = new Error('WebAssembly backend initializing failed due to timeout: 20000ms');
    runtime.create.mockRejectedValueOnce(timeout);
    await expect(preloadTagger(4)).rejects.toThrow(THREADED_RUNTIME_STALLED);
    runtime.create.mockRejectedValueOnce(new Error('Unavailable weights'));
    await expect(preloadTagger(4)).rejects.toThrow('Unavailable weights');
    runtime.create.mockRejectedValueOnce(timeout);
    await expect(preloadTagger()).rejects.toBe(timeout);
    expect(ort.env.wasm.numThreads).toBe(1);
  });

  it('preserves valid model probabilities without rounding', async () => {
    const values = classes.map((_, i) => i / classes.length);
    const result = await classify(values);
    expect(result).toEqual(Object.fromEntries(classes.map((label, i) => [label, Math.fround(values[i])])));
    expect(runtime.disposeInput).toHaveBeenCalledOnce();
    expect(runtime.disposeOutput).toHaveBeenCalledOnce();
  });

  it.each([NaN, Infinity, -Infinity, -.01, 1.01])('rejects invalid probability %s and releases tensors', async invalid => {
    const values = classes.map(() => .5);
    values[0] = invalid;
    await expect(classify(values)).rejects.toThrow('invalid probability');
    expect(runtime.disposeInput).toHaveBeenCalledOnce();
    expect(runtime.disposeOutput).toHaveBeenCalledOnce();
  });

  it('rejects incomplete model output and releases tensors', async () => {
    await expect(classify([.5])).rejects.toThrow('unexpected number');
    expect(runtime.disposeInput).toHaveBeenCalledOnce();
    expect(runtime.disposeOutput).toHaveBeenCalledOnce();
  });
});
