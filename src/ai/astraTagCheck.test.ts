import { afterEach, describe, expect, it, vi } from 'vitest';
import { ASTRA_MODEL, astraClip, astraCredential, astraRequestBody, checkTagsWithAstra, estimateAstraCost, formatCost, OPENROUTER_RESPONSES_ENDPOINT, parseAstraVerdict, responseText } from './astraTagCheck';

afterEach(() => vi.unstubAllGlobals());

describe('astraTagCheck', () => {
  it('prices only the first 30 seconds', () => {
    expect(estimateAstraCost(600)).toBeCloseTo(estimateAstraCost(30));
    expect(estimateAstraCost(30)).toBeLessThan(0.03);
    expect(estimateAstraCost(2)).toBeLessThan(estimateAstraCost(30));
    expect(formatCost(0.004)).toBe('under 1¢');
    expect(formatCost(0.021)).toBe('about 2¢');
  });

  it('sends one wav audio part and the tags, never a file name', () => {
    const body = astraRequestBody('QUJD', ['kick'], ['snare']);
    expect(body.model).toBe(ASTRA_MODEL);
    const parts = body.input[0].content;
    expect(parts[1]).toEqual({ type: 'input_audio', input_audio: { data: 'QUJD', format: 'wav' } });
    expect(parts[0].type).toBe('input_text');
    expect((parts[0] as { text: string }).text).toContain('"kick"');
  });

  it('talks to OpenAI directly with an OpenAI key (data-URL audio, bare model id)', () => {
    const body = astraRequestBody('QUJD', ['kick'], [], 'openai');
    expect(body.model).toBe('gpt-6.3-astra');
    expect(body.input[0].content[1]).toEqual({ type: 'input_audio', audio_url: 'data:audio/wav;base64,QUJD' });
    expect(astraCredential(' sk-o ', 'sk-or')).toEqual({ provider: 'openai', apiKey: 'sk-o' });
    expect(astraCredential('', 'sk-or')).toEqual({ provider: 'openrouter', apiKey: 'sk-or' });
    expect(astraCredential(' ', '')).toBeNull();
  });

  it('caps the clip at 30 seconds of 16 kHz audio', () => {
    const wav = atob(astraClip(new Float32Array(16000 * 60)));
    expect(wav.length).toBe(44 + 16000 * 30 * 2);
    expect(wav.slice(0, 4)).toBe('RIFF');
  });

  it('keeps only asked tags and catalog extras, clamped', () => {
    const v = parseAstraVerdict('Sure: {"checked":{"kick":0.93,"snare":"1.4","made up":0.9,"hat":"x"},"extras":["clap","dragon","kick","clap"]}',
      ['kick', 'snare', 'hat'], ['clap', 'kick']);
    expect(v).toEqual({ checked: { kick: 0.93, snare: 1 }, extras: { clap: 0.5 } });
    expect(parseAstraVerdict('{"checked":{},"extras":{"clap":0.8,"dragon":0.9,"kick":0.9}}', ['kick'], ['clap', 'kick']).extras).toEqual({ clap: 0.8 });
    expect(() => parseAstraVerdict('no json', ['kick'], [])).toThrow(/expected format/);
  });

  it('asks with shown names and maps answers back to stored ids', () => {
    const body = astraRequestBody('QQ==', ['plucked'], ['horn']);
    const text = (body.input[0].content[0] as { text: string }).text;
    expect(text).toContain('"one shot"');
    expect(text).toContain('"brass"');
    expect(text).not.toContain('"plucked"');
    expect(parseAstraVerdict('{"checked":{"one shot":0.7,"plucked":0.9},"extras":["brass","horn"]}', ['plucked'], ['horn']))
      .toEqual({ checked: { plucked: 0.7 }, extras: { horn: 0.5 } });
  });

  it('reads output_text or output content', () => {
    expect(responseText({ output_text: 'a' })).toBe('a');
    expect(responseText({ output: [{ content: [{ text: 'b' }, { text: 'c' }] }] })).toBe('bc');
    expect(responseText(null)).toBe('');
  });

  it('calls OpenRouter responses with the user key and explains a bad key', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ output_text: '{"checked":{"kick":0.8},"extras":{}}' }), { status: 200 }))
      .mockResolvedValueOnce(new Response('{}', { status: 401 }));
    vi.stubGlobal('fetch', fetchMock);
    const v = await checkTagsWithAstra({ apiKey: ' sk-or-x \n', wavBase64: 'QQ==', tags: ['kick'], candidates: [] });
    expect(v.checked.kick).toBe(0.8);
    expect(fetchMock.mock.calls[0][0]).toBe(OPENROUTER_RESPONSES_ENDPOINT);
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer sk-or-x');
    await expect(checkTagsWithAstra({ apiKey: 'k', wavBase64: 'QQ==', tags: ['kick'], candidates: [] })).rejects.toThrow(/rejected the API key/);
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: 'insufficient_quota', message: 'x' } }), { status: 429 }));
    await expect(checkTagsWithAstra({ apiKey: 'k', provider: 'openai', wavBase64: 'QQ==', tags: ['kick'], candidates: [] })).rejects.toThrow(/OpenAI says the account is out of credit/);
    expect(fetchMock.mock.calls[2][0]).toBe('https://api.openai.com/v1/responses');
    expect(fetchMock.mock.calls[2][1].headers['X-OpenRouter-Title']).toBeUndefined();
  });
});
