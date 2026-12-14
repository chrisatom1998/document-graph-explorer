/**
 * Astra sound-tag backend: a Vercel Function at /api/astra. Each person brings their own OpenAI API key.
 *
 * Where the key lives: the person pastes it once. This route checks it with OpenAI, then seals it with
 * AES-256-GCM (a key only this server has) inside an HttpOnly, Secure, SameSite=Strict cookie. Page scripts
 * cannot read that cookie, the browser's storage never holds the key, and this server keeps no copy: the
 * sealed key comes back with each request and is opened only to call OpenAI. It never appears in a response
 * body or a log line.
 *
 * What it will do: answer one fixed question ("which of these tags are audible?") about one clip of at most
 * 30 seconds (16 kHz mono WAV), and return only numbers for the tag names that were sent. It is not a general
 * proxy: the prompt is built here, the reply text is never passed through, and file names never arrive.
 *
 * Spend guards (the person's own money): every call is capped in size (about 1 to 2 cents), and each browser
 * gets ASTRA_DAILY_LIMIT tagged files per UTC day (default 200). The count rides in the sealed cookie, so it
 * stops a runaway library run, not someone who signs in again on purpose. The app sends one tag request at a
 * time (across tabs too), so ordinary use cannot lose a count.
 *
 * Server setting: ASTRA_SESSION_SECRET (16+ characters) is the sealing secret. Changing it signs everyone out.
 * For deployments made before this version, ASTRA_OPENAI_API_KEY is accepted as the sealing secret when
 * ASTRA_SESSION_SECRET is not set; it is no longer used to call OpenAI.
 *
 * Self-contained on purpose (no imports): Vercel compiles each file under /api on its own.
 */

