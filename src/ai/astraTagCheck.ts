/**
 * Same-origin server transport for assisted reviews and direct recognition.
 * The server holds the session key. Direct recognition resends no local tags.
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

/** Same-origin server route that holds the key. Missing on desktop, Docker and air-gapped builds. */
export const ASTRA_API = '/api/astra';
export const ASTRA_MODEL = 'gpt-6.3-astra';
export const ASTRA_SECONDS = TRANSCRIPTION_SECONDS;
export const ASTRA_SAMPLE_RATE = TRANSCRIPTION_RATE;
export const ASTRA_PRIMARY_MAX_OUTPUT_TOKENS = 2048;
export const ASTRA_CATALOG_MAX_OUTPUT_TOKENS = 4096;
/** Probability at or above which Astra "agrees" a tag is audible (the pilot's yes line). */
export const ASTRA_YES = 0.5;
/** OpenAI standard rates, Dec 13 2026: $8 per 1M input tokens, $40 per 1M output tokens. */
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

/** What the server says about this browser. available: false means there is no Astra server here. */
export interface AstraSession { available: boolean; signedIn: boolean; limit?: number; remaining?: number }
export const NO_ASTRA: AstraSession = { available: false, signedIn: false };

const count = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : undefined;
function readSession(body: unknown): AstraSession {
  const b = body as { available?: unknown; signedIn?: unknown; limit?: unknown; remaining?: unknown } | null;
  if (!b || b.available !== true) return NO_ASTRA;
  return { available: true, signedIn: b.signedIn === true, limit: count(b.limit), remaining: count(b.remaining) };
}
/** Parse a JSON answer; a static host answers /api/astra with the app's HTML page, which counts as "no server". */
async function jsonBody(res: Response): Promise<unknown> {
  if (!(res.headers.get('content-type') ?? '').includes('application/json')) return null;
  try { return await res.json() as unknown; } catch { return null; }
}
const errorText = (body: unknown) => typeof (body as { error?: unknown } | null)?.error === 'string' ? (body as { error: string }).error : '';

/** Ask the server whether Astra exists here and whether this browser is signed in. Never throws. */
export async function astraSession(signal?: AbortSignal): Promise<AstraSession> {
  if (AIRGAP) return NO_ASTRA;
  try {
    const res = await fetch(ASTRA_API, { method: 'GET', credentials: 'same-origin', redirect: 'error', cache: 'no-store', signal });
    return res.ok ? readSession(await jsonBody(res)) : NO_ASTRA;
  } catch { return NO_ASTRA; }
}

