import { useEffect, useMemo, useState } from 'react';
import type { EdgeKind, FileType } from '../../model/types';
import { useSettingsStore } from '../../store/settingsStore';
import { useGraphStore } from '../../store/graphStore';
import { DEFAULT_FILTER, useUiStore } from '../../store/uiStore';
import { isFilterActive } from '../../scene/emphasis';
import { matchesKeyName, resolveTempoKey } from '../../audio/resolvedTempoKey';
import { styleTags } from '../../audio/styleTags';
import { nodeSoundFilterKeys, soundFilterKey } from '../../audio/soundFilterTags';
import { soundLabelText } from '../../audio/djTags';
import { clipShape, type ClipShape } from '../../audio/clipShape';
import { nodeStemRoles, STEM_ROLES, type StemRole } from '../../audio/stemRole';
import { openFilePicker } from '../../ingest/DropZone';
import { openFolderPicker } from '../../ingest/folderPicker';
import { lazy, Suspense } from 'react';

// The classic panel still owns cluster, connection-count, edge-weight and
// recency filtering, which the Resonance facets above do not cover.
const FilterBar = lazy(() => import('../FilterBar'));
import { IconFolderPlus, IconFunnel } from '../icons';

const COLLAPSED_KEY = 'resonance-sidebar-collapsed';
function loadCollapsed(): boolean {
  try { return localStorage.getItem(COLLAPSED_KEY) === '1'; } catch { return false; }
}

const SIMILARITY: { kind: EdgeKind; label: string }[] = [
  { kind: 'instrument', label: 'Instruments' },
  { kind: 'sound', label: 'Sound properties' },
  { kind: 'similar', label: 'Sounds alike' },
  { kind: 'tempo', label: 'Tempo' },
  { kind: 'key', label: 'Key' },
  { kind: 'version', label: 'Versions' },
  { kind: 'genre', label: 'Same genre' },
  { kind: 'title', label: 'Shared title' },
  { kind: 'semantic', label: 'Similar meaning' },
  { kind: 'keyword', label: 'Keywords' },
  { kind: 'entity', label: 'Names and places' },
  { kind: 'reference', label: 'Links' },
];

/** Sounds listed before "Show all". */
const SOUNDS_SHOWN = 8;
const LAST_KIND_HELP = 'At least one link type stays on';
const LAST_KIND_HELP_ID = 'rs-similarity-last-kind-help';

const TYPE_LABEL: Partial<Record<FileType, string>> = { audio: 'Audio', pdf: 'PDF', md: 'Markdown', txt: 'Text', html: 'HTML', docx: 'Word', pptx: 'Slides', xlsx: 'Sheets', code: 'Code' };