export const ASTRA_SERVER_MODEL = 'gpt-6.3-astra';
export const OPENAI_RESPONSES_URL = 'https://api.openai.com/v1/responses';
/** A free call that tells a working key from a rejected one. */
export const OPENAI_MODELS_URL = 'https://api.openai.com/v1/models';
export const ASTRA_COOKIE = 'dge_astra';
export const MIN_SECRET_LENGTH = 16;
export const DEFAULT_DAILY_LIMIT = 200;
/** How many files one browser may send at the same time. */
export const MAX_TOGETHER = 6;
const GROUP_ID = /^[A-Za-z0-9-]{8,40}$/;
const SESSION_SECONDS = 30 * 24 * 60 * 60;
const SAMPLE_RATE = 16000;
const MAX_SECONDS = 30;
const MAX_WAV_BYTES = 44 + MAX_SECONDS * SAMPLE_RATE * 2;
const MAX_AUDIO_BASE64 = Math.ceil(MAX_WAV_BYTES / 3) * 4;
/** JSON framing plus tag lists on top of the audio. */
const MAX_BODY_CHARS = MAX_AUDIO_BASE64 + 64_000;
const MAX_TAGS = 60;
const MAX_CANDIDATES = 400;
const MAX_EXTRAS = 8;
const UPSTREAM_TIMEOUT_MS = 50_000;
const KEY_CHECK_TIMEOUT_MS = 15_000;
/** OpenAI keys: sk-, sk-proj-, sk-svcacct- and so on. Bounded so the sealed cookie stays well under 4 KB. */
const OPENAI_KEY = /^sk-[A-Za-z0-9_-]{20,300}$/;
/** A tag as people see it: letters, digits, spaces and a little punctuation. Keeps free text out of the prompt. */
const TAG_NAME = /^[\p{L}\p{N}][\p{L}\p{N} '&/+.()-]{0,47}$/u;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

export interface AstraEnv {
  ASTRA_SESSION_SECRET?: string;
  /** Legacy: only a fallback sealing secret now. Never used to call OpenAI. */
  ASTRA_OPENAI_API_KEY?: string;
  ASTRA_DAILY_LIMIT?: string;
}
export interface AstraDeps { fetch: typeof fetch; now: () => number }
interface Config { secret: string; dailyLimit: number }
/** key: the person's own OpenAI key. Only ever exists sealed in the cookie or in memory during one request. */
/** `g`: the group of files counted last, so a group is charged once however its requests are timed. */
interface Session { key: string; exp: number; d: string; n: number; g?: string }

const encoder = new TextEncoder();
const defaultDeps: AstraDeps = { fetch: (...args) => fetch(...args), now: () => Date.now() };

/** null until the server has a sealing secret. */
function readConfig(env: AstraEnv): Config | null {
  const secret = (env.ASTRA_SESSION_SECRET ?? '').trim() || (env.ASTRA_OPENAI_API_KEY ?? '').trim();
  if (secret.length < MIN_SECRET_LENGTH) return null;
  const limit = Number.parseInt(env.ASTRA_DAILY_LIMIT ?? '', 10);
  return { secret, dailyLimit: Number.isFinite(limit) && limit > 0 ? Math.min(limit, 100_000) : DEFAULT_DAILY_LIMIT };
}

function base64Url(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = '';
  for (const byte of view) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}
function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text.replaceAll('-', '+').replaceAll('_', '/'));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function sealingKey(secret: string): Promise<CryptoKey> {
  const material = await crypto.subtle.digest('SHA-256', encoder.encode(`dge-astra-seal-v2\n${secret}`));
  return crypto.subtle.importKey('raw', material, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}
/** Seal a session (it holds the person's key) so only this server can open or change it. */
async function sealSession(key: CryptoKey, session: Session): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoder.encode(JSON.stringify(session)));
  return `${base64Url(iv)}.${base64Url(sealed)}`;
}
async function openSession(key: CryptoKey, token: string, nowMs: number): Promise<Session | null> {
  const dot = token.indexOf('.');
  if (dot <= 0 || token.length > 2000) return null;
  try {
    const iv = fromBase64Url(token.slice(0, dot));
    if (iv.length !== 12) return null;
    // AES-GCM checks integrity too: a changed or forged cookie fails here.
    const opened = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, fromBase64Url(token.slice(dot + 1)));
    const s = JSON.parse(new TextDecoder().decode(opened)) as Partial<Session>;
    if (typeof s.key !== 'string' || !OPENAI_KEY.test(s.key) || typeof s.exp !== 'number' || typeof s.d !== 'string' || typeof s.n !== 'number') return null;
    if (s.exp * 1000 <= nowMs || !Number.isInteger(s.n) || s.n < 0) return null;
    return { key: s.key, exp: s.exp, d: s.d, n: s.n, ...(typeof s.g === 'string' && GROUP_ID.test(s.g) ? { g: s.g } : {}) };
  } catch { return null; }
}