async function post(body: unknown, signal?: AbortSignal): Promise<Response> {
  if (AIRGAP) throw Error('Astra is unavailable offline.');
  return fetch(ASTRA_API, { method: 'POST', credentials: 'same-origin', redirect: 'error', cache: 'no-store', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}

/** Sign in with the person's own OpenAI key. It goes to the server once and is not kept anywhere scripts can read. */
export async function astraSignIn(apiKey: string, pauseTagging?: () => void): Promise<AstraSession> {
  // Queued behind any tag request in flight: its answer re-seals the old key and would undo this sign-in.
  const res = await oneAtATime(async () => {
    pauseTagging?.();
    let response: Response;
    try { response = await post({ action: 'signin', key: apiKey.trim() }); }
    catch { throw Error('Network error: could not reach the Astra server.'); }
    // Another tab could have enabled tagging while sign-in was in flight.
    if (response.ok) pauseTagging?.();
    return response;
  });
  const body = await jsonBody(res);
  if (!res.ok) throw Error(errorText(body) || `Sign-in failed (HTTP ${res.status}).`);
  const session = readSession(body);
  if (!session.signedIn) throw Error('Sign-in failed.');
  return session;
}

/** Sign out. False when the server could not be reached or refused, so the session cookie may still be valid. */
export async function astraSignOut(): Promise<boolean> {
  try { return (await oneAtATime(() => post({ action: 'signout' }))).ok; } catch { return false; }
}

/**
 * One session-changing request at a time, across this tab and every other tab of the site. The server keeps the
 * key and the day's count in the session cookie, so overlapping requests would lose a count, or a late tag
 * answer would put back the key that a sign-in or sign-out just replaced.
 */
let queue: Promise<unknown> = Promise.resolve();
function oneAtATime<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  if (locks) return locks.request('dge-astra-tag', signal ? { signal } : {}, task) as Promise<T>;
  const run = queue.then(() => { signal?.throwIfAborted(); return task(); });
  queue = run.catch(() => undefined);
  return run;
}

/** Map the server's answer (shown names -> probability) back to stored ids: only asked tags, only catalog extras. */
export function readAstraVerdict(body: unknown, tags: readonly string[], candidates: readonly string[]): AstraVerdict {
  const obj = body as { checked?: unknown; extras?: unknown } | null;
  const scores = (v: unknown) => v && typeof v === 'object' && !Array.isArray(v);
  if (!scores(obj?.checked) || !scores(obj?.extras) || !obj) throw Error('Astra did not return an answer in the expected format.');
  const probability = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : undefined;
  const pairs = (raw: unknown): [string, unknown][] => raw && typeof raw === 'object' && !Array.isArray(raw) ? Object.entries(raw) : [];
  const asked = byShownName(tags);
  const checked: Record<string, number> = {};
  for (const [shown, value] of pairs(obj.checked)) {
    const tag = asked.get(shown), p = probability(value);
    if (tag && p !== undefined) checked[tag] = p;
  }
  const allowed = byShownName(candidates);
  const extras: Record<string, number> = {};
  for (const [shown, value] of pairs(obj.extras)) {
    if (Object.keys(extras).length >= MAX_EXTRAS) break;
    const tag = asked.has(shown) ? undefined : allowed.get(shown), p = probability(value);
    if (tag && !(tag in extras) && p !== undefined) extras[tag] = p;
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

export interface AstraAnswer extends AstraVerdict { model: string; remaining?: number; limit?: number }

/** Thrown when the server no longer knows this browser, so the UI can show the sign-in box again. */
export class AstraSignedOutError extends Error {}
/** The daily guard rejected a file before the server asked OpenAI. */
export class AstraDailyLimitError extends Error {}
/** The site's validation failed before it could dispatch the audio. */
export class AstraValidationError extends Error {}

export interface AstraDispatch {
  signal?: AbortSignal;
  /** The session lock may have waited behind a sign-out or settings change. */
  beforeSend?: () => void;
}

/** Dispatch both recognition and review through the same signed-in session.
 * Read the complete response before releasing the cross-tab lock. */
export async function requestAstra(request: object, opts: AstraDispatch) {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
  let res: Response;
  let body: unknown;
  try {
    [res, body] = await oneAtATime(async () => {
      signal.throwIfAborted();
      opts.beforeSend?.();
      const r = await post(request, signal);
      return [r, await jsonBody(r)] as const;
    }, signal);
  } catch (error) {
    if (opts.signal?.aborted) throw Error('Cancelled');
    if (timeout.aborted) throw Error('Astra took too long to answer. Try again.');
    if (error instanceof Error && !(error instanceof TypeError)) throw error;
    throw Error('Network error: could not reach the Astra server.');
  }
  if (res.status === 401) throw new AstraSignedOutError(errorText(body) || 'Sign in to use Astra.');
  if (res.status === 429 && errorText(body).includes('daily limit')) throw new AstraDailyLimitError(errorText(body));
  if ((res.status === 400 && ['Unknown action.', 'The tag list or prompt is not valid.'].includes(errorText(body))) ||
      (res.status === 413 && errorText(body) === 'That clip is too large.')) {
    throw new AstraValidationError('The Astra server rejected the upload format. Reload the app and check the server version.');
  }
  if (!res.ok) throw Error(errorText(body) || `Astra could not tag this clip (HTTP ${res.status}).`);
  const extra = body as { model?: unknown; remaining?: unknown; limit?: unknown } | null;
  if (!extra || extra.model !== ASTRA_MODEL) throw Error('Astra did not return an answer in the expected format.');
  const usage = { model: ASTRA_MODEL, remaining: count(extra.remaining), limit: count(extra.limit) };
  return { body, usage };
}

export async function checkTagsWithAstra(opts: AstraDispatch & {
  wavBase64: string; tags: readonly string[]; candidates: readonly string[];
}): Promise<AstraAnswer> {
  const tags = [...byShownName(opts.tags).keys()];
  const candidates = [...byShownName(opts.candidates).keys()].filter(name => !tags.includes(name));
  const { body, usage } = await requestAstra({ action: 'tag', audio: opts.wavBase64, tags, candidates }, opts);
  return { ...readAstraVerdict(body, opts.tags, opts.candidates), ...usage };
}
