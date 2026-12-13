import { create } from 'zustand';
import type { ClipShape } from '../audio/clipShape';
import type { StemRole } from '../audio/stemRole';
import type { EdgeKind, FileType } from '../model/types';

export type QualityTier = 0 | 1 | 2 | 3 | 4; // 0 = ultra … 4 = suggest 2D
export type FlatEdgeDetail = 'balanced' | 'all';

export interface CameraPose {
  px: number;
  py: number;
  pz: number;
  tx: number;
  ty: number;
  tz: number;
}

export interface CameraCommand {
  nonce: number; // bump to re-trigger
  kind: 'frameNode' | 'frameSet' | 'fitAll' | 'pose' | 'zoomIn' | 'zoomOut';
  ids?: string[];
  /** Explicit camera position + orbit target; only for kind 'pose' (saved views). */
  pose?: CameraPose;
}

/**
 * Which feature owns the current scene highlight (the shared searchResults
 * channel). Search, insights-highlight, and path mode all dim the scene the
 * same way; tracking the owner lets each panel tell whether its highlight is
 * still the active one instead of clobbering the others silently.
 */
/** `showMe` is the “frame this match set” highlight, now owned by Search. */
export type HighlightOwner = 'search' | 'insights' | 'path' | 'showMe' | 'snapshot' | 'compare';

/** Which compare pane is waiting for a graph click. */
export type ComparePickSide = 'left' | 'right';

/** Insights drawer section to scroll/highlight when the panel opens from a jump link. */
export type InsightsFocus = 'orphans' | 'duplicates' | 'clusters' | 'stale' | null;

export type ToastKind = 'error' | 'warning' | 'info';

/** Optional action button rendered inside a toast (e.g. "Switch to 2D"). */
export interface ToastAction {
  label: string;
  run: () => void;
}

export interface Toast {
  id: number;
  message: string;
  kind: ToastKind;
  action?: ToastAction;
}

export interface LastError {
  message: string;
  stack?: string;
  at: number;
}

export interface GraphFilter {
  fileTypes: FileType[] | null; // null = all
  clusters: number[] | null;
  minDegree: number;
  minEdgeWeight: number; // 0..1 — hide edges below this weight (spec §9 hairball slider)
  /** null = every kind; topic edges still follow the topic-nodes toggle. */
  edgeKinds: EdgeKind[] | null;
  /** Keep documents modified within this many days; null = any age. */
  modifiedWithinDays: number | null;
  /** Clips whose detected tempo falls inside [min, max] BPM; null = any tempo. */
  bpmRange: [number, number] | null;
  /** Clips in this musical key (see keyName); null = any key. */
  musicKey: string | null;
  /** Clips tagged with this character/style label; null = any style. */
  style: string | null;
  /** Clips whose Sounds tags include any of these labels (voice OR synth); null = any sound. */
  sounds: string[] | null;
  /** Only loops or only one-shots (see clipShape); null = both. Optional for snapshots saved before it existed. */
  clipShape?: ClipShape | null;
  /** Clips whose sounds cover this stem (drums, bass, vocals, melody; see stemRole); null = any. */
  stem?: StemRole | null;
}

/**
 * Validates the audio facets from an untrusted source (saved views, collab
 * snapshots). Only keys that are present and valid are returned, so callers
 * can tell "absent" from "explicitly cleared" (null).
 */
export function sanitizeAudioFacets(source: Record<string, unknown>): Partial<Pick<GraphFilter, 'bpmRange' | 'musicKey' | 'style' | 'sounds' | 'clipShape' | 'stem'>> {
  const out: Partial<Pick<GraphFilter, 'bpmRange' | 'musicKey' | 'style' | 'sounds' | 'clipShape' | 'stem'>> = {};
  if (Object.hasOwn(source, 'bpmRange')) {
    const r = source.bpmRange;
    if (r === null) out.bpmRange = null;
    else if (Array.isArray(r) && r.length === 2 && r.every(v => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1000) && r[0] <= r[1]) out.bpmRange = [r[0], r[1]];
  }
  for (const key of ['musicKey', 'style'] as const) {
    if (!Object.hasOwn(source, key)) continue;
    const v = source[key];
    if (v === null) out[key] = null;
    else if (typeof v === 'string' && v.length > 0 && v.length <= 64) out[key] = v;
  }
  if (Object.hasOwn(source, 'sounds')) {
    const v = source.sounds;
    if (v === null) out.sounds = null;
    else if (Array.isArray(v) && v.length > 0 && v.length <= 64 && v.every(x => typeof x === 'string' && x.length > 0 && x.length <= 64)) out.sounds = [...new Set(v as string[])];
  }
  if (Object.hasOwn(source, 'clipShape')) {
    const v = source.clipShape;
    if (v === null) out.clipShape = null;
    else if (v === 'loop' || v === 'one-shot') out.clipShape = v;
  }
  if (Object.hasOwn(source, 'stem')) {
    const v = source.stem;
    if (v === null) out.stem = null;
    else if (v === 'drums' || v === 'bass' || v === 'vocals' || v === 'melody') out.stem = v;
  }
  return out;
}

