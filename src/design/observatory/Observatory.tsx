import { lazy, Suspense, useEffect, useMemo, useState, type ReactNode } from 'react';
import { IconWaveSine, IconTopologyStar, IconChartDots3, IconChevronDown, IconCircleFilled, IconFocus2, IconFolder, IconLayoutGrid, IconMinus, IconPlus, IconShare, IconSparkles } from '@tabler/icons-react';
import { useGraphStore } from '../../store/graphStore';
import { soundImportEvents, useSoundWorkspacePreload } from '../../audio/soundWorkspacePreload';
import { useUiStore } from '../../store/uiStore';
import { useChatStore } from '../../store/chatStore';
import { openSampleAssistant } from '../../store/sampleAssistantStore';
import { useClusterHex } from '../../scene/useGraphPalette';
import { DimsToggleButton } from '../../ui/DimsToggleButton';
import MusicAnalysisStatusButton from '../../ui/MusicAnalysisStatusButton';
import SnapshotDiffBanner from '../../ui/SnapshotDiffBanner';
import { IconChat, IconFit, IconSearch } from '../../ui/icons';
import WorkspaceTools from '../../ui/resonance/WorkspaceTools';
import { addFiles, fitGraph, openSearch } from '../music/player';
import { useLibrary } from '../music/useLibrary';
import Inspector from './Inspector';
import Player from './Player';
import { useCorpusStore } from '../../store/corpusStore';
import { useSettingsStore } from '../../store/settingsStore';
import { nodesMatchingFilter } from '../../scene/emphasis';
import { switchGraphDimensions } from '../../scene/dimensionTransition';
import { Library, Discover } from './Studio';
import SoundMap from './SoundMap';
import { useMapHistory } from './useMapHistory';
import './observatory.css';
import './studio.css';

const GraphNavigator = lazy(() => import('../../ui/GraphNavigator'));
const ExportImportMenu = lazy(() => import('../../ui/ExportImportMenu'));
const CorpusSwitcher = lazy(() => import('../../ui/CorpusSwitcher'));
const Minimap = lazy(() => import('../../ui/Minimap'));
const ResonanceFilters = lazy(() => import('../../ui/resonance/ResonanceFilters'));

function Legend({ spatial }: { spatial: boolean }) {
  const hexFor = useClusterHex();
  const [expanded, setExpanded] = useState(true);
  const nodes = useGraphStore(s => s.nodes);
  const names = useGraphStore(s => s.clusterNames);
  const local = useGraphStore(s => s.localClusterNames);
  const active = useUiStore(s => s.filter.clusters);
  const clusters = useMemo(() => {
    const counts = new Map<number, number>();
    for (const n of nodes) {
      if (n.kind === 'document' && n.cluster >= 0) counts.set(n.cluster, (counts.get(n.cluster) ?? 0) + 1);
    }
    return [...counts].sort((a, b) => b[1] - a[1]);
  }, [nodes]);
  if (!clusters.length) return null;
  return <div className="ob-legend" aria-label="Clusters">
    {spatial && <button className="ob-group-toggle" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      Groups <small>{clusters.length}</small><IconChevronDown size={15} />
    </button>}
    {(!spatial || expanded) && <div className="ob-group-list">{clusters.map(([id, count]) => {
      const label = names[id] || local[id] || `Cluster ${id + 1}`;
      return <button key={id} title={`${label} · ${count} files`} aria-pressed={active?.includes(id) ?? false}
        onClick={() => useUiStore.getState().setFilter({ clusters: active?.includes(id) ? null : [id] })}>
        <IconCircleFilled color={hexFor(id)} size={14} /><span>{label}</span>
        {spatial && <small>{count}</small>}
      </button>;
    })}</div>}
  </div>;
}

