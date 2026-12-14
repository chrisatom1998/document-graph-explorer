// @vitest-environment jsdom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DocNode } from '../../model/types';
import { useGraphStore } from '../../store/graphStore';
import { useUiStore } from '../../store/uiStore';
import { EDGE_KIND_HEX, EDGE_KIND_LABEL } from '../../scene/palette';
import { STUDIO_LINK_TINTS } from '../../scene/studioLinks';
import { useCorpusStore } from '../../store/corpusStore';
import { useSettingsStore } from '../../store/settingsStore';
import { clearIngestAbort, registerIngestAbort } from '../../pipeline/ingestCancellation';
import * as modelPack from '../../audio/modelPack';
import * as workerRetention from '../../audio/musicWorkerRetention';
import { preloadMusicModels } from '../../audio/analyzeMusic';
import { preloadReturningSoundHome, preloadSoundWorkspace } from '../../audio/soundWorkspacePreload';
import { rememberAudioAnalysisUsed, setSpeculativePreloadStop, stopSpeculativeAudioPreload } from '../../audio/speculativePreload';

vi.mock('../../audio/analyzeMusic', () => ({ preloadMusicModels: vi.fn() }));
vi.mock('./ResonanceFilters', () => ({ default: () => <aside>Filters</aside> }));
vi.mock('./ConnectedClips', () => ({ default: () => <aside>Connected documents</aside> }));
vi.mock('./CollabMenuItems', () => ({ default: () => null }));
vi.mock('../SnapshotDiffBanner', () => ({ default: () => null }));
vi.mock('../DimsToggleButton', () => ({ DimsToggleButton: () => <button type="button">Dimensions</button> }));
vi.mock('../GraphNavigator', () => ({ default: () => <div>Library contents</div> }));
vi.mock('../ExportImportMenu', () => ({ default: () => <div>Export contents</div> }));
vi.mock('../CorpusSwitcher', () => ({ default: () => <span>Corpus</span> }));
vi.mock('../SavedViewsSection', () => ({ default: () => null }));
vi.mock('../Minimap', () => ({ default: () => <div>Minimap</div> }));

import ResonanceShell from './ResonanceShell';
import { useMusicJobs } from '../../store/musicJobs';

const documentNode: DocNode = {
  id: 'doc',
  kind: 'document',
  title: 'Document',
  fileType: 'txt',
  topics: [],
  entities: [],
  keywords: ['architecture'],
  wordCount: 10,
  cluster: -1,
  degree: 0,
  status: 'ok',
};

