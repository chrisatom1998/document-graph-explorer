/**
 * Opt-in second opinion on a clip's sound tags from OpenAI gpt-6.3-astra (audio in), reached through
 * OpenRouter with the key the user already pasted in Settings. Nothing ships a key; nothing runs unless
 * the user presses the button, and only the first 30 seconds (16 kHz mono WAV) leave the device.
 *
 * Measured basis (Dec 13 2026, 50 held-out Listen Check clips, the same yes/no-per-shown-tag question asked
 * here): agreement 42/50, yes precision .77, recall .96, AUC .86. Small sample, so results are display only:
 * they never change saved tags, links or the scoreboard.
 */
import { copilotWave, TRANSCRIPTION_RATE, TRANSCRIPTION_SECONDS } from '../audio/copilotWave';
import { soundLabelText } from '../audio/djTags';

/** Astra hears the words people see ("one shot", not the stored id "plucked"); map its answers back to stored ids. */
function byShownName(labels: readonly string[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const label of labels) { const shown = soundLabelText(label); if (!map.has(shown)) map.set(shown, label); }
  return map;
}

export const ASTRA_MODEL = 'openai/gpt-6.3-astra';
export const OPENAI_ASTRA_MODEL = 'gpt-6.3-astra';
export const OPENROUTER_RESPONSES_ENDPOINT = 'https://openrouter.ai/api/v1/responses';
export const OPENAI_RESPONSES_ENDPOINT = 'https://api.openai.com/v1/responses';

/** Who Astra is reached through: the user's own OpenAI key (direct) wins over their OpenRouter key. */
export interface AstraCredential { provider: 'openai' | 'openrouter'; apiKey: string }
export function astraCredential(openaiKey: string, openRouterKey: string): AstraCredential | null {
  if (openaiKey.trim()) return { provider: 'openai', apiKey: openaiKey.trim() };
  if (openRouterKey.trim()) return { provider: 'openrouter', apiKey: openRouterKey.trim() };
  return null;
}
export const ASTRA_SECONDS = TRANSCRIPTION_SECONDS;
export const ASTRA_SAMPLE_RATE = TRANSCRIPTION_RATE;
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

