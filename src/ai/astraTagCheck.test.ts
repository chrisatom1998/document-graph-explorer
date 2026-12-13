import { afterEach, describe, expect, it, vi } from 'vitest';
import { ASTRA_MODEL, astraClip, astraRequestBody, checkTagsWithAstra, estimateAstraCost, formatCost, OPENROUTER_RESPONSES_ENDPOINT, parseAstraVerdict, responseText } from './astraTagCheck';

afterEach(() => vi.unstubAllGlobals());
const completed = { status: 'completed', model: ASTRA_MODEL };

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
    expect(body.store).toBe(false);
    const parts = body.input[0].content;
    expect(parts[1]).toEqual({ type: 'input_audio', input_audio: { data: 'QUJD', format: 'wav' } });
    expect(parts[0].type).toBe('input_text');
    expect(parts[0].type === 'input_text' && parts[0].text).toContain('"kick"');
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
    const text = body.input[0].content[0].type === 'input_text' ? body.input[0].content[0].text : '';
    expect(text).toContain('"one shot"');
    expect(text).toContain('"brass"');
    expect(text).not.toContain('"plucked"');
    expect(parseAstraVerdict('{"checked":{"one shot":0.7,"plucked":0.9},"extras":["brass","horn"]}', ['plucked'], ['horn']))
      .toEqual({ checked: { plucked: 0.7 }, extras: { horn: 0.5 } });
  });

  it('reads completed Astra text or message content and allows an explicitly empty review', () => {
    expect(responseText({ ...completed, output_text: 'a' })).toBe('a');
    expect(responseText({ ...completed, model: 'gpt-6.3-astra-2026-12-13', output: [{ type: 'message',
      content: [{ type: 'output_text', text: 'b' }, { type: 'output_text', text: 'c' }] }] })).toBe('bc');
    expect(responseText(null)).toBe('');
    expect(parseAstraVerdict('{"checked":{},"extras":{}}', [], [])).toEqual({ checked: {}, extras: {} });
  });

  it.each([
    { output: {} }, { output: [null] }, { output: [{ type: 'message', content: {} }] },
    { output_text: '{}' }, { output_text: '{"checked":[],"extras":{}}' }, { output_text: '{"checked":{},"extras":null}' },
    ...[{ status: 'incomplete' }, { status: null }, { model: 'other' }, { error: {} }, { incomplete_details: {} }]
      .map(fields => ({ ...fields, output_text: '{"checked":{},"extras":{}}' })),
  ])('a malformed review response stops paid processing (%j)', async fields => {
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ ...completed, ...fields })));
    vi.stubGlobal('fetch', fetchMock);
    await expect(checkTagsWithAstra({ apiKey: 'k', wavBase64: 'QQ==', tags: [], candidates: [] }))
      .rejects.toThrow('Astra did not return an answer');
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('calls OpenRouter responses with the user key and explains a bad key', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ ...completed, output_text: '{"checked":{"kick":0.8},"extras":{}}' }), { status: 200 }))
      .mockResolvedValueOnce(new Response('{}', { status: 401 }));
    vi.stubGlobal('fetch', fetchMock);
    const v = await checkTagsWithAstra({ apiKey: ' sk-or-x \n', wavBase64: 'QQ==', tags: ['kick'], candidates: [] });
    expect(v.checked.kick).toBe(0.8);
    expect(fetchMock.mock.calls[0][0]).toBe(OPENROUTER_RESPONSES_ENDPOINT);
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer sk-or-x');
    await expect(checkTagsWithAstra({ apiKey: 'k', wavBase64: 'QQ==', tags: ['kick'], candidates: [] })).rejects.toThrow(/rejected the API key/);
  });
});
