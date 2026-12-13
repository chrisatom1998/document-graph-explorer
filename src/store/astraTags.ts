/**
 * Astra (OpenAI gpt-6.3-astra) sound tags, kept on this device only, keyed by DocNode.id (path and content).
 * consent: the one-time choice to send audio. 'unset' asks; 'on' tags eligible clips automatically when signed in
 * to the site's Astra server and the app is online; 'off' keeps the local tagger alone.
 */
import { create } from 'zustand';
import { validAstraCatalog } from '../ai/astraCatalog';
import { validAstraPrimary } from '../ai/astraPrimary';
import { astraSession, type AstraSession, type AstraVerdict } from '../ai/astraTagCheck';
import { publishPrimaryAstra } from '../audio/activeAstra';
import { isAstraEligible, type AstraMode } from '../audio/astraEligibility';
import type { MusicAnalysis } from '../audio/musicTypes';
import type { DocNode } from '../model/types';
import { useGraphStore } from './graphStore';
import { useUiStore } from './uiStore';

export type AstraConsent = 'unset' | 'on' | 'off';
export type { AstraMode };
export interface AstraResult extends AstraVerdict {
  at: number; model: string; audioFingerprint?: string;
  /** Keep the two audio-only prompts distinct, even if both answer []. */
  primary?: string[];
  catalog?: string[];
  /** Retain the cache slot for a corrupt response so it is never silently billed again. */
  invalid?: true;
  /** The POST may have been billed even if the tab closed before the response. */
  attempted?: true;
}

const STORAGE_KEY = 'dge:astra-tags:v1';
export const ASTRA_STORAGE_WARNING = 'Astra stopped because the browser could not save its settings or answers. Allow browser storage or free up space before turning it on again.';
/** Evict inactive files first, so an automatic run cannot evict its own progress. */
export const MAX_ASTRA_RESULTS = 5000;

// Both direct prompts depend only on the audio. A renamed or copied file
// can reuse an answer from its own method, including an empty one. An assisted verdict can
// depend on the old filename and reviews, so never share it across IDs.
type Results = Record<string, AstraResult>;
const directIndexes = new WeakMap<Results, Map<string, string>>();
export function directFingerprint(mode: AstraMode, audio?: MusicAnalysis) {
  const hash = audio?.recognition?.audioFingerprint;
  return mode !== 'review' && hash && /^[a-f0-9]{64}$/.test(hash) ? hash : undefined;
}

export function astraSlot(results: Results, mode: AstraMode, id: string, audio?: MusicAnalysis, display = false) {
  // Even stale slots are protected against automatic rebilling. Prefer an
  // existing answer from the requested method when a copy has both.
  const own = Object.hasOwn(results, id) ? id : undefined;
  const hash = directFingerprint(mode, audio);
  if (!hash || (own && (!display || results[own].invalid || Object.hasOwn(results[own], mode)))) return own;
  let index = directIndexes.get(results);
  if (!index) {
    index = new Map();
    for (const [key, row] of Object.entries(results)) {
      const fingerprint = row.audioFingerprint;
      if (!fingerprint || (!row.attempted && (row.invalid ||
        (!validAstraPrimary(row.primary) && !validAstraCatalog(row.catalog))))) continue;
      // Any attempted or completed direct request protects against another
      // charge. Only valid results may also serve as a display answer.
      if (!index.has(fingerprint)) index.set(fingerprint, key);
      if (!row.attempted) {
        const scope = (row.catalog ? 'catalog:' : 'primary:') + fingerprint;
        const old = index.get(scope);
        if (!old || results[old].at < row.at) index.set(scope, key);
      }
    }
    directIndexes.set(results, index);
  }
  return index.get(mode + ':' + hash) ?? own ?? index.get(hash);
}

/** Older answers rely on the node id. New answers also bind to the analyzed audio. */
export function astraResultFor(results: Record<string, AstraResult>, id: string, audio?: MusicAnalysis) {
  const result = Object.hasOwn(results, id) ? results[id] : undefined;
  if (result?.invalid) return undefined;
  return result?.audioFingerprint && result.audioFingerprint !== audio?.recognition?.audioFingerprint ? undefined : result;
}

type SavedAstraState = Pick<AstraState, 'consent' | 'mode' | 'localShort' | 'allLabels' | 'results'>;

