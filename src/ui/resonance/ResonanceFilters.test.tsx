// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { DocNode } from '../../model/types';
import type { MusicAnalysis } from '../../audio/musicTypes';
import { useGraphStore } from '../../store/graphStore';
import { useAstraTags } from '../../store/astraTags';
import { DEFAULT_FILTER, useUiStore } from '../../store/uiStore';
import { useSettingsStore } from '../../store/settingsStore';
import FilterBar from '../FilterBar';
import GraphNavigator from '../GraphNavigator';
import ResonanceFilters from './ResonanceFilters';

function track(id: string, path: string, estimates: Partial<NonNullable<DocNode['audio']>> = {}): DocNode {
  return {
    id, title: id, path, kind: 'document', fileType: 'audio', topics: [], entities: [],
    keywords: [], wordCount: 0, cluster: 0, degree: 0, status: 'ok',
    audio: { version: 2, durationSeconds: 4, analyzedSeconds: 4, instruments: [], notes: [], ...estimates },
  };
}

describe('Resonance audio filters', () => {
  beforeEach(() => {
    useGraphStore.getState().reset();
    useUiStore.setState({ filter: { ...DEFAULT_FILTER } });
    localStorage.clear();
  });
  afterEach(() => {
    cleanup();
    useGraphStore.getState().reset();
    useUiStore.setState({ filter: { ...DEFAULT_FILTER } });
  });

  it('keeps the outside target in place through pointer down and dismisses even if Play stops bubbling', () => {
    render(<><ResonanceFilters floating /><button onClick={e => e.stopPropagation()}>Play</button></>);
    const filters = screen.getByRole('button', { name: 'Filters' });
    const play = screen.getByRole('button', { name: 'Play' });
    fireEvent.click(filters);
    fireEvent.pointerDown(play);
    expect(filters.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(play);
    expect(filters.getAttribute('aria-expanded')).toBe('false');
  });

  it('offers filename and folder key values, and name tempos and keys only where the audio backs them', async () => {
    useGraphStore.getState().addNodes([
      // The audio hears F major, D minor's relative major (same notes), so the name's D minor is offered.
      track('Tagged piano', 'Piano_128bpm_Dm.wav', {
        tempo: { bpm: 96, confidence: 0.9 }, key: { tonic: 5, mode: 'major', strength: 0.9 },
      }),
      // Exactly 8 bars at 110 BPM: the clip's length backs the folder's tempo, and the audio key agrees with it.
      track('Folder sample', '110bpm_Gmajor/clip.wav', { durationSeconds: 8 * 240 / 110, key: { tonic: 7, mode: 'major', strength: 0.7 } }),
      // The name says A minor but the audio hears E major: the audio's key is offered, not the name's.
      track('Clashing pad', 'Pad_Am.wav', { key: { tonic: 4, mode: 'major', strength: 0.8 } }),
    ]);
    render(<><ResonanceFilters /><GraphNavigator embedded /></>);

    const key = screen.getByRole('combobox', { name: 'Key' });
    expect(within(key).getAllByRole('option').map(option => option.textContent))
      .toEqual(['Any key', 'D minor', 'E major', 'G major']);
    // The piano's name says 128 but its audio estimate says 96 at an off-grid length: the audio wins.
    expect(screen.getByRole('slider', { name: 'Minimum tempo' })).toHaveAttribute('min', '96');
    expect(screen.getByRole('slider', { name: 'Maximum tempo' })).toHaveAttribute('max', '110');
    fireEvent.change(key, { target: { value: 'D minor' } });
    const list = screen.getByRole('listbox', { name: 'Graph nodes' });
    expect(within(list).getAllByRole('option')).toHaveLength(1);
    expect(within(list).getByRole('option', { name: /Tagged piano/ })).toBeVisible();
    await screen.findByText('1 document matches');
  });

  it('filters equivalent sharp and flat keys together from the sidebar', async () => {
    useGraphStore.getState().addNodes([
      // Name keys count only where the audio key agrees, so each pad's audio hears the key in its name.
      track('Sharp', 'Pad_D#m.wav', { key: { tonic: 3, mode: 'minor', strength: 0.8 } }),
      track('Flat', 'Pad_Ebm.wav', { key: { tonic: 3, mode: 'minor', strength: 0.8 } }),
      track('Estimated', 'clip.wav', { key: { tonic: 3, mode: 'minor', strength: 0.9 } }),
      track('Major', 'Pad_Ebmajor.wav', { key: { tonic: 3, mode: 'major', strength: 0.8 } }),
    ]);
    render(<><ResonanceFilters /><GraphNavigator embedded /></>);
    fireEvent.change(screen.getByRole('combobox', { name: 'Key' }), { target: { value: 'D♯ minor' } });
    const list = screen.getByRole('listbox', { name: 'Graph nodes' });
    expect(within(list).getAllByRole('option')).toHaveLength(3);
    for (const title of ['Estimated', 'Flat', 'Sharp']) {
      expect(within(list).getByRole('option', { name: new RegExp(title) })).toBeVisible();
    }
    expect(within(list).queryByRole('option', { name: /Major/ })).not.toBeInTheDocument();
    // Let the real lazy advanced-filter panel settle before the test unmounts.
    await screen.findByText('3 documents match');
  });

  it('counts no matches when kind and strength are satisfied by different links', () => {
    useGraphStore.getState().addNodes([track('Alpha', 'a.wav'), track('Beta', 'b.wav')]);
    useGraphStore.getState().setEdges([
      { id: 'instrument', source: 'Alpha', target: 'Beta', kind: 'instrument', weight: 0.5, evidence: [] },
      { id: 'tempo', source: 'Alpha', target: 'Beta', kind: 'tempo', weight: 0.9, evidence: [] },
    ]);
    useUiStore.getState().setFilter({ edgeKinds: ['instrument'], minEdgeWeight: 0.8 });
    render(<><FilterBar embedded /><GraphNavigator embedded /></>);
    expect(screen.getByText('0 documents match')).toBeVisible();
    expect(within(screen.getByRole('listbox', { name: 'Graph nodes' })).queryAllByRole('option')).toEqual([]);
  });

  it('shows an equivalent offered spelling for a restored key filter', async () => {
    useGraphStore.getState().addNodes([track('Sharp', 'Pad_D#m.wav', { key: { tonic: 3, mode: 'minor', strength: 0.8 } })]);
    useUiStore.getState().setFilter({ musicKey: 'Eb minor' });
    render(<><ResonanceFilters /><GraphNavigator embedded /></>);
    expect(screen.getByRole('combobox', { name: 'Key' })).toHaveValue('D♯ minor');
    expect(within(screen.getByRole('listbox', { name: 'Graph nodes' })).getByRole('option', { name: /Sharp/ })).toBeVisible();
    await screen.findByText('1 document matches');
  });

  it('refreshes filter values when track metadata changes', async () => {
    useGraphStore.getState().addNodes([track('Sample', 'Pad_128bpm_Dm.wav', { durationSeconds: 8 * 240 / 128, key: { tonic: 2, mode: 'minor', strength: 0.8 } })]);
    render(<ResonanceFilters />);
    const key = screen.getByRole('combobox', { name: 'Key' });
    expect(within(key).getByRole('option', { name: 'D minor' })).toBeInTheDocument();

    act(() => useGraphStore.getState().patchNodes(new Map([
      ['Sample', { path: 'Pad_140bpm_Gmajor.wav', audio: track('Sample', 'x', { durationSeconds: 8 * 240 / 140, key: { tonic: 7, mode: 'major', strength: 0.8 } }).audio }],
    ])));
    expect(within(key).queryByRole('option', { name: 'D minor' })).not.toBeInTheDocument();
    expect(within(key).getByRole('option', { name: 'G major' })).toBeInTheDocument();
    expect(screen.getByRole('slider', { name: 'Maximum tempo' })).toHaveAttribute('max', '140');

    act(() => useGraphStore.getState().patchNodes(new Map([
      ['Sample', { path: 'clip.wav', audio: track('Sample', 'clip.wav', {
        tempo: { bpm: 120, confidence: 0.9 }, key: { tonic: 0, mode: 'minor', strength: 0.9 },
      }).audio }],
    ])));
    expect(within(key).queryByRole('option', { name: 'G major' })).not.toBeInTheDocument();
    expect(within(key).getByRole('option', { name: 'C minor' })).toBeInTheDocument();
    expect(screen.getByRole('slider', { name: 'Maximum tempo' })).toHaveAttribute('max', '120');
    await screen.findByText('1 document matches');
  });
});

const clip = (id: string, confirmedInstruments: string[]): DocNode => ({
  id, kind: 'document', title: id, fileType: 'audio', topics: [], entities: [], keywords: [], wordCount: 0, cluster: 0, degree: 0, status: 'ok',
  audio: { version: 2, durationSeconds: 8, analyzedSeconds: 8, instruments: [], notes: [], confirmedInstruments } as MusicAnalysis,
});

describe('Sounds filter', () => {
  afterEach(() => {
    cleanup();
    useAstraTags.setState({ consent: 'unset', allLabels: false, results: {} });
    useGraphStore.getState().reset();
    useUiStore.setState({ filter: { ...DEFAULT_FILTER } });
  });

  it('keeps local hints outside the selected scope and counts short water suggestions only for hits', () => {
    const nodes = [track('short', 'piano.wav', { durationSeconds: 2.25 }), track('long', 'piano.wav')];
    useGraphStore.getState().addNodes(nodes);
    const answer = { at: 1, model: 'astra', checked: {}, extras: {}, primary: ['water ambience', 'voice'] };
    useAstraTags.setState({ consent: 'on', mode: 'primary', allLabels: false, localShort: false,
      results: { short: answer, long: answer } });
    render(<ResonanceFilters />);
    expect(screen.getByRole('checkbox', { name: 'piano 2' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'water ambience 1' })).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: 'voice 2' })).toBeNull();
  });

  it('refreshes sound and part counts as primary results change without losing selected tags', async () => {
    const node = track('clip', 'piano.wav');
    useGraphStore.getState().addNodes([node]);
    useUiStore.getState().setFilter({ sounds: ['piano'] });
    render(<ResonanceFilters />);
    const part = within(screen.getByRole('combobox', { name: 'Part' }));
    const result = { at: 1, model: 'astra', checked: {}, extras: {}, primary: ['drums'] };
    expect(screen.getByRole('checkbox', { name: 'piano 1' })).toBeChecked();
    act(() => useAstraTags.setState({ consent: 'on', mode: 'primary', allLabels: true, localShort: false, results: { clip: result } }));
    expect(screen.getByRole('checkbox', { name: 'piano 0' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'drums 1' })).not.toBeChecked();
    expect(part.getByRole('option', { name: 'Drums (1)' })).toBeInTheDocument();
    act(() => useAstraTags.getState().saveResult('clip', { ...result, primary: ['voice'] }));
    expect(screen.queryByRole('checkbox', { name: 'drums 1' })).toBeNull();
    expect(screen.getByRole('checkbox', { name: 'voice 1' })).not.toBeChecked();
    expect(part.getByRole('option', { name: 'Vocals (1)' })).toBeInTheDocument();
    act(() => useAstraTags.getState().setConsent('off'));
    expect(screen.getByRole('checkbox', { name: 'piano 1' })).toBeChecked();
    expect(part.getByRole('option', { name: 'Melody (1)' })).toBeInTheDocument();
    await screen.findAllByText(/match/);
  });

  it('lists each sound with its clip count and picks several as "any of"', async () => {
    useGraphStore.getState().addNodes([clip('a', ['voice']), clip('b', ['synth', 'voice']), clip('c', ['drums'])]);
    render(<ResonanceFilters />);
    const sounds = screen.getByRole('region', { name: 'Sounds' });
    expect(sounds).toHaveTextContent('voice 2drums 1synth 1');
    fireEvent.click(screen.getByRole('checkbox', { name: /voice/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /synth/ }));
    expect(useUiStore.getState().filter.sounds).toEqual(['voice', 'synth']);
    expect(sounds).toHaveTextContent('Sounds (any of)');
    fireEvent.click(screen.getByRole('checkbox', { name: /voice/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /synth/ }));
    expect(useUiStore.getState().filter.sounds).toBeNull();
    await screen.findAllByText(/match/);
  });

  it('counts only reliable matches on request, retains zero picks and clears the preference', async () => {
    useGraphStore.getState().addNodes([track('hint', 'piano.wav'), clip('confirmed', ['voice'])]);
    render(<ResonanceFilters />);
    fireEvent.click(screen.getByRole('checkbox', { name: /piano 1/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Reliable sounds only' }));
    expect(useUiStore.getState().filter.reliableSounds).toBe(true);
    expect(screen.getByRole('checkbox', { name: /piano 0/ })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: /voice 1/ })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Clear audio filters' }));
    expect(screen.getByRole('checkbox', { name: 'Reliable sounds only' })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: /piano 1/ })).not.toBeChecked();
    await screen.findAllByText(/match/);
  });

  it('counts aliases once per clip and clears equivalent picks together without rewriting unrelated picks', async () => {
    useGraphStore.getState().addNodes([
      clip('Catalog', ['cymbal', 'violin / fiddle']),
      clip('Tagger', ['cymbals', 'violin']),
      clip('Kit', ['cymbal', 'cymbals', 'ride cymbal']),
    ]);
    useUiStore.getState().setFilter({ sounds: ['cymbals', 'cymbal', 'violin / fiddle'], reliableSounds: true });
    render(<ResonanceFilters />);
    const soundList = within(screen.getByRole('region', { name: 'Sounds' }));
    expect(soundList.getAllByRole('checkbox', { name: /^cymbals? / })).toHaveLength(1);
    expect(soundList.getByRole('checkbox', { name: 'cymbal 3' })).toBeChecked();
    expect(soundList.getByRole('checkbox', { name: 'violin / fiddle 2' })).toBeChecked();
    expect(soundList.getByRole('checkbox', { name: 'ride cymbal 1' })).not.toBeChecked();
    fireEvent.click(soundList.getByRole('checkbox', { name: 'cymbal 3' }));
    expect(useUiStore.getState().filter.sounds).toEqual(['violin / fiddle']);
    fireEvent.click(soundList.getByRole('checkbox', { name: 'violin / fiddle 2' }));
    expect(useUiStore.getState().filter.sounds).toBeNull();
    expect(soundList.getByRole('checkbox', { name: 'violin 2' })).not.toBeChecked();
    await screen.findAllByText(/match/);
  });

  it('updates counts and the filtered library when hidden tags change without patching a node', async () => {
    const toggle = useSettingsStore.getState().setShowHiddenSoundTags;
    useGraphStore.getState().addNodes([track('Sample', 'clip.wav', {
      soundProfile: { version: 1, character: [], roles: [], models: [], disagreement: false,
        djTags: [{ group: 'production', label: 'cowbell', score: .95, model: 'Trained head' }] },
    }), clip('Other', ['voice'])]);
    useUiStore.getState().setFilter({ sounds: ['cowbell', 'voice'], reliableSounds: true });
    render(<><ResonanceFilters /><GraphNavigator embedded /></>);
    try {
      expect(screen.getByRole('checkbox', { name: /cowbell 1/ })).toBeChecked();
      expect(screen.getByRole('option', { name: /Sample/ })).toBeVisible();
      act(() => toggle(false));
      expect(screen.getByRole('checkbox', { name: /cowbell 0/ })).toBeChecked();
      expect(screen.queryByRole('option', { name: /Sample/ })).toBeNull();
      expect(screen.getByRole('option', { name: /Other/ })).toBeVisible();
      await screen.findAllByText(/match/);
    } finally {
      act(() => toggle(true));
    }
  });

  it('keeps a picked sound listed after its last clip loses it, so it can be unticked', async () => {
    useGraphStore.getState().addNodes([clip('a', ['drums'])]);
    useUiStore.setState({ filter: { ...DEFAULT_FILTER, sounds: ['voice'] } });
    render(<ResonanceFilters />);
    const voice = screen.getByRole('checkbox', { name: /voice/ });
    expect(voice).toBeChecked();
    fireEvent.click(voice);
    expect(useUiStore.getState().filter.sounds).toBeNull();
    await screen.findAllByText(/match/);
  });
});