describe('Sound workspace warmup', () => {
  const stopped = vi.fn();
  const sound: DocNode = { ...documentNode, fileType: 'audio', title: 'Tone.wav' };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('Worker', class {});
    vi.spyOn(workerRetention, 'workerCapacity').mockReturnValue(4);
    vi.spyOn(modelPack, 'audioModelPackInstalled').mockResolvedValue(true);
    vi.mocked(preloadMusicModels).mockImplementation(async () => setSpeculativePreloadStop(stopped));
    useGraphStore.getState().reset();
    useCorpusStore.getState().reset();
    useSettingsStore.getState().setMusicAnalysisMode('full');
    useMusicJobs.setState({ jobs: {}, pendingAudioTags: null });
  });

  afterEach(() => {
    cleanup();
    stopSpeculativeAudioPreload();
    localStorage.removeItem('dge-audio-analysis-used');
    localStorage.removeItem('resonance-layout');
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('warms before a first-time user picks a file, with one preload across focus, press and click', async () => {
    render(<ResonanceShell><div /></ResonanceShell>);
    preloadReturningSoundHome();
    expect(modelPack.audioModelPackInstalled).not.toHaveBeenCalled();
    const add = screen.getByRole('button', { name: /^Add your sounds/ });
    fireEvent.focus(add);
    await vi.waitFor(() => expect(preloadMusicModels).toHaveBeenCalledWith('full', { speculative: true }));
    fireEvent.pointerDown(add);
    fireEvent.click(add);
    expect(modelPack.audioModelPackInstalled).toHaveBeenCalledTimes(1);
    expect(preloadMusicModels).toHaveBeenCalledTimes(1);
  });

  it.each(['Play the sample pack', 'Add sounds'])('warms on entering %s without waiting for an import', async name => {
    render(<ResonanceShell><div /></ResonanceShell>);
    fireEvent.pointerDown(screen.getByRole('button', { name: new RegExp('^' + name) }));
    await vi.waitFor(() => expect(preloadMusicModels).toHaveBeenCalledOnce());
  });

  it('keeps document-only views cold even when this browser has analyzed audio', () => {
    rememberAudioAnalysisUsed();
    useGraphStore.setState({ nodes: [documentNode], phase: 'ready' });
    render(<ResonanceShell><div /></ResonanceShell>);
    preloadReturningSoundHome();
    fireEvent.focus(screen.getByRole('button', { name: 'Add files' }));
    fireEvent.click(screen.getByRole('button', { name: 'Library' }));
    expect(modelPack.audioModelPackInstalled).not.toHaveBeenCalled();
  });

  it('waits for a mixed library to finish restoring, without restarting after a later document import', async () => {
    useGraphStore.setState({ nodes: [sound, { ...documentNode, id: 'note' }], phase: 'embedding' });
    render(<StrictMode><ResonanceShell><div /></ResonanceShell></StrictMode>);
    expect(modelPack.audioModelPackInstalled).not.toHaveBeenCalled();
    act(() => useGraphStore.getState().setPhase('ready'));
    await vi.waitFor(() => expect(preloadMusicModels).toHaveBeenCalledOnce());
    stopSpeculativeAudioPreload();
    act(() => useGraphStore.getState().setPhase('parsing'));
    act(() => useGraphStore.getState().setPhase('ready'));
    expect(modelPack.audioModelPackInstalled).toHaveBeenCalledTimes(1);
    fireEvent.focus(screen.getByRole('button', { name: 'Import files' }));
    await vi.waitFor(() => expect(preloadMusicModels).toHaveBeenCalledTimes(2));
  });

  it('does not race an early drop queued behind session restore', () => {
    rememberAudioAnalysisUsed();
    const controller = new AbortController();
    registerIngestAbort(controller);
    try {
      preloadReturningSoundHome();
      expect(modelPack.audioModelPackInstalled).not.toHaveBeenCalled();
    } finally {
      clearIngestAbort(controller);
    }
  });

  it('reuses one warmup across a returning home, restored audio, StrictMode, tabs and layouts', async () => {
    rememberAudioAnalysisUsed();
    preloadReturningSoundHome();
    await vi.waitFor(() => expect(preloadMusicModels).toHaveBeenCalledOnce());
    useGraphStore.setState({ nodes: [sound], phase: 'ready' });
    render(<StrictMode><ResonanceShell><div /></ResonanceShell></StrictMode>);
    fireEvent.click(screen.getByRole('button', { name: 'Discover' }));
    fireEvent.click(screen.getByRole('button', { name: 'More tools' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Use classic layout' }));
    expect(modelPack.audioModelPackInstalled).toHaveBeenCalledTimes(1);
    // When the worker pool expires, a new entry can warm it again.
    setSpeculativePreloadStop(null);
    fireEvent.click(screen.getByRole('button', { name: 'Library' }));
    await vi.waitFor(() => expect(preloadMusicModels).toHaveBeenCalledTimes(2));
  });

  it('waits for local audio when replacing shared metadata and yields to the next workspace switch', async () => {
    useCorpusStore.getState().setEphemeral('Shared graph', 'shared');
    useGraphStore.setState({ nodes: [sound], phase: 'ready' });
    render(<ResonanceShell><div /></ResonanceShell>);
    act(() => {
      useCorpusStore.getState().setSwitching(true);
      useCorpusStore.getState().setLocalState([], 'local');
    });
    expect(modelPack.audioModelPackInstalled).not.toHaveBeenCalled();
    act(() => useCorpusStore.getState().setSwitching(false));
    await vi.waitFor(() => expect(preloadMusicModels).toHaveBeenCalledOnce());
    act(() => useCorpusStore.getState().setSwitching(true));
    expect(stopped).toHaveBeenCalledOnce();
  });

  it('skips busy or undersized hosts and silently releases a missing pack for retry', async () => {
    useGraphStore.setState({ phase: 'parsing' });
    preloadSoundWorkspace();
    useGraphStore.setState({ phase: 'idle' });
    vi.mocked(workerRetention.workerCapacity).mockReturnValueOnce(1);
    preloadSoundWorkspace();
    expect(modelPack.audioModelPackInstalled).not.toHaveBeenCalled();
    vi.mocked(modelPack.audioModelPackInstalled).mockResolvedValueOnce(false);
    preloadSoundWorkspace();
    await vi.dynamicImportSettled();
    expect(preloadMusicModels).not.toHaveBeenCalled();
    preloadSoundWorkspace();
    await vi.waitFor(() => expect(preloadMusicModels).toHaveBeenCalledOnce());
  });

  it.each(['document ingest', 'actual audio import'])('ignores a late pack check after %s', async reason => {
    let resolve!: (installed: boolean) => void;
    vi.mocked(modelPack.audioModelPackInstalled).mockReturnValueOnce(new Promise(done => { resolve = done; }));
    preloadSoundWorkspace();
    if (reason === 'document ingest') stopSpeculativeAudioPreload();
    else setSpeculativePreloadStop(null);
    resolve(true);
    await vi.dynamicImportSettled();
    expect(preloadMusicModels).not.toHaveBeenCalled();
  });
});

describe('ResonanceShell progressive usability', () => {
  beforeEach(() => {
    useGraphStore.getState().reset();
    useGraphStore.getState().addNodes([documentNode]);
    useGraphStore.setState({ phase: 'embedding', graphUsable: true });
    useUiStore.setState({ searchOpen: false, pathMode: false, helpOpen: false });
  });

  afterEach(cleanup);

  it('keeps help swatches in sync with the 3D and 2D palettes', async () => {
    useUiStore.setState({ dims: 3, helpOpen: true });
    render(<ResonanceShell><div>Graph</div></ResonanceShell>);
    const help = await screen.findByRole('dialog', { name: 'Help and graph legend' });
    const swatch = within(help).getByText(EDGE_KIND_LABEL.reference).previousElementSibling;
    expect(swatch).toHaveStyle({ backgroundColor: '#' + STUDIO_LINK_TINTS.reference.getHexString() });
    act(() => useUiStore.getState().setDims(2));
    expect(swatch).toHaveStyle({ backgroundColor: EDGE_KIND_HEX.reference });
    fireEvent.click(within(help).getByRole('button', { name: 'Close help' }));
    expect(useUiStore.getState().helpOpen).toBe(false);
    act(() => useUiStore.getState().setDims(3));
  });

  it('enables read-only discovery tools while final graph actions stay gated', () => {
    render(<ResonanceShell><div>Graph</div></ResonanceShell>);

    expect(screen.getByRole('status')).toHaveTextContent('Refining connections…');
    const search = screen.getByRole('button', { name: 'Search documents' });
    expect(search).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Library' })).toBeEnabled();

    fireEvent.click(search);
    expect(useUiStore.getState().searchOpen).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'More tools' }));
    expect(screen.getByRole('menuitem', { name: /find a path/i })).toBeDisabled();

    act(() => useGraphStore.setState({ graphUsable: false }));
    expect(screen.getByRole('button', { name: 'Search documents' })).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent('Building your graph…');
  });

  it('keeps the building status while a second drop is parsing or linking', () => {
    useGraphStore.setState({ phase: 'parsing', graphUsable: true });
    render(<ResonanceShell><div>Graph</div></ResonanceShell>);

    expect(screen.getByRole('status')).toHaveTextContent('Building your graph…');
    expect(screen.getByRole('button', { name: 'Search documents' })).toBeEnabled();

    act(() => useGraphStore.setState({ phase: 'linking' }));
    expect(screen.getByRole('status')).toHaveTextContent('Building your graph…');

    act(() => useGraphStore.setState({ phase: 'connecting' }));
    expect(screen.getByRole('status')).toHaveTextContent('Refining connections…');
  });
});