export default function Observatory({ graph, onSwitch }: { graph: ReactNode; onSwitch: () => void }) {
  const filter = useUiStore(s => s.filter);
  // Mixed imports can commit their README before the first sample. Follow
  // the available files until the user chooses a view, and only show Discover with audio.
  const [choice, setView] = useState<'Graph' | 'Library' | 'Export' | 'Discover' | null>(null);
  const corpus = useCorpusStore(s => s.activeCorpusId ?? s.activeName);
  const [lastMap, setLastMap] = useState<{ corpus: typeof corpus; id: string } | null>(null);
  const mapCenter = lastMap?.corpus === corpus ? lastMap.id : null;
  const { docs, audio, selected, focus, neighbors, edges, phase, ready } = useLibrary(filter, {
    mapCenter: choice === 'Graph' ? mapCenter : undefined,
  });
  const hasAudio = audio.length > 0;
  const usable = useGraphStore(s => s.graphUsable) || ready;
  const view = !hasAudio && choice === 'Discover' ? 'Graph' : choice ?? (hasAudio ? 'Library' : 'Graph');
  useSoundWorkspacePreload(hasAudio && view !== 'Export' ? view : null);
  const dims = useUiStore(s => s.dims);
  const local = useSettingsStore(s => s.offlineMode || (s.chatProvider === 'local' && !s.enrichEnabled));
  const navigating = useUiStore(s => !!s.pendingFocus);
  const picking = useUiStore(s => s.pathMode || !!s.comparePick || !!s.searchResults) || navigating;
  const visible = useMemo(() => {
    const ids = nodesMatchingFilter(docs, edges, filter);
    return ids ? docs.filter(n => ids.has(n.id)) : docs;
  }, [docs, edges, filter]);
  const sound = focus?.fileType === 'audio' ? focus : audio[0];
  const connections = useMemo(() => {
    if (!sound || sound !== focus) return [];
    const allowed = new Set(visible);
    return neighbors.filter(({ node }) => node.fileType === 'audio' && allowed.has(node));
  }, [focus, sound, neighbors, visible]);
  const map = useMapHistory(corpus, sound?.id, audio);
  const studio = hasAudio && (view === 'Library' || view === 'Discover');
  // A first visit can show the 2D cards without overwriting the user's
  // saved graph dimensions or changing how documents open.
  const [preview, setPreview] = useState(() => {
    try { return localStorage.getItem('knowledge-nebula-dims') === null; }
    catch { return true; }
  });
  const [fullMap, setFullMap] = useState(false);
  const [details, setDetails] = useState(false);
  const refining = usable && (phase === 'embedding' || phase === 'connecting');
  const status = ready ? `${docs.length} nodes · ${edges.length} links` : refining ? 'Refining connections…' : 'Building your graph…';

  useEffect(() => useUiStore.subscribe((state, prev) => {
    if (hasAudio && view === 'Graph' && prev.selectedId && !state.selectedId) {
      setLastMap({ corpus, id: prev.selectedId });
    }
    // Search, citations and keyboard navigation should still open the reader directly.
    const arrived = prev.pendingFocus && !state.pendingFocus && state.selectedId === prev.pendingFocus.id;
    if (arrived || state.selectedId !== prev.selectedId) {
      setDetails(Boolean(arrived));
      if (arrived || (state.selectedId && !hasAudio)) setView('Graph');
    }
    // An explicit jump can target an already selected clip or a second
    // result set from the same assistant. Ordinary library clicks stay put.
    if ((state.pendingFocus && state.pendingFocus !== prev.pendingFocus) ||
        (state.searchResults && state.searchResults !== prev.searchResults) ||
        (state.comparePick && !prev.comparePick) || (state.pathMode && !prev.pathMode)) setView('Graph');
  }), [hasAudio, view, corpus]);

  const canFocus = hasAudio && view === 'Graph' && (dims === 2 || preview) && !picking && (!selected || selected.fileType === 'audio');
  // Details temporarily hide the cards. The player must still preview without
  // changing the inspected sound or losing the map behind it.
  const cardMode = canFocus && !fullMap;
  const cards = cardMode && !details;
  const spatial = view === 'Graph' && !cards && dims === 3;
  const showInspector = view === 'Graph' && selected && !cards;
  const openDetails = (node: typeof sound) => {
    useUiStore.getState().setSelected(node.id);
    setView('Graph');
    setDetails(true);
  };
  const studioProps = { docs: visible, focus: sound, related: connections.map(n => n.node), openDetails };
  const switcher = <div className="rs-corpus"><IconFolder /><Suspense fallback={null}><CorpusSwitcher /></Suspense></div>;
  return (
    <div data-view={view} className={`mx-shell ob-root${hasAudio ? ' ob-audio' : ''}${showInspector ? ' ob-selected' : ''}${showInspector && details ? ' ob-reading' : ''}`}>
      <header className="rs-top ob-header">
        <div className="ob-identity">
          <strong>{hasAudio ? <IconWaveSine /> : <img src="/icon.svg" alt="" />}<span>Resonance</span></strong>
          {(!hasAudio || studio) && switcher}
        </div>
        {hasAudio && <nav className="st-tabs" aria-label="Studio">
          {(['Library', 'Graph', 'Discover'] as const).map(tab =>
            <button key={tab} aria-current={tab === view ? 'page' : undefined}
              onClick={() => { if (tab !== 'Graph') setDetails(false); setView(tab); }}>{tab === 'Graph' ? 'Sound Map' : tab}</button>)}
        </nav>}
        <button title="Search documents and sounds" className="ob-search" aria-label="Search documents" onClick={openSearch} disabled={!usable}>
          <IconSearch /><span>{hasAudio ? 'Search sounds and documents' : 'Search documents'}</span><kbd>⌘ K</kbd>
        </button>
        <div className="rs-top__actions">
          {hasAudio && <>
            <span className="st-local"><IconCircleFilled size={9} />{local ? 'Local only' : 'AI enabled'}</span>
            <button className="rs-icon" title="Sample assistant" aria-label="Sample assistant" onClick={() => openSampleAssistant()}><IconSparkles /></button>
            <button className="rs-icon" title="Ask about your library" aria-label="Ask about your library" onClick={() => useChatStore.getState().setIsOpen(true)}><IconChat /></button>
            <button className="rs-icon" title="Export" aria-label="Export" onClick={() => setView('Export')}><IconShare /></button>
          </>}
          <MusicAnalysisStatusButton className="rs-icon" />
          <button className="ob-primary ob-add" {...(hasAudio && soundImportEvents)} onClick={addFiles} aria-label={hasAudio ? 'Import files' : 'Add files'}><IconPlus /><span>{hasAudio ? 'Import' : 'Add files'}</span></button>
          <WorkspaceTools onSwitch={onSwitch} switchLabel="Use classic layout" />
        </div>
      </header>
      <main aria-label="Graph" className={spatial ? 'ob-stage ob-spatial' : 'ob-stage'}>
        <div className={`ob-canvas${studio || cards ? ' st-behind' : ''}`} inert={studio || cards}>
          {graph}
          {view === 'Graph' && !cards && <Suspense fallback={null}><Minimap /></Suspense>}
        </div>
        {hasAudio && view === 'Library' && <Library key={corpus} {...studioProps} />}
        {hasAudio && view === 'Discover' && <Discover {...studioProps} />}
        {cards && <SoundMap key={`${corpus}:${sound.id}`} audio={audio} focus={sound} connections={connections} map={map} openDetails={openDetails} />}
        <div className="ob-tools">
          {hasAudio && !studio && switcher}
          <Suspense fallback={null}><ResonanceFilters floating /></Suspense>
          {canFocus && !details && <button className="st-map-mode" aria-label={cards ? 'Show full graph' : 'Show sound cards'}
            title={cards ? 'Show full graph' : 'Show sound cards'} onClick={() => {
              if (cards && dims === 3) switchGraphDimensions(2, { fitAfterSettle: true });
              setPreview(false);
              setFullMap(cards);
            }}>{cards ? <IconChartDots3 /> : <IconTopologyStar />}</button>}
          <DimsToggleButton onExit2DPreview={cards && preview ? () => setPreview(false) : undefined} />
          {!hasAudio && <><nav aria-label="Views">
            {([['Graph', IconChartDots3], ['Library', IconLayoutGrid], ['Export', IconShare]] as const).map(([label, Icon]) =>
              <button key={label} title={label} aria-label={label} aria-current={view === label ? 'page' : undefined} onClick={() => setView(label)}><Icon /></button>)}
          </nav>
          <button className="ob-chat" title="Ask about your library" aria-label="Ask about your library" onClick={() => useChatStore.getState().setIsOpen(true)}><IconChat /></button>
          </>}
        </div>
        <SnapshotDiffBanner />
        {!hasAudio && view === 'Library' && <div className="ns-browse ob-drawer"><Suspense fallback={null}><GraphNavigator embedded /></Suspense></div>}
        {view === 'Export' && <div className="ns-export ob-drawer"><Suspense fallback={null}><ExportImportMenu onClose={() => setView('Graph')} /></Suspense></div>}
        <div className="ob-corner" hidden={studio || cards}>
          <Legend spatial={spatial} />
          <div className="ob-zoom">
            <button title="Zoom in" aria-label="Zoom in" onClick={() => useUiStore.getState().sendCamera('zoomIn')}><IconPlus /></button>
            <button title="Zoom out" aria-label="Zoom out" onClick={() => useUiStore.getState().sendCamera('zoomOut')}><IconMinus /></button>
            {spatial && selected && <button title="Center on selection" aria-label="Center on selection" disabled={navigating}
              onClick={() => useUiStore.getState().sendCamera('frameNode', [selected.id])}><IconFocus2 /></button>}
            <button aria-label="Fit graph to view" title="Fit graph to view (Home)" onClick={fitGraph}><IconFit /></button>
          </div>
          <span role="status" className="rs-top__status">{status}</span>
        </div>
        {showInspector && <Inspector key={selected.id} node={selected} neighbors={neighbors} details={details} onToggle={() => setDetails(v => !v)} />}
      </main>
      {hasAudio && <Player audio={audio} focus={sound} onLibrary={() => setView('Library')}
        onExplore={cardMode ? id => id === sound.id ? openDetails(sound) : map.explore(id) : undefined} />}
    </div>
  );
}