// A display preference only. Reuse the same paid answer, and keep selector
// identity stable between renders until either the answer or preference changes.
export type ActiveAstraResult = AstraResult & { allLabels?: true };
const completeViews = new WeakMap<AstraResult, ActiveAstraResult>();

/** A saved answer only overrides local tags for its own mode and audio. */
export function activeAstraResult(state: SavedAstraState, id: string, audio: MusicAnalysis): ActiveAstraResult | undefined {
  if (state.consent !== 'on' || audio.stage === 'preview' ||
      !isAstraEligible(audio.durationSeconds, state.mode, state.localShort)) return undefined;
  const slot = astraSlot(state.results, state.mode, id, audio, true);
  const result = slot && astraResultFor(state.results, slot, audio);
  if (!result) return undefined;
  if (Object.hasOwn(result, 'catalog')) {
    return state.mode === 'catalog' && !Object.hasOwn(result, 'primary') && validAstraCatalog(result.catalog)
      ? result : undefined;
  }
  if (!Object.hasOwn(result, 'primary')) return state.mode === 'review' ? result : undefined;
  if (state.mode !== 'primary' || !validAstraPrimary(result.primary)) return undefined;
  if (!state.allLabels) return result;
  let view = completeViews.get(result);
  if (!view) { view = { ...result, allLabels: true }; completeViews.set(result, view); }
  return view;
}

/** Reserve a slot for every cached file in this library, even if its method or audio changed.
 * Dropping a stale slot would put that file back on the paid queue. */
export function astraPending(nodes: readonly DocNode[], { mode, localShort, results }: Pick<SavedAstraState, 'mode' | 'localShort' | 'results'>,
  failed?: ReadonlySet<string>) {
  const reserved = new Set<string>();
  const queued = new Set<string>();
  const pending = nodes.filter(node => {
    if (!node.audio || node.fileType !== 'audio') return false;
    const slot = astraSlot(results, mode, node.id, node.audio);
    if (slot) { reserved.add(slot); return false; }
    if (node.audio.stage === 'preview' || !isAstraEligible(node.audio.durationSeconds, mode, localShort) ||
      failed?.has(JSON.stringify([node.id, node.audio.recognition?.audioFingerprint]))) return false;
    const hash = directFingerprint(mode, node.audio);
    if (hash && queued.has(hash)) return false;
    if (hash) queued.add(hash);
    return true;
  });
  const remaining = MAX_ASTRA_RESULTS - reserved.size;
  return { queue: pending.slice(0, Math.max(0, remaining)), limited: pending.length > remaining };
}

function bounded(results: Results, mode: AstraMode, newest?: string) {
  const ids = Object.keys(results);
  if (ids.length <= MAX_ASTRA_RESULTS) return results;
  const active = new Set(useGraphStore.getState().nodes.filter(n => n.audio)
    .map(n => astraSlot(results, mode, n.id, n.audio)));
  ids.sort((a, b) => Number(b === newest) - Number(a === newest) ||
    Number(active.has(b)) - Number(active.has(a)) || results[b].at - results[a].at);
  return Object.fromEntries(ids.slice(0, MAX_ASTRA_RESULTS).map(id => [id, results[id]]));
}

interface AstraState {
  /** Transient only. Never persist account information or keys here. */
  session: AstraSession | null;
  sessionDay: number;
  setSession: (session: AstraSession) => void;
  refreshSession: () => Promise<void>;
  cancelReservation: (id: string, slot: AstraResult) => void;
  consent: AstraConsent;
  mode: AstraMode;
  localShort: boolean;
  allLabels: boolean;
  results: Record<string, AstraResult>;
  storageIssue: boolean;
  setConsent: (consent: AstraConsent) => void;
  setMode: (mode: AstraMode) => void;
  setLocalShort: (localShort: boolean) => void;
  setAllLabels: (allLabels: boolean) => void;
  saveResult: (id: string, result: AstraResult) => void;
  clearResults: () => void;
}

const clamp = (v: unknown) => typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : undefined;
function cleanScores(raw: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) for (const [k, v] of Object.entries(raw)) { const p = clamp(v); if (p !== undefined) out[k] = p; }
  return out;
}