function cookieValue(request: Request): string {
  for (const part of (request.headers.get('cookie') ?? '').split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === ASTRA_COOKIE) return part.slice(eq + 1).trim();
  }
  return '';
}
function setCookie(token: string, maxAge: number): string {
  return `${ASTRA_COOKIE}=${token}; Path=/api/astra; Max-Age=${Math.max(0, Math.floor(maxAge))}; HttpOnly; Secure; SameSite=Strict`;
}
function json(body: unknown, status = 200, cookie?: string): Response {
  const headers = new Headers({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  if (cookie) headers.set('Set-Cookie', cookie);
  return new Response(JSON.stringify(body), { status, headers });
}
const fail = (status: number, error: string, cookie?: string) => json({ error }, status, cookie);

const utcDay = (nowMs: number) => new Date(nowMs).toISOString().slice(0, 10);
const usedToday = (session: Session, nowMs: number) => session.d === utcDay(nowMs) ? session.n : 0;

/** A cross-site page must not be able to spend the owner's money: state-changing calls need a same-origin Origin. */
function sameOrigin(request: Request): boolean {
  const origin = request.headers.get('origin');
  if (!origin) return false;
  try {
    const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host') ?? new URL(request.url).host;
    return new URL(origin).host === host;
  } catch { return false; }
}

function tagNames(raw: unknown, max: number): string[] | null {
  if (!Array.isArray(raw) || raw.length > max) return null;
  const names: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string' || !TAG_NAME.test(item)) return null;
    if (!names.includes(item)) names.push(item);
  }
  return names;
}

/** Seconds of audio in a canonical 16 kHz mono 16-bit WAV sent as base64, or 0 when it is anything else. */
export function wavSeconds(audio: unknown): number {
  if (typeof audio !== 'string' || audio.length < 64 || audio.length > MAX_AUDIO_BASE64 || audio.length % 4 || !BASE64.test(audio)) return 0;
  const head = fromBase64Url(audio.slice(0, 60));
  const view = new DataView(head.buffer);
  const tag = (offset: number, text: string) => [...text].every((c, i) => head[offset + i] === c.charCodeAt(0));
  const padding = audio.endsWith('==') ? 2 : audio.endsWith('=') ? 1 : 0;
  const bytes = audio.length / 4 * 3 - padding;
  if (bytes <= 44 || bytes > MAX_WAV_BYTES || bytes % 2) return 0;
  if (!tag(0, 'RIFF') || !tag(8, 'WAVE') || !tag(12, 'fmt ') || !tag(36, 'data')) return 0;
  if (view.getUint32(4, true) !== bytes - 8 || view.getUint32(16, true) !== 16 || view.getUint16(20, true) !== 1 || view.getUint16(22, true) !== 1) return 0;
  if (view.getUint32(24, true) !== SAMPLE_RATE || view.getUint32(28, true) !== SAMPLE_RATE * 2 || view.getUint16(32, true) !== 2 || view.getUint16(34, true) !== 16) return 0;
  if (view.getUint32(40, true) !== bytes - 44) return 0;
  return (bytes - 44) / (SAMPLE_RATE * 2);
}

export function astraPrompt(tags: readonly string[], candidates: readonly string[]): string {
  return [
    "This is a clip from a music producer's sample library. Judge only from what you hear, not from any file name.",
    `For each of these tags, give your probability (0 to 1) that it is clearly audible somewhere in the clip: ${JSON.stringify(tags)}.`,
    `Then name up to ${MAX_EXTRAS} other tags, only from this list, that are clearly audible, each with your probability: ${JSON.stringify(candidates)}.`,
    'Reply with JSON only: {"checked": {"<tag>": <probability>}, "extras": {"<tag>": <probability>}}',
  ].join('\n');
}

/** Pull the answer text out of a Responses API payload. */
export function responseText(payload: unknown): string {
  const p = payload as { output_text?: unknown; output?: { content?: { text?: unknown }[] }[] } | null;
  if (typeof p?.output_text === 'string') return p.output_text;
  return (p?.output ?? []).flatMap(o => o.content ?? []).map(c => typeof c.text === 'string' ? c.text : '').join('');
}

const probability = (value: unknown) => {
  const p = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  return Number.isFinite(p) ? Math.min(1, Math.max(0, p)) : undefined;
};

/** Reduce the model's reply to numbers for the names that were asked: nothing else leaves this server. */
export function parseAstraReply(text: string, tags: readonly string[], candidates: readonly string[]): { checked: Record<string, number>; extras: Record<string, number> } | null {
  const start = text.indexOf('{'), end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  let raw: unknown;
  try { raw = JSON.parse(text.slice(start, end + 1)); } catch { return null; }
  if (!raw || typeof raw !== 'object') return null;
  const reply = raw as { checked?: unknown; extras?: unknown };
  const checked: Record<string, number> = Object.create(null) as Record<string, number>;
  if (reply.checked && typeof reply.checked === 'object' && !Array.isArray(reply.checked)) {
    for (const [name, value] of Object.entries(reply.checked)) {
      const p = probability(value);
      if (tags.includes(name) && p !== undefined) checked[name] = p;
    }
  }
  // An object maps tag -> probability; a bare list (older reply shape) counts each name at the yes line.
  const pairs: [unknown, unknown][] = Array.isArray(reply.extras) ? reply.extras.map((name): [unknown, unknown] => [name, 0.5])
    : reply.extras && typeof reply.extras === 'object' ? Object.entries(reply.extras) : [];
  const extras: Record<string, number> = Object.create(null) as Record<string, number>;
  for (const [name, value] of pairs) {
    if (Object.keys(extras).length >= MAX_EXTRAS) break;
    const p = probability(value);
    if (typeof name === 'string' && candidates.includes(name) && !tags.includes(name) && !(name in extras) && p !== undefined) extras[name] = p;
  }
  return { checked: { ...checked }, extras: { ...extras } };
}

async function askOpenAI(apiKey: string, audio: string, tags: string[], candidates: string[], deps: AstraDeps, signal: AbortSignal): Promise<Response | { checked: Record<string, number>; extras: Record<string, number> }> {
  let upstream: Response;
  try {
    upstream = await deps.fetch(OPENAI_RESPONSES_URL, {
      method: 'POST',
      signal: AbortSignal.any([signal, AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)]),
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: ASTRA_SERVER_MODEL, max_output_tokens: 600, stream: false, store: false,
        input: [{ role: 'user', content: [
          { type: 'input_text', text: astraPrompt(tags, candidates) },
          { type: 'input_audio', audio_url: `data:audio/wav;base64,${audio}` },
        ] }],
      }),
    });
  } catch {
    return fail(504, 'Astra took too long to answer. Try again.');
  }
  if (!upstream.ok) {
    // Never pass OpenAI's error text on: it can quote part of the key. The status and code are enough to act on.
    let code = '';
    try { const body = await upstream.json() as { error?: { code?: unknown; type?: unknown } }; code = String(body.error?.code ?? body.error?.type ?? ''); } catch { /* no JSON body */ }
    console.error(`astra: OpenAI answered HTTP ${upstream.status}${/^[\w.-]{1,60}$/.test(code) ? ` (${code})` : ''}`);
    if (upstream.status === 401) return fail(401, 'OpenAI rejected your API key. Sign in again with a working key.', setCookie('', 0));
    if (upstream.status === 403) return fail(502, 'Your OpenAI key is not allowed to use this model. Check the key\'s permissions.');
    if (code === 'insufficient_quota') return fail(502, 'Your OpenAI account is out of credit.');
    if (upstream.status === 429) return fail(429, 'Astra is busy. Try again in a minute.');
    return fail(502, `Astra could not tag this clip (OpenAI HTTP ${upstream.status}).`);
  }
  let payload: unknown;
  try { payload = await upstream.json(); } catch { payload = null; }
  return parseAstraReply(responseText(payload), tags, candidates) ?? fail(502, 'Astra did not return an answer in the expected format.');
}

