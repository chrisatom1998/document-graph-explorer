import { afterEach, describe, expect, it, vi } from 'vitest';
import { ASTRA_API, AstraSignedOutError, NO_ASTRA, astraClip, astraSession, astraSignIn, astraSignOut, checkTagsWithAstra, readAstraVerdict } from './astraTagCheck';

afterEach(() => vi.unstubAllGlobals());
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });

describe('astraTagCheck', () => {
  it('caps the clip at 30 seconds of 16 kHz audio', () => {
    const wav = atob(astraClip(new Float32Array(16000 * 60)));
    expect(wav.length).toBe(44 + 16000 * 30 * 2);
    expect(wav.slice(0, 4)).toBe('RIFF');
  });

  it('keeps only asked tags and catalog extras, clamped, mapped back to stored ids', () => {
    expect(readAstraVerdict({ checked: { kick: 0.93, snare: 1.4, 'made up': 0.9, hat: 'x' }, extras: { clap: 0.8, dragon: 0.9, kick: 0.9 } }, ['kick', 'snare', 'hat'], ['clap', 'kick']))
      .toEqual({ checked: { kick: 0.93, snare: 1 }, extras: { clap: 0.8 } });
    expect(readAstraVerdict({ checked: { 'one shot': 0.7, plucked: 0.9 }, extras: { brass: 0.6, horn: 0.9 } }, ['plucked'], ['horn']))
      .toEqual({ checked: { plucked: 0.7 }, extras: { horn: 0.6 } });
    expect(() => readAstraVerdict(null, ['kick'], [])).toThrow(/expected format/);
  });

  it('asks this site\'s own server with shown names, the audio, and no key or file name', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(json({ checked: { 'one shot': 0.8 }, extras: { brass: 0.7 }, model: 'gpt-6.3-astra', remaining: 199, limit: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const v = await checkTagsWithAstra({ wavBase64: 'QQ==', tags: ['plucked'], candidates: ['horn', 'plucked'] });
    expect(v).toEqual({ checked: { plucked: 0.8 }, extras: { horn: 0.7 }, model: 'gpt-6.3-astra', remaining: 199, limit: 200 });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(ASTRA_API);
    expect(url.startsWith('/')).toBe(true);
    expect(init.credentials).toBe('same-origin');
    expect(JSON.stringify(init.headers)).not.toMatch(/authorization|bearer/i);
    expect(JSON.parse(init.body as string)).toEqual({ action: 'tag', audio: 'QQ==', tags: ['one shot'], candidates: ['brass'] });
  });

  it('passes on the server\'s plain error and flags a lost sign-in', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(json({ error: "Astra's daily limit of 200 files is used up. It resets at midnight UTC." }, 429))
      .mockResolvedValueOnce(json({ error: 'Sign in to use Astra.' }, 401))
      .mockRejectedValueOnce(new TypeError('failed')));
    const ask = () => checkTagsWithAstra({ wavBase64: 'QQ==', tags: ['kick'], candidates: [] });
    await expect(ask()).rejects.toThrow(/daily limit/);
    await expect(ask()).rejects.toBeInstanceOf(AstraSignedOutError);
    await expect(ask()).rejects.toThrow(/Network error/);
  });

  it('treats a missing server, a web page answer or a network failure as "no Astra here"', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response('<!doctype html><html></html>', { status: 200, headers: { 'Content-Type': 'text/html' } }))
      .mockResolvedValueOnce(new Response('Not found', { status: 404 }))
      .mockRejectedValueOnce(new TypeError('offline'))
      .mockResolvedValueOnce(json({ available: false }))
      .mockResolvedValueOnce(json({ available: true, signedIn: true, limit: 200, remaining: 12.9 })));
    expect(await astraSession()).toEqual(NO_ASTRA);
    expect(await astraSession()).toEqual(NO_ASTRA);
    expect(await astraSession()).toEqual(NO_ASTRA);
    expect(await astraSession()).toEqual(NO_ASTRA);
    expect(await astraSession()).toEqual({ available: true, signedIn: true, limit: 200, remaining: 12 });
  });

  it('signs in by sending the key once to this site\'s server and explains a rejected key', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ available: true, signedIn: true, limit: 200, remaining: 200 }))
      .mockResolvedValueOnce(json({ error: 'OpenAI rejected that API key. Check it and try again.' }, 401));
    vi.stubGlobal('fetch', fetchMock);
    expect(await astraSignIn('  sk-proj-abcdefghijklmnopqrstuvwxyz  ')).toMatchObject({ signedIn: true, remaining: 200 });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(ASTRA_API);
    expect(JSON.parse(init.body as string)).toEqual({ action: 'signin', key: 'sk-proj-abcdefghijklmnopqrstuvwxyz' });
    await expect(astraSignIn('sk-nope')).rejects.toThrow(/rejected that API key/);
  });

  it('says so when sign-out did not reach the server', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(json({ available: true, signedIn: false })).mockResolvedValueOnce(json({ error: 'x' }, 500)).mockRejectedValueOnce(new TypeError('offline')));
    expect(await astraSignOut()).toBe(true);
    expect(await astraSignOut()).toBe(false);
    expect(await astraSignOut()).toBe(false);
  });

  it('sends one tag request at a time so the server\'s day count cannot lose a file', async () => {
    const order: string[] = [];
    let release: (() => void) | undefined;
    const fetchMock = vi.fn()
      .mockImplementationOnce(() => { order.push('first starts'); return new Promise<Response>(resolve => { release = () => { order.push('first answers'); resolve(json({ checked: {}, extras: {}, model: 'gpt-6.3-astra' })); }; }); })
      .mockImplementationOnce(() => { order.push('second starts'); return Promise.resolve(json({ checked: {}, extras: {}, model: 'gpt-6.3-astra' })); });
    vi.stubGlobal('fetch', fetchMock);
    const ask = () => checkTagsWithAstra({ wavBase64: 'QQ==', tags: ['kick'], candidates: [] });
    const both = Promise.all([ask(), ask()]);
    await vi.waitFor(() => expect(release).toBeDefined());
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(order).toEqual(['first starts']);
    release!();
    await both;
    expect(order).toEqual(['first starts', 'first answers', 'second starts']);
  });

  it('holds a sign-in or sign-out until the tag request in flight has answered, so its cookie cannot undo them', async () => {
    for (const change of [() => astraSignIn('sk-proj-abcdefghijklmnopqrstuvwxyz'), () => astraSignOut()]) {
      const order: string[] = [];
      let release: (() => void) | undefined;
      const fetchMock = vi.fn()
        .mockImplementationOnce(() => { order.push('tag starts'); return new Promise<Response>(resolve => { release = () => { order.push('tag answers'); resolve(json({ checked: {}, extras: {}, model: 'gpt-6.3-astra' })); }; }); })
        .mockImplementationOnce(() => { order.push('change starts'); return Promise.resolve(json({ available: true, signedIn: true })); });
      vi.stubGlobal('fetch', fetchMock);
      const tag = checkTagsWithAstra({ wavBase64: 'QQ==', tags: ['kick'], candidates: [] });
      await vi.waitFor(() => expect(release).toBeDefined());
      const changed = change();
      await new Promise(resolve => setTimeout(resolve, 20));
      expect(order).toEqual(['tag starts']);
      release!();
      await Promise.all([tag, changed]);
      expect(order).toEqual(['tag starts', 'tag answers', 'change starts']);
    }
  });
});