export function loadAstraState(raw: string | null): SavedAstraState {
  try {
    const parsed = JSON.parse(raw ?? '{}') as Record<string, unknown>;
    // Unknown settings must never broaden what the user allowed us to send.
    const unknownScope = (parsed.mode !== undefined && parsed.mode !== 'primary' && parsed.mode !== 'catalog' && parsed.mode !== 'review') ||
      (parsed.localShort !== undefined && typeof parsed.localShort !== 'boolean');
    const consent: AstraConsent = parsed.consent === 'on' ? (unknownScope ? 'off' : 'on') :
      parsed.consent === 'off' || parsed.consent === 0 ? 'off' : 'unset';
    // A legacy 'on' authorized assisted review only. Preserve that scope on upgrades.
    const mode = parsed.mode === 'primary' || parsed.mode === 'catalog' || parsed.mode === 'review' ? parsed.mode
      : consent === 'on' ? 'review' : 'primary';
    const results: Record<string, AstraResult> = Object.create(null);
    if (parsed.results && typeof parsed.results === 'object') {
      for (const [id, r] of Object.entries(parsed.results as Record<string, Record<string, unknown>>)) {
        if (!r || typeof r !== 'object' || typeof r.at !== 'number' || typeof r.model !== 'string') continue;
        const meta = { at: r.at, model: r.model,
          ...(typeof r.audioFingerprint === 'string' && r.audioFingerprint ? { audioFingerprint: r.audioFingerprint } : {}) };
        if (r.attempted) {
          results[id] = { ...meta, checked: {}, extras: {}, invalid: true, attempted: true };
        } else if (Object.hasOwn(r, 'catalog')) {
          results[id] = { ...meta, checked: {}, extras: {},
            ...(!r.invalid && !Object.hasOwn(r, 'primary') && validAstraCatalog(r.catalog)
              ? { catalog: r.catalog } : { invalid: true as const }) };
        } else if (r.invalid || Object.hasOwn(r, 'primary')) {
          results[id] = { ...meta, checked: {}, extras: {},
            ...(!r.invalid && validAstraPrimary(r.primary) ? { primary: r.primary } : { invalid: true as const }) };
        } else results[id] = { ...meta, checked: cleanScores(r.checked), extras: cleanScores(r.extras) };
      }
    }
    return { consent, mode, localShort: parsed.localShort === true, allLabels: parsed.allLabels === true, results: bounded(results, mode) };
  } catch { return { consent: 'unset', mode: 'primary', localShort: false, allLabels: false, results: {} }; }
}

function storedAstra() {
  try { return localStorage.getItem(STORAGE_KEY); }
  catch { return undefined; }
}

// Storage events may arrive after a decoder or request finishes. Recheck the
// stored value at both boundaries. Another tab can restrict this session but
// cannot opt it in or authorize a different method on its behalf.
let lastStored = storedAstra();
let saved = loadAstraState(lastStored ?? null);
const storageFailure = { consent: 'off' as const, storageIssue: true };
export function refreshAstraStorage() {
  const raw = storedAstra();
  if (raw === undefined) {
    if (useAstraTags.getState().consent === 'on') useAstraTags.setState(storageFailure);
    return;
  }
  if (raw === lastStored) return;
  lastStored = raw;
  saved = loadAstraState(raw);
  const state = useAstraTags.getState();
  const revoked = saved.consent !== 'on' || saved.mode !== state.mode;
  useAstraTags.setState({
    consent: state.consent === 'on' && revoked ? 'off' : state.consent,
    localShort: state.localShort || (saved.mode !== 'review' && saved.localShort),
    allLabels: saved.allLabels,
    results: saved.results,
  });
}

function persist({ consent, mode, localShort, allLabels, results }: SavedAstraState): boolean {
  try {
    const next = { consent, mode, localShort, allLabels, results };
    const raw = JSON.stringify(next);
    localStorage.setItem(STORAGE_KEY, raw);
    lastStored = raw;
    saved = next;
    return true;
  }
  catch {
    // A quota failure must not reload stale consent and charge again for missing
    // answers. Preserve the last saved answers. 0 takes less space than "on",
    // so opting out still fits even when changing "on" to "off" would fail.
    try {
      const previous = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
      if (previous?.consent === 'on') {
        const raw = JSON.stringify({ ...previous, consent: 0 });
        localStorage.setItem(STORAGE_KEY, raw);
        lastStored = raw;
        saved = loadAstraState(raw);
      }
    } catch { /* Storage access itself is unavailable. */ }
    return false;
  }
}

/** Never publish a new grant to the queue until it is durable. */
function preferences(state: SavedAstraState, change: Partial<SavedAstraState>) {
  return persist({ ...state, ...change }) ? { ...change, storageIssue: false } : { ...change, ...storageFailure };
}