describe('ResonanceShell stage controls', () => {
  beforeEach(() => {
    useGraphStore.getState().reset();
    useGraphStore.getState().addNodes([documentNode]);
    useGraphStore.setState({ phase: 'ready', graphUsable: true });
    useUiStore.setState({ searchOpen: false, pathMode: false, cameraCommand: null });
    useMusicJobs.setState({ jobs: {}, minimized: false });
  });

  afterEach(() => {
    cleanup();
    useMusicJobs.setState({ jobs: {}, minimized: false });
  });

  it('fits the graph from the top bar and the More menu, like the Home key', () => {
    render(<ResonanceShell><div>Graph</div></ResonanceShell>);

    const fit = screen.getByRole('button', { name: 'Fit graph to view' });
    expect(fit).toHaveAttribute('title', expect.stringContaining('Home'));
    fireEvent.click(fit);
    expect(useUiStore.getState().cameraCommand).toMatchObject({ kind: 'fitAll' });

    act(() => useUiStore.setState({ cameraCommand: null }));
    fireEvent.click(screen.getByRole('button', { name: 'More tools' }));
    const item = screen.getByRole('menuitem', { name: 'Fit graph' });
    expect(item).toHaveAttribute('title', expect.stringContaining('Home'));
    fireEvent.click(item);
    expect(useUiStore.getState().cameraCommand).toMatchObject({ kind: 'fitAll' });
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('keeps the graph toolbar off the welcome screen until there is a graph', () => {
    useGraphStore.getState().reset();
    render(<ResonanceShell><div>Graph</div></ResonanceShell>);
    expect(screen.queryByRole('button', { name: 'Fit graph to view' })).not.toBeInTheDocument();
    // The side nav still reaches settings before anything is loaded.
    expect(screen.getByRole('navigation', { name: 'Main' })).toBeVisible();
  });

  it('mounts the minimap inside the graph stage and lets the Library view cover it', async () => {
    render(<ResonanceShell><div>Graph</div></ResonanceShell>);
    const stage = screen.getByRole('main', { name: 'Graph' });
    expect(await within(stage).findByText('Minimap')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Library' }));
    expect(screen.queryByText('Minimap')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Graph' }));
    expect(await within(stage).findByText('Minimap')).toBeInTheDocument();
  });

  it('offers a restore control only while the audio-analysis notice is minimized', () => {
    render(<ResonanceShell><div>Graph</div></ResonanceShell>);
    expect(screen.queryByRole('button', { name: 'Show audio analysis details' })).not.toBeInTheDocument();

    act(() => useMusicJobs.setState({ jobs: { clip: 'Preparing audio' }, minimized: false }));
    expect(screen.queryByRole('button', { name: 'Show audio analysis details' })).not.toBeInTheDocument();

    act(() => useMusicJobs.setState({ minimized: true }));
    const restore = screen.getByRole('button', { name: 'Show audio analysis details' });
    expect(restore).toHaveClass('rs-icon');
    expect(restore.closest('.rs-top__actions')).not.toBeNull();
    fireEvent.click(restore);
    expect(useMusicJobs.getState().minimized).toBe(false);
    expect(screen.queryByRole('button', { name: 'Show audio analysis details' })).not.toBeInTheDocument();
  });
});