/** true: OpenAI accepts the key. false: OpenAI says it is wrong. null: could not tell (let the first tag decide). */
async function keyWorks(apiKey: string, deps: AstraDeps): Promise<boolean | null> {
  try {
    const res = await deps.fetch(OPENAI_MODELS_URL, { method: 'GET', headers: { Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(KEY_CHECK_TIMEOUT_MS) });
    return res.status === 401 ? false : res.ok ? true : null;
  } catch { return null; }
}

export async function handleAstra(request: Request, env: AstraEnv, deps: AstraDeps = defaultDeps): Promise<Response> {
  const config = readConfig(env);
  if (request.method !== 'GET' && request.method !== 'POST') return fail(405, 'Method not allowed.');
  if (!config) return request.method === 'GET' ? json({ available: false }) : fail(503, 'Astra is not set up on this server.');

  const now = deps.now();
  const key = await sealingKey(config.secret);
  const session = await openSession(key, cookieValue(request), now);
  const status = (s: Session | null) => s
    ? { available: true, signedIn: true, limit: config.dailyLimit, remaining: Math.max(0, config.dailyLimit - usedToday(s, now)), model: ASTRA_SERVER_MODEL }
    : { available: true, signedIn: false, model: ASTRA_SERVER_MODEL };

  if (request.method === 'GET') return json(status(session));
  if (!sameOrigin(request)) return fail(403, 'Cross-site requests are not allowed.');
  if (!(request.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json')) return fail(415, 'Send JSON.');
  if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY_CHARS) return fail(413, 'That clip is too large.');
  let text: string;
  try { text = await request.text(); } catch { return fail(400, 'Could not read the request.'); }
  if (text.length > MAX_BODY_CHARS) return fail(413, 'That clip is too large.');
  let body: { action?: unknown; key?: unknown; audio?: unknown; tags?: unknown; candidates?: unknown; together?: unknown; group?: unknown };
  try { body = JSON.parse(text) as typeof body; } catch { return fail(400, 'Send JSON.'); }
  if (!body || typeof body !== 'object') return fail(400, 'Send JSON.');

  if (body.action === 'signout') return json({ available: true, signedIn: false, model: ASTRA_SERVER_MODEL }, 200, setCookie('', 0));

  if (body.action === 'signin') {
    const apiKey = typeof body.key === 'string' ? body.key.trim() : '';
    if (!OPENAI_KEY.test(apiKey)) return fail(400, 'That does not look like an OpenAI API key. It should start with sk-.');
    if (await keyWorks(apiKey, deps) === false) return fail(401, 'OpenAI rejected that API key. Check it and try again.');
    // Signing in again with the same key keeps today's count, so a sign-out is not a free refill.
    const carried = session?.key === apiKey ? usedToday(session, now) : 0;
    const fresh: Session = { key: apiKey, exp: Math.floor(now / 1000) + SESSION_SECONDS, d: utcDay(now), n: carried };
    return json(status(fresh), 200, setCookie(await sealSession(key, fresh), SESSION_SECONDS));
  }

  if (body.action !== 'tag') return fail(400, 'Unknown action.');
  if (!session) return fail(401, 'Sign in to use Astra.', setCookie('', 0));
  const used = usedToday(session, now);
  // Files sent together count the whole group once. A request that still carries the cookie from before the
  // group adds the group size; one that carries a cookie already stamped with this group adds nothing. So the
  // cookie holds the same total whichever request starts or answers first. A failed file over-counts, never under.
  const together = body.together === undefined ? 1 : body.together;
  if (typeof together !== 'number' || !Number.isInteger(together) || together < 1 || together > MAX_TOGETHER) return fail(400, 'The request is not valid.');
  const group = body.group === undefined ? '' : body.group;
  if (typeof group !== 'string' || (group ? !GROUP_ID.test(group) : together > 1)) return fail(400, 'The request is not valid.');
  const counted = group !== '' && session.g === group && session.d === utcDay(now);
  if (!counted && used >= config.dailyLimit) return fail(429, `Astra's daily limit of ${config.dailyLimit} files is used up. It resets at midnight UTC.`);
  if (!counted && used + together > config.dailyLimit) return fail(429, `Astra's daily limit of ${config.dailyLimit} files leaves only ${config.dailyLimit - used} today.`);
  const tags = tagNames(body.tags, MAX_TAGS);
  const candidates = tagNames(body.candidates, MAX_CANDIDATES);
  if (!tags || !candidates || tags.length + candidates.length === 0) return fail(400, 'The tag list is not valid.');
  if (!wavSeconds(body.audio)) return fail(400, 'Send at most 30 seconds of 16 kHz mono WAV audio.');

  const answer = await askOpenAI(session.key, body.audio as string, tags, candidates.filter(name => !tags.includes(name)), deps, request.signal);
  if (answer instanceof Response) return answer;
  const next: Session = { key: session.key, exp: session.exp, d: utcDay(now), n: counted ? used : used + together, ...(group ? { g: group } : {}) };
  return json({ ...answer, model: ASTRA_SERVER_MODEL, limit: config.dailyLimit, remaining: Math.max(0, config.dailyLimit - next.n) },
    200, setCookie(await sealSession(key, next), session.exp - Math.floor(now / 1000)));
}

export default {
  fetch(request: Request): Promise<Response> {
    return handleAstra(request, process.env as AstraEnv);
  },
};