/** Left column: import, project count and the Resonance filter stack. */
export default function ResonanceFilters({ floating = false }: { floating?: boolean }) {
  const nodes = useGraphStore(s => s.nodes);
  const edges = useGraphStore(s => s.edges);
  const filter = useUiStore(s => s.filter);
  const setFilter = useUiStore(s => s.setFilter);
  const [similarityOpen, setSimilarityOpen] = useState(true);
  const [allSounds, setAllSounds] = useState(false);
  const [collapsed, setCollapsed] = useState(() => !floating && loadCollapsed());
  // Narrow screens show only an action row; this opens the full filter list over the graph.
  const [narrowOpen, setNarrowOpen] = useState(false);
  useEffect(() => {
    if (floating) return;
    try { localStorage.setItem(COLLAPSED_KEY, collapsed ? '1' : '0'); } catch { /* The choice just won't persist. */ }
    // The column width lives on .app-root so fixed overlays outside the grid follow it too.
    document.querySelector('.app-root')?.classList.toggle('rs-side-collapsed', collapsed);
    return () => document.querySelector('.app-root')?.classList.remove('rs-side-collapsed');
  }, [collapsed, floating]);

  useEffect(() => {
    if (!floating || !narrowOpen) return;
    function dismiss(event: PointerEvent | KeyboardEvent) {
      if (event instanceof KeyboardEvent) {
        if (event.key !== 'Escape') return;
        event.stopPropagation();
        document.querySelector<HTMLElement>('.ob-root .rs-narrow-filters')?.focus();
      } else if (event.target instanceof Element && event.target.closest('.rs-sidebar')) return;
      setNarrowOpen(false);
    }
    document.addEventListener('keydown', dismiss, true);
    document.addEventListener('pointerdown', dismiss);
    return () => {
      document.removeEventListener('keydown', dismiss, true);
      document.removeEventListener('pointerdown', dismiss);
    };
  }, [floating, narrowOpen]);

  const showHidden = useSettingsStore(s => s.showHiddenSoundTags);
  // Both sound and part counts depend on the external hidden-tag setting read by the audio modules.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const docs = useMemo(() => nodes.filter(n => n.kind === 'document'), [nodes, showHidden]);
  const audioCount = docs.filter(n => n.fileType === 'audio').length;
  const audio = audioCount > 0;
  // A saved view, or removing the last clip, can leave an audio facet active in a
  // document-only library. Keep its value and a way to clear it on screen, or the
  // remaining files fail the audio facets with nothing to show why.
  const audioFilterActive = filter.bpmRange !== null || filter.musicKey !== null
    || filter.style !== null || !!filter.sounds?.length || !!filter.reliableSounds || !!filter.clipShape || !!filter.stem;
  const kindsPresent = useMemo(() => new Set(edges.map(e => e.kind)), [edges]);
  const similarity = SIMILARITY.filter(s => kindsPresent.has(s.kind));
  const tempoKeys = useMemo(() => docs.filter(n => n.fileType === 'audio').map(resolveTempoKey), [docs]);
  const bpms = useMemo(() => tempoKeys.flatMap(({ tempo }) => tempo ? [Math.round(tempo.bpm)] : []), [tempoKeys]);
  const bpmMin = bpms.length ? Math.min(...bpms) : 60;
  const bpmMax = bpms.length ? Math.max(...bpms) : 180;
  const keys = useMemo(() => [...new Set(tempoKeys.flatMap(({ keyLabel }) => keyLabel ? [keyLabel] : []))].sort(), [tempoKeys]);
  const selectedKey = filter.musicKey;
  const keyValue = selectedKey === null ? '' : keys.find(label => label === selectedKey)
    ?? tempoKeys.find(({ key }) => matchesKeyName(key, selectedKey))?.keyLabel ?? selectedKey;
  const shapeCounts = useMemo(() => {
    const counts: Record<ClipShape, number> = { loop: 0, 'one-shot': 0 };
    for (const n of docs) { const shape = clipShape(n); if (shape) counts[shape]++; }
    return counts;
  }, [docs]);
  const stemCounts = useMemo(() => {
    const counts: Record<StemRole, number> = { drums: 0, bass: 0, vocals: 0, melody: 0 };
    for (const n of docs) for (const role of nodeStemRoles(n, filter.reliableSounds)) counts[role]++;
    return counts;
  }, [docs, filter.reliableSounds]);
  const styles = useMemo(() => [...new Set(docs.flatMap(n => styleTags(n.audio)))].sort(), [docs]);
  // File types present, most common first; a type kept by a saved view but absent from the corpus still lists so it can be unticked.
  const typeCounts = useMemo(() => {
    const counts = new Map<FileType, number>();
    for (const n of docs) counts.set(n.fileType, (counts.get(n.fileType) ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1]);
  }, [docs]);
  const pickedTypes = filter.fileTypes ?? [];
  const typeRows = [...typeCounts, ...pickedTypes.filter(t => !typeCounts.some(([ft]) => ft === t)).map(t => [t, 0] as [FileType, number])];
  const toggleType = (type: FileType) => {
    const next = pickedTypes.includes(type) ? pickedTypes.filter(t => t !== type) : [...pickedTypes, type];
    setFilter({ fileTypes: next.length ? next : null });
  };
  // Use the same confidence policy as graph matching, including the hidden-tags preference.
  const soundCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const n of docs) for (const tag of nodeSoundFilterKeys(n, filter.reliableSounds)) counts.set(tag, (counts.get(tag) ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [docs, filter.reliableSounds]);
  const storedPicks = filter.sounds ?? [];
  // A saved alias keeps its original spelling and remains removable even when both spellings were picked.
  const pickedSounds = new Map(storedPicks.map(label => [soundFilterKey(label), label]));
  // Picked sounds stay visible even outside the short list, or at zero clips after a
  // rejection or removal, so they can always be unticked.
  const soundRows = [...soundCounts];
  for (const tag of pickedSounds.keys()) {
    if (!soundCounts.some(([t]) => t === tag)) soundRows.push([tag, 0]);
  }
  const listedSounds = allSounds ? soundRows : soundRows.filter(([tag], i) => i < SOUNDS_SHOWN || pickedSounds.has(tag));
  const toggleSound = (tag: string) => {
    const next = pickedSounds.has(tag) ? storedPicks.filter(t => soundFilterKey(t) !== tag) : [...storedPicks, tag];
    setFilter({ sounds: next.length ? next : null });
  };

  // edgeKinds: null means every kind shows, so every present kind reads as ticked.
  // Unticking one keeps the rest (an explicit array of the other present kinds);
  // once every present kind is ticked again the filter normalizes back to null,
  // so saved views and persisted filters keep their meaning either way.
  const checked = (kind: EdgeKind) => filter.edgeKinds === null ? kindsPresent.has(kind) : filter.edgeKinds.includes(kind);
  // The last ticked kind stays locked: an empty list reads as "no filter" downstream,
  // which would show every link under a row of unticked boxes.
  const lastTicked = (kind: EdgeKind) => checked(kind) && similarity.filter(s => checked(s.kind)).length === 1;
  const toggleKind = (kind: EdgeKind) => {
    // The listed kinds only: topic links keep their own visibility toggle.
    const all = similarity.map(s => s.kind);
    const current = filter.edgeKinds ?? all;
    const next = current.includes(kind) ? current.filter(k => k !== kind) : [...current, kind];
    setFilter({ edgeKinds: all.every(k => next.includes(k)) ? null : next });
  };
  const range = filter.bpmRange ?? [bpmMin, bpmMax];
  const setRange = (lo: number, hi: number) => {
    const next: [number, number] = [Math.min(lo, hi), Math.max(lo, hi)];
    setFilter({ bpmRange: next[0] <= bpmMin && next[1] >= bpmMax ? null : next });
  };

  return (
    <aside className={`rs-sidebar${collapsed ? ' is-collapsed' : ''}${narrowOpen ? ' is-narrow-open' : ''}`} aria-label="Filters">
      <button type="button" className="rs-narrow-filters" aria-label={narrowOpen ? "Done" : "Filters"} aria-expanded={narrowOpen} onClick={() => setNarrowOpen(v => !v)}>
        <IconFunnel /><span>{narrowOpen ? 'Done' : 'Filters'}</span>{isFilterActive(filter) && <i aria-label="filters on" />}
      </button>
      <button type="button" className="rs-collapse" aria-expanded={!collapsed} aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} onClick={() => setCollapsed(v => !v)}>
        <svg viewBox="0 0 16 16" aria-hidden="true"><rect x="1.5" y="2.5" width="13" height="11" rx="2" /><path d="M6 2.5v11" /><path d={collapsed ? 'M9 6.5l1.8 1.5L9 9.5' : 'M11 6.5L9.2 8l1.8 1.5'} /></svg>
      </button>
      <button type="button" className="rs-import" onClick={openFilePicker} title={collapsed ? 'Import' : undefined}>
        <span className="rs-import__plus" aria-hidden="true">+</span>
        <span><strong>Import</strong><small>{audio || docs.length === 0 ? 'Clips, folders, or drag and drop' : 'Files, folders, or drag and drop'}</small></span>
      </button>
      <button type="button" className="rs-import rs-import--secondary rs-import--folder" onClick={openFolderPicker} title={collapsed ? 'Import a folder' : undefined}>
        <span className="rs-import__plus rs-import__icon" aria-hidden="true"><IconFolderPlus /></span>
        <span><strong>Import a folder</strong></span>
      </button>
      {collapsed && (
        <button type="button" className="rs-rail-filters" aria-label={`Show filters${isFilterActive(filter) ? ' (filters on)' : ''}`} title="Filters" onClick={() => setCollapsed(false)}>
          <IconFunnel />{isFilterActive(filter) && <i aria-hidden="true" />}
        </button>
      )}
      <p className="rs-count">{docs.length} {audio || docs.length === 0 ? 'clips' : 'files'} in project</p>

      <div className="rs-filters-head">
        <h2>Filters</h2>
        <button type="button" disabled={!isFilterActive(filter)} onClick={() => setFilter(DEFAULT_FILTER)}>Clear all</button>
      </div>

      <section className="rs-group">
        <button type="button" className="rs-group__head" aria-expanded={similarityOpen} onClick={() => setSimilarityOpen(v => !v)}>
          Similarity type <span aria-hidden="true">{similarityOpen ? '⌃' : '⌄'}</span>
        </button>
        {similarityOpen && (
          <ul className="rs-checks">
            {(similarity.length ? similarity : audio ? SIMILARITY.slice(0, 5) : SIMILARITY.slice(-4)).map(({ kind, label }) => (
              <li key={kind}>
                <label title={lastTicked(kind) ? LAST_KIND_HELP : undefined}>
                  <input type="checkbox" checked={checked(kind)} onChange={() => toggleKind(kind)} disabled={!kindsPresent.has(kind) || lastTicked(kind)} aria-describedby={lastTicked(kind) ? LAST_KIND_HELP_ID : undefined} />
                  <span className="rs-check" aria-hidden="true" />
                  {label}
                </label>
              </li>
            ))}
          </ul>
        )}
        {/* The title above only reaches pointer users; assistive tech gets the same reason through aria-describedby. */}
        {similarityOpen && <p id={LAST_KIND_HELP_ID} className="sr-only">{LAST_KIND_HELP}</p>}
      </section>

      {(audio || audioFilterActive) && <>
      {audioFilterActive && <button type="button" className="rs-show-more" onClick={() => setFilter({ bpmRange: null, musicKey: null, style: null, sounds: null, reliableSounds: false, clipShape: null, stem: null })}>Clear audio filters</button>}
      <section className="rs-group rs-group--rule">
        <h3>Tempo (BPM)</h3>
        <div className="rs-range" style={{ '--lo': `${((range[0] - bpmMin) / Math.max(1, bpmMax - bpmMin)) * 100}%`, '--hi': `${((range[1] - bpmMin) / Math.max(1, bpmMax - bpmMin)) * 100}%` } as React.CSSProperties}>
          <span className="rs-range__track" aria-hidden="true"><i /></span>
          <input type="range" min={bpmMin} max={bpmMax} value={range[0]} aria-label="Minimum tempo" disabled={!bpms.length} onChange={e => setRange(Number(e.target.value), range[1])} />
          <input type="range" min={bpmMin} max={bpmMax} value={range[1]} aria-label="Maximum tempo" disabled={!bpms.length} onChange={e => setRange(range[0], Number(e.target.value))} />
        </div>
        <div className="rs-range__ends"><span>{range[0]}</span><span>{range[1]}</span></div>
      </section>

      <section className="rs-group">
        <h3>Key</h3>
        <select className="rs-select" aria-label="Key" value={keyValue} disabled={!keys.length && selectedKey === null} onChange={e => setFilter({ musicKey: e.target.value || null })}>
          <option value="">Any key</option>
          {keyValue && !keys.includes(keyValue) && <option value={keyValue}>{keyValue} (saved filter)</option>}
          {keys.map(k => <option key={k} value={k}>{k}</option>)}
        </select>
      </section>

      <section className="rs-group">
        <h3>Genre</h3>
        <select className="rs-select" aria-label="Genre" value={filter.style ?? ''} disabled={!styles.length && filter.style === null} onChange={e => setFilter({ style: e.target.value || null })}>
          <option value="">Any genre</option>
          {filter.style && !styles.includes(filter.style) && <option value={filter.style}>{soundLabelText(filter.style)} (saved filter)</option>}
          {styles.map(s => <option key={s} value={s}>{s.replaceAll('_', ' ')}</option>)}
        </select>
      </section>

      <section className="rs-group">
        <h3 title="From the file or folder name, or a clip that lasts whole bars at a steady tempo. Clips that are neither clearly stay out of both.">Loop or one-shot</h3>
        <select className="rs-select" aria-label="Loop or one-shot" value={filter.clipShape ?? ''} onChange={e => setFilter({ clipShape: (e.target.value || null) as ClipShape | null })}>
          <option value="">Loops and one-shots</option>
          <option value="loop">Loops ({shapeCounts.loop})</option>
          <option value="one-shot">One-shots ({shapeCounts['one-shot']})</option>
        </select>
      </section>

      <section className="rs-group">
        <h3 title="The stem a clip's sounds belong to, as in DJ stem players. A full mix can be in all four; effects and ambiences are in none.">Part</h3>
        <select className="rs-select" aria-label="Part" value={filter.stem ?? ''} onChange={e => setFilter({ stem: (e.target.value || null) as StemRole | null })}>
          <option value="">Any part</option>
          {STEM_ROLES.map(role => <option key={role} value={role}>{role[0].toUpperCase() + role.slice(1)} ({stemCounts[role]})</option>)}
        </select>
      </section>

      <section className="rs-group" aria-label="Sounds">
        <h3 title="Show clips with any of the picked sounds.">Sounds{pickedSounds.size > 1 ? ' (any of)' : ''}</h3>
        <div className="rs-checks">
          <label>
            <input type="checkbox" checked={!!filter.reliableSounds} onChange={e => setFilter({ reliableSounds: e.target.checked })}
              aria-describedby="rs-reliable-help" />
            <span className="rs-check" aria-hidden="true" />
            Reliable sounds only
          </label>
        </div>
        <p className="rs-empty" id="rs-reliable-help">Match only tags you confirmed or a tested model marked likely. Ignore name hints and uncertain tags.</p>
        {soundRows.length ? (
          <ul className="rs-checks">
            {listedSounds.map(([tag, count]) => (
              <li key={tag}>
                <label>
                  <input type="checkbox" checked={pickedSounds.has(tag)} onChange={() => toggleSound(tag)} />
                  <span className="rs-check" aria-hidden="true" />
                  {soundLabelText(pickedSounds.get(tag) ?? tag)} <span className="rs-checks__count">{count}</span>
                </label>
              </li>
            ))}
          </ul>
        ) : <p className="rs-empty">{filter.reliableSounds ? 'No confirmed or likely sounds yet' : 'No sounds identified yet'}</p>}
        {soundCounts.length > SOUNDS_SHOWN && (
          <button type="button" className="rs-show-more" aria-expanded={allSounds} onClick={() => setAllSounds(v => !v)}>
            {allSounds ? 'Show fewer' : `Show all ${soundCounts.length}`}
          </button>
        )}
      </section>
      </>}

      <section className="rs-group" aria-label="File type">
        <h3 title="Show files of any of the ticked types. Leave all off to show every type.">File type{pickedTypes.length > 1 ? ' (any of)' : ''}</h3>
        <ul className="rs-checks">
          {typeRows.map(([type, count]) => (
            <li key={type}>
              <label>
                <input type="checkbox" checked={pickedTypes.includes(type)} disabled={typeRows.length < 2 && !pickedTypes.includes(type)} onChange={() => toggleType(type)} />
                <span className="rs-check" aria-hidden="true" />
                {TYPE_LABEL[type] ?? type} <span className="rs-checks__count">{count}</span>
              </label>
            </li>
          ))}
        </ul>
      </section>
      <details className="rs-advanced">
        <summary>Advanced filters</summary>
        <Suspense fallback={null}><FilterBar embedded /></Suspense>
      </details>
    </aside>
  );
}