export const DEFAULT_FILTER: GraphFilter = {
  fileTypes: null,
  clusters: null,
  minDegree: 0,
  minEdgeWeight: 0,
  edgeKinds: null,
  modifiedWithinDays: null,
  bpmRange: null,
  musicKey: null,
  style: null,
  sounds: null,
  clipShape: null,
  stem: null,
};

export interface SnapshotOverlay {
  summary: string;
  addedIds: string[];
  updatedIds: string[];
  removedLabels: string[];
}

/** Passage a search hit or chat citation asked the reader to scroll to. */
export interface ReaderHighlight {
  docId: string;
  text: string;
  passageIndex?: number;
}

/** Passage stashed with a pending camera-then-panel focus. */
export interface FocusPassage {
  /** Zero-based chunk index when the retriever scored a real passage. */
  index?: number;
  /** Snippet used when chunk text is unavailable (imported graphs). */
  text?: string;
}

/** Node the camera is flying to; the side panel opens when this commits. */
export interface PendingFocus {
  id: string;
  passage?: FocusPassage;
}

interface UiState {
  hoveredId: string | null;
  selectedId: string | null;
  /**
   * Camera-first focus in flight. The side panel stays closed until
   * commitPendingFocus() runs (camera arrival / reduced-motion snap).
   */
  pendingFocus: PendingFocus | null;
  /** Matching passage to scroll/highlight in the side-panel reader. */
  readerHighlight: ReaderHighlight | null;
  searchOpen: boolean;
  searchResults: string[] | null; // null = no active highlight (shared channel)
  highlightOwner: HighlightOwner | null; // which feature set searchResults
  filter: GraphFilter;
  snapshotOverlay: SnapshotOverlay | null;
  dims: 2 | 3;
  flatEdgeDetail: FlatEdgeDetail;
  topicNodesEnabled: boolean;
  clusterCollapsed: boolean; // super-node collapse mode (spec §9)
  qualityTier: QualityTier;
  autoQuality: boolean;
  cameraCommand: CameraCommand | null;
  settingsOpen: boolean;
  insightsOpen: boolean;
  /** Section to focus the next time Insights opens; cleared after the panel applies it. */
  insightsFocus: InsightsFocus;
  snapshotsOpen: boolean;
  helpOpen: boolean;
  toasts: Toast[];
  lastError: LastError | null;
  /** "How are these connected?" mode: node clicks pick endpoints instead of selecting. */
  pathMode: boolean;
  /** 0–2 doc ids picked while pathMode is on; PathPanel computes the route at 2. */
  pathEndpoints: string[];
  /** Left document in the compare overlay; set alone while picking the right side. */
  compareLeftId: string | null;
  /** Right document in the compare overlay. */
  compareRightId: string | null;
  /** Graph clicks replace this pane instead of selecting. */
  comparePick: ComparePickSide | null;

  setHovered: (id: string | null) => void;
  setSelected: (id: string | null) => void;
  setPendingFocus: (focus: PendingFocus | null) => void;
  setReaderHighlight: (highlight: ReaderHighlight | null) => void;
  setSearchOpen: (open: boolean) => void;
  setSearchResults: (ids: string[] | null, owner?: HighlightOwner) => void;
  setFilter: (f: Partial<GraphFilter>) => void;
  setSnapshotOverlay: (overlay: SnapshotOverlay | null) => void;
  setDims: (d: 2 | 3) => void;
  setFlatEdgeDetail: (detail: FlatEdgeDetail) => void;
  setTopicNodes: (v: boolean) => void;
  setClusterCollapsed: (v: boolean) => void;
  setQualityTier: (t: QualityTier) => void;
  setAutoQuality: (v: boolean) => void;
  sendCamera: (kind: CameraCommand['kind'], ids?: string[]) => void;
  sendCameraPose: (pose: CameraPose) => void;
  setSettingsOpen: (v: boolean) => void;
  setInsightsOpen: (v: boolean, focus?: InsightsFocus) => void;
  setInsightsFocus: (focus: InsightsFocus) => void;
  setSnapshotsOpen: (v: boolean) => void;
  setHelpOpen: (v: boolean) => void;
  pushToast: (message: string, kind?: ToastKind, action?: ToastAction) => void;
  dismissToast: (id: number) => void;
  setLastError: (error: LastError | null) => void;
  /** Toggling (either way) clears any picked endpoints. Turning path on exits compare. */
  setPathMode: (v: boolean) => void;
  /** Dedupes; a third pick starts a new path from that node. */
  addPathEndpoint: (id: string) => void;
  /** Drop compare panes, pick mode, and a compare-owned scene highlight. */
  clearCompare: () => void;
}

let nextToastId = 1;

/**
 * The 2D/3D choice persists across reloads (the toolbar position precedent) —
 * a user who works flat should not be dropped back into the nebula on every
 * visit. Stored on its own key rather than in settingsStore: it is a view
 * preference toggled from the toolbar, not a SettingsPanel field.
 *
 * Only the dims flag is persisted here. Re-posting it to the layout worker on
 * startup is App's job, so this module stays free of a layoutBridge import.
 */
