import { describe, expect, it, vi } from 'vitest';

describe('useAstraTags storage', () => {
  it('still saves a removed OpenAI key when the results cache no longer fits', async () => {
    const store = new Map<string, string>();
    const LIMIT = 2000;
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { if (v.length > LIMIT) throw new Error('QuotaExceededError'); store.set(k, v); },
      removeItem: (k: string) => store.delete(k),
    });
    vi.resetModules();
    const { useAstraTags } = await import('./astraTags');
    useAstraTags.getState().setOpenaiKey('sk-test');
    expect(JSON.parse(store.get('dge:astra-tags:v1')!).openaiKey).toBe('sk-test');
    // Grow the cache past what storage can hold.
    for (let i = 0; i < 40; i++) useAstraTags.getState().saveResult(`id${i}`, { at: i, model: 'm', checked: { flute: 0.9 }, extras: {} });
    useAstraTags.getState().setOpenaiKey('');
    expect(JSON.parse(store.get('dge:astra-tags:v1')!).openaiKey).toBe('');
    vi.unstubAllGlobals();
  });
});
