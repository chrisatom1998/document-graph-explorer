/**
 * Shared OpenRouter transport and the original opt-in tag review (16 kHz and tag names).
 * Direct recognition has its own audio-only prompt and parser in astraPrimaryRequest.ts.
 */
import { AIRGAP } from '../airgap';
import type { AstraMode } from '../audio/astraEligibility';
import { copilotWave, TRANSCRIPTION_RATE, TRANSCRIPTION_SECONDS } from '../audio/copilotWave';
import { soundLabelText } from '../audio/djTags';

/** Astra hears the words people see ("one shot", not the stored id "plucked"); map its answers back to stored ids. */
function byShownName(labels: readonly string[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const label of labels) { const shown = soundLabelText(label); if (!map.has(shown)) map.set(shown, label); }
  return map;
}

export const ASTRA_MODEL = 'openai/gpt-6.3-astra';
export const OPENROUTER_RESPONSES_ENDPOINT = 'https://openrouter.ai/api/v1/responses';
export const ASTRA_SECONDS = TRANSCRIPTION_SECONDS;
export const ASTRA_SAMPLE_RATE = TRANSCRIPTION_RATE;
export const ASTRA_PRIMARY_MAX_OUTPUT_TOKENS = 2048;
export const ASTRA_CATALOG_MAX_OUTPUT_TOKENS = 4096;
/** Probability at or above which Astra "agrees" a tag is audible (the pilot's yes line). */
export const ASTRA_YES = 0.5;
/** OpenRouter list price, Dec 13 2026: $8 per 1M input tokens, $40 per 1M output tokens. */
const INPUT_PER_TOKEN = 8 / 1e6;
const OUTPUT_PER_TOKEN = 40 / 1e6;
/** OpenAI audio input runs about 1,200 tokens per minute. */
const AUDIO_TOKENS_PER_SECOND = 20;
const PROMPT_TOKENS = 900;
const OUTPUT_TOKENS = 300;
const MAX_EXTRAS = 8;
const TIMEOUT_MS = 120_000;

/** Approximate USD at assumed rates. Budget for the entire output limit in direct
 * mode because the provider also meters reasoning tokens. Actual charges vary. */
export function estimateAstraCost(durationSeconds: number, mode: AstraMode = 'review'): number {
  const seconds = Math.min(ASTRA_SECONDS, Math.max(1, Number.isFinite(durationSeconds) ? durationSeconds : ASTRA_SECONDS));
  const output = mode === 'catalog' ? ASTRA_CATALOG_MAX_OUTPUT_TOKENS :
    mode === 'primary' ? ASTRA_PRIMARY_MAX_OUTPUT_TOKENS : OUTPUT_TOKENS;
  // The catalog request includes the definitions and a 172-entry enum.
  const text = mode === 'catalog' ? 4500 : PROMPT_TOKENS;
  return (seconds * AUDIO_TOKENS_PER_SECOND + text) * INPUT_PER_TOKEN + output * OUTPUT_PER_TOKEN;
}

export function formatCost(usd: number): string {
  return usd < 0.01 ? 'under 1¢' : `about ${Math.round(usd * 100)}¢`;
}

export interface AstraVerdict {
  /** p_yes per checked tag, 0 to 1. Tags Astra skipped are missing. */
  checked: Record<string, number>;
  /** Other catalog tags Astra hears clearly, with its probability. */
  extras: Record<string, number>;
}

export function astraPrompt(tagIds: readonly string[], candidateIds: readonly string[]): string {
  const tags = [...byShownName(tagIds).keys()];
  const candidates = [...byShownName(candidateIds).keys()].filter(c => !tags.includes(c));
  return [
    "This is a clip from a music producer's sample library. Judge only from what you hear, not from any file name.",
    `For each of these tags, give your probability (0 to 1) that it is clearly audible somewhere in the clip: ${JSON.stringify(tags)}.`,
    `Then name up to ${MAX_EXTRAS} other tags, only from this list, that are clearly audible, each with your probability: ${JSON.stringify(candidates)}.`,
    'Reply with JSON only: {"checked": {"<tag>": <probability>}, "extras": {"<tag>": <probability>}}',
  ].join('\n');
}

export function astraRequestBody(wavBase64: string, tags: readonly string[], candidates: readonly string[]) {
  return {
    model: ASTRA_MODEL,
    store: false, max_output_tokens: 600,
    stream: false,
    input: [{ role: 'user', content: [
      { type: 'input_text', text: astraPrompt(tags, candidates) },
      { type: 'input_audio', input_audio: { data: wavBase64, format: 'wav' } },
    ] }],
  };
}

/** Accept only complete responses from the requested model. A malformed 200
 * must stop the automatic run just like a failed request in either mode. */
