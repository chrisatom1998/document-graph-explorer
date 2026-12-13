import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { ASTRA_CATALOG_LABELS, ASTRA_CATALOG_PROMPT } from './astraCatalog';
import { afterEach, expect, it, vi } from 'vitest';
import { monoPcmWave, validateCopilotWave } from '../audio/copilotWave';
import { ASTRA_PRIMARY_LABELS, ASTRA_PRIMARY_RATE, validAstraPrimary } from './astraPrimary';
import { ASTRA_PRIMARY_PROMPT, astraPrimaryRequestBody, parseAstraPrimary, tagAudioWithAstra } from './astraPrimaryRequest';
import { ASTRA_MODEL, estimateAstraCost, OPENROUTER_RESPONSES_ENDPOINT } from './astraTagCheck';

afterEach(() => vi.unstubAllGlobals());

it('uses the sealed 172-label catalog only for an explicit catalog request', () => {
  const body = astraPrimaryRequestBody('QUJD', true);
  expect(body.input[0].content[0].text).toBe(ASTRA_CATALOG_PROMPT);
  expect(createHash('sha256').update(ASTRA_CATALOG_PROMPT).digest('hex')).toBe(
    '94162d6415fb2f16acc76d2df9860f09aaa89066028894c2814a8b30c15f1c59');
  expect(body.text.format.schema.properties.A0001.items.enum).toEqual(ASTRA_CATALOG_LABELS);
  expect(new Set(ASTRA_CATALOG_LABELS).size).toBe(172);
  expect(body.max_output_tokens).toBe(4096);
  expect(estimateAstraCost(30, 'catalog')).toBeCloseTo(.20464, 5);
  const every = JSON.stringify({ A0001: ASTRA_CATALOG_LABELS });
  expect(parseAstraPrimary(every, true)).toEqual(ASTRA_CATALOG_LABELS);
  expect(() => parseAstraPrimary(every)).toThrow();
  expect(() => parseAstraPrimary('{"A0001":["nasal","nasal"]}', true)).toThrow();
  expect(() => parseAstraPrimary('{"A0001":["invented"]}', true)).toThrow();
  expect(parseAstraPrimary('{"A0001":[]}', true)).toEqual([]);
});

it('matches the exact 44 labels and the entire Python blind prompt, including whitespace', () => {
  const python = readFileSync('scripts/upload-tags/astra.py', 'utf8').replaceAll('\r\n', '\n');
  const source = /\nLABELS = \((.*?)\)\nPROMPT = """(.*?)""" \+ ' \| '\.join\(LABELS\) \+ """(.*?)"""/s.exec(python);
  expect(source).not.toBeNull();
  const labels = Array.from(source![1].matchAll(/'([^']+)'/g), match => match[1]);
  expect(labels).toHaveLength(44);
  expect(ASTRA_PRIMARY_LABELS).toEqual(labels);
  expect(ASTRA_PRIMARY_PROMPT).toBe(source![2] + labels.join(' | ') + source![3]);
});

it('requires one opaque clip code and a strict vocabulary in an unretained request', () => {
  const body = astraPrimaryRequestBody('QUJD');
  expect(body).toEqual({
    model: 'openai/gpt-6.3-astra', store: false, stream: false, reasoning: { effort: 'medium' },
    max_output_tokens: 2048, input: [{ role: 'user', content: [
      { type: 'input_text', text: ASTRA_PRIMARY_PROMPT },
      { type: 'input_text', text: 'A0001' },
      { type: 'input_audio', input_audio: { data: 'QUJD', format: 'wav' } },
    ] }],
    text: { format: { type: 'json_schema', name: 'sound_tags', strict: true, schema: {
      type: 'object', required: ['A0001'], additionalProperties: false,
      properties: { A0001: { type: 'array', items: { type: 'string', enum: ASTRA_PRIMARY_LABELS } } },
    } } },
  });
  expect(estimateAstraCost(30, 'primary')).toBeCloseTo(.09392, 5);
  expect(estimateAstraCost(300, 'primary')).toBe(estimateAstraCost(30, 'primary'));
  expect(estimateAstraCost(30, 'review')).toBe(estimateAstraCost(30));
});

