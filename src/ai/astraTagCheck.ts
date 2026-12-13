/**
 * Optional sound tags from OpenAI gpt-6.3-astra (audio in), asked through this site's own server route
 * (/api/astra) with the person's own OpenAI key. The key is typed once and sent to that route, which seals it
 * in an encrypted HttpOnly cookie: page scripts cannot read it and it is never put in this browser's storage.
 * Without a server, or signed out, tags come from the models on this device.
 * Only the first 30 seconds (16 kHz mono WAV) and the tag names leave the device, never a file name.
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

/** Same-origin server route that holds the key. Missing on desktop, Docker and air-gapped builds. */
export const ASTRA_API = '/api/astra';
export const ASTRA_MODEL = 'gpt-6.3-astra';
export const ASTRA_SECONDS = TRANSCRIPTION_SECONDS;
export const ASTRA_SAMPLE_RATE = TRANSCRIPTION_RATE;
/** Probability at or above which Astra "agrees" a tag is audible (the pilot's yes line). */
export const ASTRA_YES = 0.5;
const MAX_EXTRAS = 8;
const TIMEOUT_MS = 120_000;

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
  try {
    const res = await fetch(ASTRA_API, { method: 'GET', credentials: 'same-origin', cache: 'no-store', signal });
    return res.ok ? readSession(await jsonBody(res)) : NO_ASTRA;
  } catch { return NO_ASTRA; }
}

async function post(body: unknown, signal?: AbortSignal): Promise<Response> {
  return fetch(ASTRA_API, { method: 'POST', credentials: 'same-origin', cache: 'no-store', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}

/** Sign in with the person's own OpenAI key. It goes to the server once and is not kept anywhere scripts can read. */
export async function astraSignIn(apiKey: string): Promise<AstraSession> {
  let res: Response;
  // Queued behind any tag request in flight: its answer re-seals the old key and would undo this sign-in.
  try { res = await oneAtATime(() => post({ action: 'signin', key: apiKey.trim() })); } catch { throw Error('Network error: could not reach the Astra server.'); }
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

/** Most files sent to Astra at the same time. The server refuses more. */
export const ASTRA_TOGETHER = 6;

/**
 * Hold the session lock while a small group of files is tagged at the same time. Each `checkTagsWithAstra` call
 * inside must pass the same `group`, so the server counts the group once however its requests are timed.
 */
export function astraTogether<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> { return oneAtATime(task, signal); }

/** Map the server's answer (shown names -> probability) back to stored ids: only asked tags, only catalog extras. */
export function readAstraVerdict(body: unknown, tags: readonly string[], candidates: readonly string[]): AstraVerdict {
  const obj = body as { checked?: unknown; extras?: unknown } | null;
  if (!obj || typeof obj !== 'object') throw Error('Astra did not return an answer in the expected format.');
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

export interface AstraAnswer extends AstraVerdict { model: string; remaining?: number; limit?: number }

/** Thrown when the server no longer knows this browser, so the UI can show the sign-in box again. */
export class AstraSignedOutError extends Error {}

export async function checkTagsWithAstra(opts: {
  wavBase64: string; tags: readonly string[]; candidates: readonly string[]; signal?: AbortSignal;
  /** Set by `astraTogether` callers, who already hold the lock: how many files go out at once, and one id they all share. */
  group?: { size: number; id: string };
}): Promise<AstraAnswer> {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
  const tags = [...byShownName(opts.tags).keys()];
  const candidates = [...byShownName(opts.candidates).keys()].filter(name => !tags.includes(name));
  let res: Response;
  let body: unknown;
  try {
    // Read the whole answer before the next request starts: the answer carries the updated count cookie.
    const send = async () => { const r = await post({ action: 'tag', audio: opts.wavBase64, tags, candidates, ...(opts.group ? { together: opts.group.size, group: opts.group.id } : {}) }, signal); return [r, await jsonBody(r)] as const; };
    [res, body] = await (opts.group ? send() : oneAtATime(send, signal));
  } catch {
    if (opts.signal?.aborted) throw Error('Cancelled');
    if (timeout.aborted) throw Error('Astra took too long to answer. Try again.');
    throw Error('Network error: could not reach the Astra server.');
  }
  if (res.status === 401) throw new AstraSignedOutError(errorText(body) || 'Sign in to use Astra.');
  if (!res.ok) throw Error(errorText(body) || `Astra could not tag this clip (HTTP ${res.status}).`);
  const extra = body as { model?: unknown; remaining?: unknown; limit?: unknown } | null;
  return {
    ...readAstraVerdict(body, opts.tags, opts.candidates),
    model: typeof extra?.model === 'string' && extra.model.length <= 80 ? extra.model : ASTRA_MODEL,
    remaining: count(extra?.remaining), limit: count(extra?.limit),
  };
}
