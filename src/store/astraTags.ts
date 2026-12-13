/**
 * Astra (OpenAI gpt-6.3-astra) sound tags, kept on this device only, keyed by DocNode.id (the file's content hash).
 * consent: the one-time choice to send audio. 'unset' asks; 'on' tags every analysed clip automatically when an
 * OpenRouter key is set and the app is online; 'off' keeps the local tagger alone.
 */
import { create } from 'zustand';
import type { AstraVerdict } from '../ai/astraTagCheck';

export type AstraConsent = 'unset' | 'on' | 'off';
export interface AstraResult extends AstraVerdict { at: number; model: string }

const STORAGE_KEY = 'dge:astra-tags:v1';
/** Oldest results drop past this, so the store stays a few MB at most. */
export const MAX_ASTRA_RESULTS = 5000;

interface AstraState {
  consent: AstraConsent;
  /** The user's own OpenAI key for Astra, kept only in this browser. Empty = use the OpenRouter key from Settings. */
  openaiKey: string;
  setOpenaiKey: (key: string) => void;
  results: Record<string, AstraResult>;
  setConsent: (consent: AstraConsent) => void;
  saveResult: (id: string, result: AstraResult) => void;
  clearResults: () => void;
}

const clamp = (v: unknown) => typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : undefined;
function cleanScores(raw: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) for (const [k, v] of Object.entries(raw)) { const p = clamp(v); if (p !== undefined) out[k] = p; }
  return out;
}

export function loadAstraState(raw: string | null): Pick<AstraState, 'consent' | 'results' | 'openaiKey'> {
  try {
    const parsed = JSON.parse(raw ?? '{}') as { consent?: unknown; results?: unknown; openaiKey?: unknown };
    const consent: AstraConsent = parsed.consent === 'on' || parsed.consent === 'off' ? parsed.consent : 'unset';
    const results: Record<string, AstraResult> = {};
    if (parsed.results && typeof parsed.results === 'object') {
      for (const [id, r] of Object.entries(parsed.results as Record<string, Record<string, unknown>>)) {
        if (!r || typeof r !== 'object' || typeof r.at !== 'number' || typeof r.model !== 'string') continue;
        results[id] = { at: r.at, model: r.model, checked: cleanScores(r.checked), extras: cleanScores(r.extras) };
      }
    }
    return { consent, results, openaiKey: typeof parsed.openaiKey === 'string' ? parsed.openaiKey.trim() : '' };
  } catch { return { consent: 'unset', results: {}, openaiKey: '' }; }
}

/** Last results that fit in storage, so a later key or consent change can still save when the cache has grown too big. */
let lastSavedResults: Record<string, AstraResult> = {};
function persist(state: Pick<AstraState, 'consent' | 'results' | 'openaiKey'>) {
  const write = (results: Record<string, AstraResult>) => localStorage.setItem(STORAGE_KEY, JSON.stringify({ consent: state.consent, results, openaiKey: state.openaiKey }));
  try { write(state.results); lastSavedResults = state.results; return; } catch { /* storage full: keep the key and consent below */ }
  try { write(lastSavedResults); return; } catch { /* still full */ }
  try { write({}); lastSavedResults = {}; } catch { /* private mode */ }
}

const initial = typeof localStorage === 'undefined' ? { consent: 'unset' as const, results: {}, openaiKey: '' } : loadAstraState(localStorage.getItem(STORAGE_KEY));
lastSavedResults = initial.results;

export const useAstraTags = create<AstraState>((set, get) => ({
  ...initial,
  setConsent: (consent) => { set({ consent }); persist(get()); },
  setOpenaiKey: (key) => { set({ openaiKey: key.trim() }); persist(get()); },
  saveResult: (id, result) => {
    let results = { ...get().results, [id]: result };
    const ids = Object.keys(results);
    if (ids.length > MAX_ASTRA_RESULTS) {
      const keep = new Set(ids.sort((a, b) => results[b].at - results[a].at).slice(0, MAX_ASTRA_RESULTS));
      results = Object.fromEntries(Object.entries(results).filter(([k]) => keep.has(k)));
    }
    set({ results }); persist(get());
  },
  clearResults: () => { set({ results: {} }); persist(get()); },
}));
