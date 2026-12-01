import { describe, expect, it, vi } from 'vitest';
import { disposeModel } from './disposeModel';

describe('disposeModel', () => {
  it('invokes and awaits dispose() on callable Transformers.js models', async () => {
    let settled = false;
    const dispose = vi.fn(async () => {
      await Promise.resolve();
      settled = true;
    });
    const callableModel = Object.assign(() => ({}), { dispose });

    await disposeModel(callableModel);

    expect(dispose).toHaveBeenCalledTimes(1);
    expect(settled).toBe(true);
  });

  it('invokes dispose() on plain object models', async () => {
    const dispose = vi.fn();
    await disposeModel({ dispose });
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it('swallows synchronous throws and rejected promises from dispose()', async () => {
    await expect(disposeModel({ dispose: () => { throw new Error('sync boom'); } })).resolves.toBeUndefined();
    await expect(
      disposeModel(Object.assign(() => {}, { dispose: async () => { throw new Error('async boom'); } })),
    ).resolves.toBeUndefined();
  });

  it('treats null, undefined, primitives, and objects/functions without dispose as no-ops', async () => {
    await expect(disposeModel(null)).resolves.toBeUndefined();
    await expect(disposeModel(undefined)).resolves.toBeUndefined();
    await expect(disposeModel('model')).resolves.toBeUndefined();
    await expect(disposeModel(42)).resolves.toBeUndefined();
    await expect(disposeModel(() => {})).resolves.toBeUndefined();
    await expect(disposeModel({ dispose: 'not-a-function' })).resolves.toBeUndefined();
  });
});