it('preserves signed PCM16 and caps the anonymous 44.1 kHz mono WAV without changing copilot validation', () => {
  const samples = Float32Array.from({ length: 65536 }, (_, i) => (i - 32768) / 32768);
  const wav = Buffer.from(monoPcmWave(samples, ASTRA_PRIMARY_RATE));
  expect(wav.toString('ascii', 0, 4)).toBe('RIFF');
  expect(wav.readUInt16LE(20)).toBe(1);
  expect(wav.readUInt16LE(22)).toBe(1);
  expect(wav.readUInt32LE(24)).toBe(44100);
  expect(wav.readUInt32LE(28)).toBe(88200);
  expect(wav.readUInt16LE(34)).toBe(16);
  expect(wav.readUInt32LE(40)).toBe(2 * samples.length);
  expect(samples.every((_, i) => wav.readInt16LE(44 + i * 2) === i - 32768)).toBe(true);
  expect(monoPcmWave(new Float32Array(32 * 44100), 44100).byteLength).toBe(44 + 30 * 44100 * 2);
  expect(() => validateCopilotWave(wav)).toThrow('16 kHz');
  expect(() => monoPcmWave(new Float32Array(), 44100)).toThrow('No audio samples');
});

it('accepts a complete no-match response and every allowed label without synthesizing scores or parents', () => {
  expect(validAstraPrimary([])).toBe(true);
  expect(parseAstraPrimary('{"A0001":[]}')).toEqual([]);
  expect(parseAstraPrimary(' \n { "A0001" : ["kick"] }\n')).toEqual(['kick']);
  expect(parseAstraPrimary(JSON.stringify({ A0001: ASTRA_PRIMARY_LABELS }))).toEqual(ASTRA_PRIMARY_LABELS);
});

it.each([
  '{}', '[]', 'null', 'not json', '{"A0001":null}', '{"A0001":["flute"]}', '{"A0001":[1]}',
  '{"A0001":["kick","kick"]}', '{"A0001":{"kick":0.9}}', '{"A0002":[]}', '{"A0001":[],"other":[]}',
  '{"A0001":[],"A0001":["voice"]}', '{"A0001":[],"\\u00410001":[]}', 'answer: {"A0001":[]}',
])('refuses invalid or ambiguous direct output %s', text => {
  expect(() => parseAstraPrimary(text)).toThrow('Keeping local tags');
});

it('refuses partial responses or another model, and reads dated Astra responses using the same endpoint', async () => {
  const answer = { status: 'completed', model: ASTRA_MODEL, output_text: '{"A0001":["piano"]}' };
  const send = vi.fn()
    .mockResolvedValueOnce({ ok: true, json: async () => ({ ...answer, status: 'incomplete' }) })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ ...answer, model: 'different' }) })
    .mockResolvedValueOnce(new Response('not json'))
    .mockResolvedValueOnce({ ok: true, json: async () => ({ ...answer, model: 'gpt-6.3-astra-2026-12-13' }) });
  vi.stubGlobal('fetch', send);
  const run = () => tagAudioWithAstra({ apiKey: 'test-only', samples: new Float32Array(4), signal: new AbortController().signal });
  await expect(run()).rejects.toThrow('Keeping local tags');
  await expect(run()).rejects.toThrow('Keeping local tags');
  await expect(run()).rejects.toThrow('Keeping local tags');
  await expect(run()).resolves.toEqual(['piano']);
  expect(send).toHaveBeenCalledTimes(4);
  expect(send.mock.calls[3][0]).toBe(OPENROUTER_RESPONSES_ENDPOINT);
  expect(send.mock.calls[3][1]).toMatchObject({ headers: { Authorization: 'Bearer test-only' },
    redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer' });
});