describe('restored and orphaned audio filters', () => {
  beforeEach(() => { useGraphStore.getState().reset(); useUiStore.setState({ filter: { ...DEFAULT_FILTER } }); localStorage.clear(); });
  afterEach(() => { cleanup(); useGraphStore.getState().reset(); useUiStore.setState({ filter: { ...DEFAULT_FILTER } }); });

  it('shows a restored character filter even when it is not a genre option', async () => {
    useGraphStore.getState().addNodes([track('Warm clip', 'clip.wav', { confirmedDjTags: { source: [], production: [], character: ['warm'] } })]);
    useUiStore.getState().setFilter({ style: 'warm' });
    render(<><ResonanceFilters /><GraphNavigator embedded /></>);
    const genre = screen.getByRole('combobox', { name: 'Genre' });
    expect(genre).toHaveValue('warm');
    expect(within(genre).getByRole('option', { name: 'warm (saved filter)' })).toBeInTheDocument();
    expect(genre).toBeEnabled();
    fireEvent.change(genre, { target: { value: '' } });
    expect(useUiStore.getState().filter.style).toBeNull();
    expect(within(genre).queryByRole('option', { name: /saved filter/ })).toBeNull();
  });

  it('keeps active audio facets visible after the last clip disappears and clears only them', () => {
    useGraphStore.getState().addNodes([track('Clip', '128bpm_Dm.wav')]);
    useUiStore.getState().setFilter({ bpmRange: [120, 130], musicKey: 'D minor', style: 'techno', sounds: ['voice'], fileTypes: ['md'] });
    render(<ResonanceFilters />);
    act(() => {
      useGraphStore.getState().reset();
      useGraphStore.getState().addNodes([{ ...track('Document', 'notes.md'), fileType: 'md', audio: undefined }]);
    });
    expect(screen.getByRole('combobox', { name: 'Key' })).toHaveValue('D minor');
    expect(screen.getByRole('combobox', { name: 'Genre' })).toHaveValue('techno');
    expect(screen.getByRole('checkbox', { name: /voice/ })).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Clear audio filters' }));
    expect(useUiStore.getState().filter).toEqual({ ...DEFAULT_FILTER, fileTypes: ['md'] });
    expect(screen.queryByRole('combobox', { name: 'Key' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Clear audio filters' })).toBeNull();
  });
});

describe('Similarity type filter', () => {
  beforeEach(() => {
    useGraphStore.getState().reset();
    useUiStore.setState({ filter: { ...DEFAULT_FILTER } });
    useGraphStore.getState().addNodes([track('Alpha', 'a.wav'), track('Beta', 'b.wav')]);
    useGraphStore.getState().setEdges([
      { id: 'instrument', source: 'Alpha', target: 'Beta', kind: 'instrument', weight: 0.5, evidence: [] },
      { id: 'tempo', source: 'Alpha', target: 'Beta', kind: 'tempo', weight: 0.9, evidence: [] },
      { id: 'topic', source: 'Alpha', target: 'Beta', kind: 'topic', weight: 0.9, evidence: [] },
    ]);
  });
  afterEach(() => { cleanup(); useGraphStore.getState().reset(); useUiStore.setState({ filter: { ...DEFAULT_FILTER } }); });

  it('shows every present kind ticked while edgeKinds is null and hides only the unticked kind', () => {
    render(<ResonanceFilters />);
    const instruments = screen.getByRole('checkbox', { name: 'Instruments' });
    const tempo = screen.getByRole('checkbox', { name: 'Tempo' });
    expect(instruments).toBeChecked();
    expect(tempo).toBeChecked();
    expect(screen.queryByRole('checkbox', { name: 'Key' })).not.toBeInTheDocument();

    fireEvent.click(instruments);
    expect(useUiStore.getState().filter.edgeKinds).toEqual(['tempo']);
    expect(instruments).not.toBeChecked();
    expect(tempo).toBeChecked();
    // The last ticked kind is locked: an empty list would show every link again.
    // The reason reaches assistive tech as the box's description, not just its title.
    expect(tempo).toBeDisabled();
    expect(tempo).toHaveAccessibleDescription('At least one link type stays on');
    expect(instruments).not.toHaveAccessibleDescription();

    fireEvent.click(instruments);
    // Every listed kind ticked again: back to the "all kinds" null form.
    expect(useUiStore.getState().filter.edgeKinds).toBeNull();
    expect(instruments).toBeChecked();
    expect(tempo).toBeChecked();
    expect(tempo).toBeEnabled();
    expect(tempo).not.toHaveAccessibleDescription();
  });

  it('keeps a saved explicit list and normalizes to null once every kind is ticked', () => {
    useUiStore.setState({ filter: { ...DEFAULT_FILTER, edgeKinds: ['instrument'] } });
    render(<ResonanceFilters />);
    expect(screen.getByRole('checkbox', { name: 'Instruments' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Tempo' })).not.toBeChecked();

    fireEvent.click(screen.getByRole('checkbox', { name: 'Tempo' }));
    expect(useUiStore.getState().filter.edgeKinds).toBeNull();
  });
});

describe('File type filter', () => {
  afterEach(() => { cleanup(); useGraphStore.getState().reset(); useUiStore.setState({ filter: { ...DEFAULT_FILTER } }); });
  const doc = (id: string, fileType: DocNode['fileType']): DocNode => ({ ...clip(id, []), fileType, audio: undefined });

  it('lists each type with its count and picks several as "any of"', async () => {
    useGraphStore.getState().addNodes([clip('a', []), clip('b', []), doc('c', 'pdf'), doc('d', 'md')]);
    render(<ResonanceFilters />);
    const types = screen.getByRole('region', { name: 'File type' });
    expect(types).toHaveTextContent('Audio 2PDF 1Markdown 1');
    fireEvent.click(within(types).getByRole('checkbox', { name: /^Audio/ }));
    fireEvent.click(within(types).getByRole('checkbox', { name: /^PDF/ }));
    expect(useUiStore.getState().filter.fileTypes).toEqual(['audio', 'pdf']);
    expect(types).toHaveTextContent('File type (any of)');
    fireEvent.click(within(types).getByRole('checkbox', { name: /^Audio/ }));
    fireEvent.click(within(types).getByRole('checkbox', { name: /^PDF/ }));
    expect(useUiStore.getState().filter.fileTypes).toBeNull();
    await screen.findAllByText(/match/);
  });

  it('keeps a saved view\'s type listed when the corpus no longer has it, so it can be unticked', async () => {
    useGraphStore.getState().addNodes([clip('a', [])]);
    useUiStore.setState({ filter: { ...DEFAULT_FILTER, fileTypes: ['pdf'] } });
    render(<ResonanceFilters />);
    const pdf = screen.getByRole('checkbox', { name: /^PDF/ });
    expect(pdf).toBeChecked();
    fireEvent.click(pdf);
    expect(useUiStore.getState().filter.fileTypes).toBeNull();
    await screen.findAllByText(/match/);
  });
});