const DIMS_KEY = 'knowledge-nebula-dims';

function loadDims(): 2 | 3 {
  try {
    if (typeof localStorage === 'undefined') return 3;
    return localStorage.getItem(DIMS_KEY) === '2' ? 2 : 3;
  } catch {
    return 3; // private mode / disabled storage
  }
}

function saveDims(dims: 2 | 3): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(DIMS_KEY, String(dims));
  } catch {
    /* private mode / quota exceeded — the choice simply won't persist */
  }
}

export const useUiStore = create<UiState>((set) => ({
  hoveredId: null,
  selectedId: null,
  pendingFocus: null,
  readerHighlight: null,
  searchOpen: false,
  searchResults: null,
  highlightOwner: null,
  filter: { ...DEFAULT_FILTER },
  snapshotOverlay: null,
  dims: loadDims(),
  flatEdgeDetail: 'balanced',
  topicNodesEnabled: false,
  clusterCollapsed: false,
  qualityTier: 0,
  autoQuality: true,
  cameraCommand: null,
  settingsOpen: false,
  insightsOpen: false,
  insightsFocus: null,
  snapshotsOpen: false,
  helpOpen: false,
  toasts: [],
  lastError: null,
  pathMode: false,
  pathEndpoints: [],
  compareLeftId: null,
  compareRightId: null,
  comparePick: null,

  setHovered: (hoveredId) => set({ hoveredId }),
  setSelected: (selectedId) =>
    set({ selectedId, readerHighlight: null, pendingFocus: null }),
  setPendingFocus: (pendingFocus) => set({ pendingFocus }),
  setReaderHighlight: (readerHighlight) => set({ readerHighlight }),
  setSearchOpen: (searchOpen) => set({ searchOpen }),
  setSearchResults: (searchResults, owner) =>
    set({ searchResults, highlightOwner: searchResults ? (owner ?? null) : null }),
  setFilter: (f) => set((s) => ({ filter: { ...s.filter, ...f } })),
  setSnapshotOverlay: (snapshotOverlay) => set({ snapshotOverlay }),
  setDims: (dims) => set({ dims }),
  setFlatEdgeDetail: (flatEdgeDetail) => set({ flatEdgeDetail }),
  setTopicNodes: (topicNodesEnabled) => set({ topicNodesEnabled }),
  setClusterCollapsed: (clusterCollapsed) => set({ clusterCollapsed }),
  setQualityTier: (qualityTier) => set({ qualityTier }),
  setAutoQuality: (autoQuality) => set({ autoQuality }),
  sendCamera: (kind, ids) =>
    set((s) => ({
      cameraCommand: { nonce: (s.cameraCommand?.nonce ?? 0) + 1, kind, ids },
    })),
  sendCameraPose: (pose) =>
    set((s) => ({
      cameraCommand: { nonce: (s.cameraCommand?.nonce ?? 0) + 1, kind: 'pose', pose },
    })),
  setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
  setInsightsOpen: (insightsOpen, focus) =>
    set({
      insightsOpen,
      insightsFocus: insightsOpen ? (focus ?? null) : null,
    }),
  setInsightsFocus: (insightsFocus) => set({ insightsFocus }),
  setSnapshotsOpen: (snapshotsOpen) => set({ snapshotsOpen }),
  setHelpOpen: (helpOpen) => set({ helpOpen }),
  pushToast: (message, kind = 'error', action) =>
    set((s) => ({ toasts: [...s.toasts, { id: nextToastId++, message, kind, action }] })),
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
  setLastError: (lastError) => set({ lastError }),
  setPathMode: (pathMode) =>
    set((s) => ({
      pathMode,
      pathEndpoints: [],
      ...(pathMode
        ? {
            compareLeftId: null,
            compareRightId: null,
            comparePick: null,
            ...(s.highlightOwner === 'compare' ? { searchResults: null, highlightOwner: null } : {}),
          }
        : {}),
    })),
  addPathEndpoint: (id) =>
    set((s) => {
      if (s.pathEndpoints.includes(id)) return s;
      if (s.pathEndpoints.length >= 2) return { pathEndpoints: [id] };
      return { pathEndpoints: [...s.pathEndpoints, id] };
    }),
  clearCompare: () =>
    set((s) => ({
      compareLeftId: null,
      compareRightId: null,
      comparePick: null,
      ...(s.highlightOwner === 'compare' ? { searchResults: null, highlightOwner: null } : {}),
    })),
}));

// Persisting from the subscriber rather than from setDims means every route
// into the flag — toolbar, the AutoQuality "Switch to 2D" toast, saved views,
// and a collab peer's view — is remembered, with no call-site changes. Last
// write wins, which is the same precedence those callers already have.
useUiStore.subscribe((s, prev) => {
  if (s.dims !== prev.dims) saveDims(s.dims);
});