/** A replacement session cookie can bill a different account in every tab.
 * Inspect the saved permission too. A tab never adopts another tab's grant. */
export function revokeAstraGrant() {
  refreshAstraStorage();
  const state = useAstraTags.getState();
  if (storedAstra() === undefined) {
    useAstraTags.setState(storageFailure);
  } else if (state.consent === 'on' || saved.consent === 'on') {
    useAstraTags.setState(preferences(saved, { consent: 'off' }));
  }
  if (useAstraTags.getState().storageIssue) throw Error(ASTRA_STORAGE_WARNING);
}

let sessionRequest: Promise<void> | undefined;
export const useAstraTags = create<AstraState>((set, get) => ({
  ...saved,
  session: null,
  sessionDay: Math.floor(Date.now() / 86400000),
  setSession: (session) => set({ session, sessionDay: Math.floor(Date.now() / 86400000) }),
  refreshSession: () => {
    // Concurrent views share a status check. A late GET cannot undo a newer
    // sign-in, sign-out, or paid request that already updated the counter.
    const initial = get().session;
    sessionRequest ??= astraSession().then(session => {
      if (get().session === initial) get().setSession(session);
    }).finally(() => { sessionRequest = undefined; });
    return sessionRequest;
  },
  storageIssue: false,
  cancelReservation: (id, slot) => {
    // Only release an unbilled attempt, and never another tab's completed answer.
    refreshAstraStorage();
    const live = get().results[id];
    if (!live?.attempted || live.at !== slot.at || live.audioFingerprint !== slot.audioFingerprint) return;
    const results = { ...get().results };
    delete results[id];
    set(persist({ ...saved, results }) ? { results } : storageFailure);
  },
  setConsent: (consent) => { refreshAstraStorage(); set(preferences(get(), { consent })); },
  setMode: (mode) => {
    refreshAstraStorage();
    const state = get();
    if (state.mode === mode) return;
    // Review can send tag hints and excerpts of longer recordings. Ask again before changing scope.
    set(preferences(state, { mode, consent: state.consent === 'on' ? 'off' : state.consent }));
  },
  setLocalShort: (localShort) => {
    refreshAstraStorage();
    const state = get();
    if (state.localShort === localShort) return;
    const expandsScope = !localShort && state.mode !== 'review' && state.consent === 'on';
    set(preferences(state, { localShort, ...(expandsScope ? { consent: 'off' } : {}) }));
  },
  setAllLabels: (allLabels) => {
    refreshAstraStorage();
    // Never change the permission from another tab for a display-only edit.
    set(persist({ ...saved, allLabels }) ? { allLabels, storageIssue: false } : storageFailure);
  },
  saveResult: (id, result) => {
    refreshAstraStorage();
    if (get().results[id] === result) return;
    const results = bounded({ ...get().results, [id]: result }, get().mode, id);
    // A late reply may update the cache, never the persisted permission.
    if (!persist({ ...saved, results })) {
      // A failed reservation means no request was sent. Keep a paid answer
      // in memory, with its earlier reservation still protecting it on disk.
      set(result.attempted ? storageFailure : { ...storageFailure, results });
      return;
    }
    set({ results });
  },
  clearResults: () => {
    refreshAstraStorage();
    // Erasing the paid cache must not send every file again, including in other tabs.
    const consent = get().consent === 'unset' && saved.consent === 'unset' ? 'unset' : 'off';
    set(preferences(get(), { results: {}, consent }));
  },
}));

if (typeof window !== 'undefined') window.addEventListener('storage', event => {
  if (event.key === STORAGE_KEY || event.key === null) refreshAstraStorage();
});

// Review answers belong to the inspector only. Publish primary answers before
// invalidating filters, so every subscriber sees the same display snapshot.
function syncPrimaryAstra(state: AstraState, previous?: AstraState) {
  const active = state.consent === 'on' && state.mode === 'primary';
  const wasActive = previous?.consent === 'on' && previous.mode === 'primary';
  if (active === wasActive && (!active ||
      (state.results === previous?.results && state.localShort === previous.localShort && state.allLabels === previous.allLabels))) return;
  publishPrimaryAstra(active ? (id, audio) => activeAstraResult(state, id, audio) : undefined);
  useUiStore.getState().setFilter({});
}
syncPrimaryAstra(useAstraTags.getState());
useAstraTags.subscribe(syncPrimaryAstra);
