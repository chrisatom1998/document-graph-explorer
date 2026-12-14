import { getDb } from '../persistence/db';

const PREFIX = 'audio-inference:v2:decoder-mono-v1:';
const LIMIT = 4096;
const TRIM_TARGET = Math.floor(LIMIT * 0.9);
const PRUNE_BATCH = 64;
const fingerprints = new Map<string, Promise<string | undefined>>();
let writes = 0;
let pruning = false;

/** Evict oldest entries in bounded batches on a readonly scan, then delete in a short write tx. */
async function pruneInferenceCache(): Promise<void> {
  if (pruning) return;
  pruning = true;
  try {
    const db = await getDb();
    const readTx = db.transaction('settings', 'readonly');
    void readTx.done.catch(() => {});
    const keys = (await readTx.store.getAllKeys()).filter(k => k.startsWith(PREFIX));
    if (keys.length <= LIMIT) { await readTx.done; return; }
    const entries: { key: string; savedAt: number }[] = [];
    // Read in small batches so full model payloads are immediately GC-eligible instead of
    // holding all 4,100+ embeddings/score maps in RAM at once.
    for (let i = 0; i < keys.length; i += PRUNE_BATCH) {
      const slice = keys.slice(i, i + PRUNE_BATCH);
      const batch = await Promise.all(slice.map(async k => ({
        key: k,
        savedAt: ((await readTx.store.get(k)) as { savedAt?: number } | undefined)?.savedAt ?? 0,
      })));
      entries.push(...batch);
    }
    await readTx.done;
    entries.sort((a, b) => a.savedAt - b.savedAt);
    const evict = entries.slice(0, entries.length - TRIM_TARGET);
    if (!evict.length) return;
    const delTx = db.transaction('settings', 'readwrite');
    void delTx.done.catch(() => {});
    for (const entry of evict) await delTx.store.delete(entry.key);
    await delTx.done;
  } catch { /* Pruning failures never interrupt analysis. */ }
  finally { pruning = false; }
}

/** Pin reusable features to the encoder and preprocessing assets, not reviews.
 * Bump the prefix when feature extraction code or its numerical runtime changes.
 */
function assetFingerprint(entries: [string, string][]): string | undefined {
  const assets = entries.filter(([name]) => name !== 'learned.json' && name !== 'prompts.json').sort(([a], [b]) => a.localeCompare(b));
  if (!assets.some(([name]) => name.endsWith('.onnx')) || assets.some(([, hash]) => !/^[a-f0-9]{64}$/.test(hash))) return;
  return JSON.stringify(assets);
}

/** Use the same manifests that identified this worker's weights. Fetching them
 * again while large models load can time out and disable caching for the batch. */
export function pinInferenceManifests(workerFingerprint: string): void {
  try {
    const { manifests } = JSON.parse(workerFingerprint) as { manifests: [string, unknown, [string, string][]][] };
    for (const [directory, , entries] of manifests) {
      if (fingerprints.has(directory)) continue;
      const model = assetFingerprint(entries);
      if (model) fingerprints.set(directory, Promise.resolve(model));
    }
  } catch { /* Unknown pack formats fall back to the normal manifest lookup. */ }
}

async function fingerprint(directory: string): Promise<string | undefined> {
  let pending = fingerprints.get(directory);
  if (!pending) {
    pending = (async () => {
      try {
        const response = await fetch(`${import.meta.env.BASE_URL}${directory}/manifest.json`, { cache: 'no-cache', signal: AbortSignal.timeout(2000) });
        if (!response.ok) return;
        const manifest = await response.json() as { sha256?: Record<string, string> };
        return assetFingerprint(Object.entries(manifest.sha256 ?? {}));
      } catch { return; }
    })();
    fingerprints.set(directory, pending);
  }
  return pending;
}

/** Store only model outputs, never user labels or audio. Exact PCM bytes and
 * model assets must match. Cache failures fall back to normal inference.
 */
export async function cachedAudioInference<T>(
  directory: string,
  kind: string,
  samples: Float32Array,
  valid: (value: unknown) => value is T,
  compute: () => Promise<T>,
  onHit?: () => void,
): Promise<T> {
  let key: string | undefined;
  try {
    const model = await fingerprint(directory);
    if (model) {
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength).slice()));
      key = `${PREFIX}${kind}:${model}:${Array.from(hash, b => b.toString(16).padStart(2, '0')).join('')}`;
      // Finish the read before entering synchronous WASM. An outstanding read
      // transaction can otherwise block every other worker's cache writes.
      const tx = (await getDb()).transaction('settings', 'readonly');
      const [cached] = await Promise.all([tx.store.get(key) as Promise<{ value?: unknown } | undefined>, tx.done]);
      const saved = cached?.value;
      if (valid(saved)) { onHit?.(); return saved; }
    }
  } catch { /* Storage is optional. */ }
  const value = await compute();
  if (key && valid(value)) {
    try {
      const db = await getDb();
      const tx = db.transaction('settings', 'readwrite');
      // Quota failures can reject both put() and the transaction promise.
      void tx.done.catch(() => {});
      await tx.store.put({ value, savedAt: Date.now() }, key);
      await tx.done;
      // Prune periodically rather than scanning storage on every window, with 90% hysteresis.
      if (writes++ % 32 === 0) await pruneInferenceCache();
    } catch { /* Full or unavailable storage must not interrupt analysis. */ }
  }
  return value;
}

export function isScoreMap(value: unknown): value is Record<string, number> {
  return !!value && typeof value === 'object' && !Array.isArray(value) && Object.values(value).every(v => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1);
}

export function isAudioEmbedding(value: unknown): value is number[] {
  return Array.isArray(value) && value.length === 512 && value.every(v => typeof v === 'number' && Number.isFinite(v)) && Math.hypot(...value) > 1e-8;
}