export function responseText(payload: unknown): string {
  const p = payload as {
    status?: string; model?: string; output_text?: string; error?: unknown; incomplete_details?: unknown;
    output?: { type: string; content?: { type: string; text?: string }[] }[];
  } | null;
  if (p?.status !== 'completed' || p.error || p.incomplete_details || typeof p.model !== 'string' ||
      !/^(?:openai\/)?gpt-6\.3-astra(?:-\d{4}-\d{2}-\d{2})?$/.test(p.model)) return '';
  if (typeof p.output_text === 'string') return p.output_text;
  const messages = Array.isArray(p.output) ? p.output : [];
  return messages.filter(m => m?.type === 'message').flatMap(m => Array.isArray(m.content) ? m.content : [])
    .filter(c => c?.type === 'output_text' && typeof c.text === 'string').map(c => c.text).join('');
}

const invalidVerdict = () => Error('Astra did not return an answer in the expected format.');

/** Strictly parse Astra's JSON: only asked-for tags, only catalog extras, probabilities clamped to 0..1. */
export function parseAstraVerdict(text: string, tags: readonly string[], candidates: readonly string[]): AstraVerdict {
  const start = text.indexOf('{'), end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw invalidVerdict();
  let raw: unknown;
  try { raw = JSON.parse(text.slice(start, end + 1)); } catch { throw invalidVerdict(); }
  const obj = raw as { checked?: unknown; extras?: unknown } | null;
  if (!obj?.checked || typeof obj.checked !== 'object' || Array.isArray(obj.checked) ||
      !obj.extras || typeof obj.extras !== 'object') throw invalidVerdict();
  const checked: Record<string, number> = {};
  const asked = byShownName(tags);
  for (const [shown, value] of Object.entries(obj.checked as Record<string, unknown>)) {
    const tag = asked.get(shown);
    const p = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
    if (tag && Number.isFinite(p)) checked[tag] = Math.min(1, Math.max(0, p));
  }
  const allowed = byShownName(candidates);
  // An object maps tag -> probability; a bare list (older reply shape) counts each name at the yes line.
  const pairs: [unknown, unknown][] = Array.isArray(obj.extras) ? obj.extras.map(t => [t, ASTRA_YES])
    : Object.entries(obj.extras as Record<string, unknown>);
  const extras: Record<string, number> = {};
  for (const [shown, value] of pairs) {
    if (Object.keys(extras).length >= MAX_EXTRAS) break;
    const tag = typeof shown === 'string' && !asked.has(shown) ? allowed.get(shown) : undefined;
    const p = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
    if (tag && !(tag in extras) && Number.isFinite(p)) extras[tag] = Math.min(1, Math.max(0, p));
  }
  return { checked, extras };
}

export function base64Wave(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** Encode the first 30 s of mono samples (already at 16 kHz) as base64 WAV. */
export function astraClip(samples: Float32Array): string {
  return base64Wave(copilotWave(samples));
}

export async function checkTagsWithAstra(opts: {
  apiKey: string; wavBase64: string; tags: readonly string[]; candidates: readonly string[]; signal?: AbortSignal;
}): Promise<AstraVerdict> {
  const result = await requestAstra(opts, astraRequestBody(opts.wavBase64, opts.tags, opts.candidates));
  return parseAstraVerdict(responseText(result), opts.tags, opts.candidates);
}

export async function requestAstra(opts: { apiKey: string; signal?: AbortSignal }, body: unknown): Promise<unknown> {
  if (AIRGAP || !opts.apiKey.trim()) throw Error('Astra tagging is disabled.');
  opts.signal?.throwIfAborted();
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
  let res: Response;
  try {
    res = await fetch(OPENROUTER_RESPONSES_ENDPOINT, {
      method: 'POST', signal, redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer',
      headers: { Authorization: `Bearer ${opts.apiKey.trim()}`, 'Content-Type': 'application/json', 'X-OpenRouter-Title': 'Knowledge Nebula' },
      body: JSON.stringify(body),
    });
  } catch (error) {
    if (opts.signal?.aborted) throw Error('Cancelled');
    if (timeout.aborted) throw Error('Astra took too long to answer. Try again.');
    throw Error(`Network error: ${error instanceof Error ? error.message : 'could not reach OpenRouter'}`);
  }
  if (!res.ok) {
    let detail = '';
    try { const body = await res.json() as { error?: { message?: unknown } }; if (typeof body.error?.message === 'string') detail = body.error.message; } catch { /* no JSON body */ }
    if (res.status === 401) throw Error('OpenRouter rejected the API key. Check it in Settings.');
    if (res.status === 402) throw Error('OpenRouter says the account is out of credit.');
    throw Error(`OpenRouter HTTP ${res.status}${detail ? `: ${detail}` : ''}`);
  }
  try { return await res.json(); }
  catch {
    if (opts.signal?.aborted) throw Error('Cancelled');
    if (timeout.aborted) throw Error('Astra took too long to answer. Try again.');
    throw Error('Astra returned an invalid tag list. Keeping local tags.');
  }
}