/** Rough USD cost of one check for a clip of this length (only the first 30 s are sent). */
export function estimateAstraCost(durationSeconds: number): number {
  const seconds = Math.min(ASTRA_SECONDS, Math.max(1, Number.isFinite(durationSeconds) ? durationSeconds : ASTRA_SECONDS));
  return (seconds * AUDIO_TOKENS_PER_SECOND + PROMPT_TOKENS) * INPUT_PER_TOKEN + OUTPUT_TOKENS * OUTPUT_PER_TOKEN;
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

export function astraRequestBody(wavBase64: string, tags: readonly string[], candidates: readonly string[], provider: AstraCredential['provider'] = 'openrouter') {
  // OpenAI's own Responses API takes the clip as a data URL (verified Dec 13 2026); OpenRouter documents data + format.
  const audio = provider === 'openai'
    ? { type: 'input_audio', audio_url: `data:audio/wav;base64,${wavBase64}` }
    : { type: 'input_audio', input_audio: { data: wavBase64, format: 'wav' } };
  return {
    model: provider === 'openai' ? OPENAI_ASTRA_MODEL : ASTRA_MODEL,
    max_output_tokens: 600,
    stream: false,
    input: [{ role: 'user', content: [
      { type: 'input_text', text: astraPrompt(tags, candidates) },
      audio,
    ] }],
  };
}

/** Pull the answer text out of a Responses API payload. */
export function responseText(payload: unknown): string {
  const p = payload as { output_text?: unknown; output?: { content?: { text?: unknown }[] }[] } | null;
  if (typeof p?.output_text === 'string') return p.output_text;
  return (p?.output ?? []).flatMap(o => o.content ?? []).map(c => typeof c.text === 'string' ? c.text : '').join('');
}

/** Strictly parse Astra's JSON: only asked-for tags, only catalog extras, probabilities clamped to 0..1. */
export function parseAstraVerdict(text: string, tags: readonly string[], candidates: readonly string[]): AstraVerdict {
  const start = text.indexOf('{'), end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw Error('Astra did not return an answer in the expected format.');
  let raw: unknown;
  try { raw = JSON.parse(text.slice(start, end + 1)); } catch { throw Error('Astra did not return an answer in the expected format.'); }
  const obj = raw as { checked?: unknown; extras?: unknown };
  const checked: Record<string, number> = {};
  const asked = byShownName(tags);
  if (obj.checked && typeof obj.checked === 'object') {
    for (const [shown, value] of Object.entries(obj.checked as Record<string, unknown>)) {
      const tag = asked.get(shown);
      const p = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
      if (tag && Number.isFinite(p)) checked[tag] = Math.min(1, Math.max(0, p));
    }
  }
  const allowed = byShownName(candidates);
  // An object maps tag -> probability; a bare list (older reply shape) counts each name at the yes line.
  const pairs: [unknown, unknown][] = Array.isArray(obj.extras) ? obj.extras.map(t => [t, ASTRA_YES])
    : obj.extras && typeof obj.extras === 'object' ? Object.entries(obj.extras as Record<string, unknown>) : [];
  const extras: Record<string, number> = {};
  for (const [shown, value] of pairs) {
    if (Object.keys(extras).length >= MAX_EXTRAS) break;
    const tag = typeof shown === 'string' && !asked.has(shown) ? allowed.get(shown) : undefined;
    const p = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
    if (tag && !(tag in extras) && Number.isFinite(p)) extras[tag] = Math.min(1, Math.max(0, p));
  }
  return { checked, extras };
}

function base64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** Encode the first 30 s of mono samples (already at 16 kHz) as base64 WAV. */
export function astraClip(samples: Float32Array): string {
  return base64(copilotWave(samples));
}

export async function checkTagsWithAstra(opts: {
  apiKey: string; provider?: AstraCredential['provider']; wavBase64: string; tags: readonly string[]; candidates: readonly string[]; signal?: AbortSignal;
}): Promise<AstraVerdict> {
  const provider = opts.provider ?? 'openrouter';
  const name = provider === 'openai' ? 'OpenAI' : 'OpenRouter';
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
  let res: Response;
  try {
    res = await fetch(provider === 'openai' ? OPENAI_RESPONSES_ENDPOINT : OPENROUTER_RESPONSES_ENDPOINT, {
      method: 'POST', signal,
      headers: { Authorization: `Bearer ${opts.apiKey.trim()}`, 'Content-Type': 'application/json',
        ...(provider === 'openrouter' ? { 'X-OpenRouter-Title': 'Knowledge Nebula' } : {}) },
      body: JSON.stringify(astraRequestBody(opts.wavBase64, opts.tags, opts.candidates, provider)),
    });
  } catch (error) {
    if (opts.signal?.aborted) throw Error('Cancelled');
    if (timeout.aborted) throw Error('Astra took too long to answer. Try again.');
    throw Error(`Network error: ${error instanceof Error ? error.message : `could not reach ${name}`}`);
  }
  if (!res.ok) {
    let detail = '', code = '';
    try {
      const body = await res.json() as { error?: { message?: unknown; code?: unknown } };
      if (typeof body.error?.message === 'string') detail = body.error.message;
      if (typeof body.error?.code === 'string') code = body.error.code;
    } catch { /* no JSON body */ }
    if (res.status === 401) throw Error(`${name} rejected the API key. Check it and try again.`);
    if (res.status === 402 || code === 'insufficient_quota') throw Error(`${name} says the account is out of credit.`);
    throw Error(`${name} HTTP ${res.status}${detail ? `: ${detail}` : ''}`);
  }
  return parseAstraVerdict(responseText(await res.json()), opts.tags, opts.candidates);
}
