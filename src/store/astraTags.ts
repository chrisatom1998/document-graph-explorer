/**
 * Astra (OpenAI gpt-6.3-astra) sound tags, kept on this device only, keyed by DocNode.id (the file's content hash).
 * consent: the one-time choice to send audio. 'unset' asks; 'on' tags every analysed clip automatically when an
 * OpenRouter key is set and the app is online; 'off' keeps the local tagger alone.
 */
import { create } from 'zustand';
import type { AstraVerdict } from '../ai/astraTagCheck';
import type { MusicAnalysis } from '../audio/musicTypes';
import { useGraphStore } from './graphStore';

export type AstraConsent = 'unset' | 'on' | 'off';
export interface AstraResult extends AstraVerdict { at: number; model: string; audioFingerprint?: string }

const STORAGE_KEY = 'dge:astra-tags:v1';
/** Evict inactive files first, so an automatic run cannot evict its own progress. */
export const MAX_ASTRA_RESULTS = 5000;

/** Older answers rely on the content-based node id. New answers also bind to the analyzed audio. */
export function astraResultFor(results: Record<string, AstraResult>, id: string, audio?: MusicAnalysis) {
  const result = Object.hasOwn(results, id) ? results[id] : undefined;
  return result?.audioFingerprint && result.audioFingerprint !== audio?.recognition?.audioFingerprint ? undefined : result;
}

function bounded(results: Record<string, AstraResult>, newest?: string) {
  const ids = Object.keys(results);
  if (ids.length <= MAX_ASTRA_RESULTS) return results;
  const active = new Set(useGraphStore.getState().nodes.filter(n => n.audio && astraResultFor(results, n.id, n.audio)).map(n => n.id));
  ids.sort((a, b) => Number(b === newest) - Number(a === newest) ||
    Number(active.has(b)) - Number(active.has(a)) || results[b].at - results[a].at);
  return Object.fromEntries(ids.slice(0, MAX_ASTRA_RESULTS).map(id => [id, results[id]]));
}

interface AstraState {
  consent: AstraConsent;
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

export function loadAstraState(raw: string | null): Pick<AstraState, 'consent' | 'results'> {
  try {
    const parsed = JSON.parse(raw ?? '{}') as { consent?: unknown; results?: unknown };
    const consent: AstraConsent = parsed.consent === 'on' ? 'on' :
      parsed.consent === 'off' || parsed.consent === 0 ? 'off' : 'unset';
    const results: Record<string, AstraResult> = Object.create(null);
    if (parsed.results && typeof parsed.results === 'object') {
      for (const [id, r] of Object.entries(parsed.results as Record<string, Record<string, unknown>>)) {
        if (!r || typeof r !== 'object' || typeof r.at !== 'number' || typeof r.model !== 'string') continue;
        results[id] = { at: r.at, model: r.model, checked: cleanScores(r.checked), extras: cleanScores(r.extras),
          ...(typeof r.audioFingerprint === 'string' && r.audioFingerprint ? { audioFingerprint: r.audioFingerprint } : {}) };
      }
    }
    return { consent, results: bounded(results) };
  } catch { return { consent: 'unset', results: {} }; }
}

function persist(state: Pick<AstraState, 'consent' | 'results'>) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ consent: state.consent, results: state.results })); }
  catch {
    // A quota failure must not reload stale consent and charge again for missing
    // answers. Preserve the last saved answers. 0 takes less space than "on",
    // so opting out still fits even when changing "on" to "off" would fail.
    try {
      const previous = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
      if (previous?.consent === 'on') localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...previous, consent: 0 }));
    } catch { /* Storage access itself is unavailable. */ }
  }
}

const initial = (() => {
  try { return loadAstraState(localStorage.getItem(STORAGE_KEY)); }
  catch { return loadAstraState(null); }
})();

export const useAstraTags = create<AstraState>((set, get) => ({
  ...initial,
  setConsent: (consent) => { set({ consent }); persist(get()); },
  saveResult: (id, result) => {
    if (get().results[id] === result) return;
    const results = bounded({ ...get().results, [id]: result }, id);
    set({ results }); persist(get());
  },
  clearResults: () => { set({ results: {} }); persist(get()); },
}));
