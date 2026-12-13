// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { DocNode } from '../../model/types';
import { useGraphStore } from '../../store/graphStore';
import { DEFAULT_FILTER, useUiStore } from '../../store/uiStore';
import { EDGE_KIND_HEX } from '../../scene/palette';
import { resetPlayer, usePlayerStore } from '../music/player';
import Observatory from './Observatory';

const readme: DocNode = {
  id: 'note', title: 'Readme', kind: 'document', fileType: 'txt', topics: [], entities: [], keywords: [],
  wordCount: 20, cluster: 0, degree: 0, status: 'ok',
};
const audio: DocNode = { ...readme, id: 'pad', title: 'Warm pad', fileType: 'audio' };

beforeEach(() => {
  resetPlayer();
  useUiStore.setState({ selectedId: null, pendingFocus: null, cameraCommand: null, filter: DEFAULT_FILTER, dims: 3 });
  useGraphStore.getState().reset();
  useGraphStore.getState().addNodes([readme]);
});
afterEach(() => {
  cleanup();
  resetPlayer();
  vi.unstubAllGlobals();
});

function prepareSoundMap() {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  useUiStore.setState({ dims: 2 });
}

function openSoundMap() {
  prepareSoundMap();
  useGraphStore.getState().addNodes([audio, { ...audio, id: 'bass', title: 'Soft bass' }]);
  useGraphStore.getState().setEdges([
    { id: 'bpm', kind: 'tempo', weight: .9, source: 'pad', target: 'bass', evidence: ['118 and 120 BPM'] },
    { id: 'key', kind: 'key', weight: .7, source: 'bass', target: 'pad', evidence: ['Both in A minor'] },
  ]);
  render(<Observatory graph={null} onSwitch={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: 'Sound Map' }));
  return screen.getByRole('region', { name: 'Sound connections' });
}

it('keeps the map independent of playback without an initial selection, including after closing details', () => {
  const map = openSoundMap();
  const center = () => screen.getByText('Map center').closest('article');
  expect(center()).toHaveAccessibleName('Warm pad');
  fireEvent.click(within(map).getByRole('button', { name: 'Play Soft bass' }));
  expect(usePlayerStore.getState().currentId).toBe('bass');
  expect(center()).toHaveAccessibleName('Warm pad');
  fireEvent.click(screen.getByRole('button', { name: 'Next sample' }));
  fireEvent.click(screen.getByRole('button', { name: 'Previous sample' }));
  expect(useUiStore.getState().selectedId).toBeNull();
  expect(within(map).queryByRole('button', { name: /^Back to / })).toBeNull();
  fireEvent.click(within(map).getByRole('button', { name: 'Soft bass' }));
  expect(center()).toHaveAccessibleName('Soft bass');
  fireEvent.click(within(center()!).getByRole('button', { name: 'Soft bass' }));
  fireEvent.click(screen.getByRole('button', { name: 'Close panel' }));
  expect(center()).toHaveAccessibleName('Soft bass');
  fireEvent.click(screen.getByRole('button', { name: 'Back to Warm pad' }));
  expect(center()).toHaveAccessibleName('Warm pad');
  expect(usePlayerStore.getState().currentId).toBe('bass');
});

it('starts playback from the displayed center after closing details before the first preview', () => {
  const map = openSoundMap();
  fireEvent.click(within(map).getByRole('button', { name: 'Soft bass' }));
  fireEvent.click(screen.getByRole('button', { name: 'Connection details' }));
  fireEvent.click(screen.getByRole('button', { name: 'Close panel' }));
  const player = screen.getByLabelText('Player');
  expect(player).toHaveTextContent('Soft bass');
  fireEvent.click(within(player).getByRole('button', { name: 'Play' }));
  expect(usePlayerStore.getState().currentId).toBe('bass');
});

it('keeps the inspected sound and its map history while skipping through previews', () => {
  const map = openSoundMap();
  fireEvent.click(within(map).getByRole('button', { name: 'Soft bass' }));
  fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
  fireEvent.click(screen.getByRole('button', { name: 'Connection details' }));
  fireEvent.click(screen.getByRole('button', { name: 'Previous sample' }));
  expect(usePlayerStore.getState().currentId).toBe('pad');
  expect(useUiStore.getState().selectedId).toBe('bass');
  expect(useUiStore.getState().cameraCommand).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Back to connections' }));
  expect(screen.getByRole('button', { name: 'Reset zoom' })).toHaveTextContent('115%');
  expect(screen.getByRole('button', { name: 'Back to Warm pad' })).toBeVisible();
});

it('updates the line, legend and explanation when a filter changes the strongest visible reason', () => {
  const map = openSoundMap();
  const legend = within(map).getByLabelText('Line colors');
  expect(map.querySelector('.st-cables g')).toHaveStyle({ color: EDGE_KIND_HEX.tempo });
  expect(legend).toHaveTextContent('Similar tempo');
  expect(within(map).getByRole('button', { name: /Why Soft bass connects/ })).toHaveAccessibleName(/Similar tempo, Compatible key/);
  act(() => useUiStore.getState().setFilter({ edgeKinds: ['key'] }));
  expect(map.querySelector('.st-cables g')).toHaveStyle({ color: EDGE_KIND_HEX.key });
  expect(legend).toHaveTextContent('Compatible key');
  expect(map).not.toHaveTextContent('Similar tempo');
  expect(within(map).getByRole('button', { name: /Why Soft bass connects/ })).toHaveAccessibleName(/Compatible key/);
});

function clip(id: string, confirmedInstruments?: string[]): DocNode {
  return { ...audio, id, title: id, path: id, audio: {
    version: 2, durationSeconds: 8, analyzedSeconds: 8, instruments: [], notes: [], confirmedInstruments,
  } };
}

it('limits map cards and previews to reliable matches while keeping the center in place', () => {
  prepareSoundMap();
  const mixed = clip('mixed');
  mixed.audio!.soundProfile = { version: 1, models: [], roles: [], character: [], disagreement: false, djTags: [
    { group: 'source', label: 'drums', score: .91, model: 'Trained head (maybe)' },
    { group: 'source', label: 'voice', score: .88, model: 'Trained head' },
  ] };
  useGraphStore.getState().addNodes([mixed, clip('voice.wav'), clip('clean', ['voice'])]);
  useGraphStore.getState().setEdges([
    { id: 'a', kind: 'similar', source: 'mixed', target: 'voice.wav', weight: .9, evidence: [] },
    { id: 'b', kind: 'similar', source: 'mixed', target: 'clean', weight: .8, evidence: [] },
  ]);
  useUiStore.getState().setFilter({ sounds: ['voice'], reliableSounds: true });
  render(<Observatory graph={null} onSwitch={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: 'Sound Map' }));
  const map = screen.getByRole('region', { name: 'Sound connections' });
  const player = screen.getByRole('contentinfo', { name: 'Player' });
  expect(within(map).getByRole('article', { name: 'mixed' })).toHaveTextContent(/voice/i);
  expect(map).not.toHaveTextContent(/drums|voice\.wav/i);
  expect(player).not.toHaveTextContent(/drums/i);
  fireEvent.click(within(player).getByRole('button', { name: 'Next sample' }));
  expect(usePlayerStore.getState().currentId).toBe('clean');
  expect(useUiStore.getState()).toMatchObject({ selectedId: null, cameraCommand: null });
  expect(screen.getByText('Map center').closest('article')).toHaveAccessibleName('mixed');
  fireEvent.click(within(player).getByRole('button', { name: 'Previous sample' }));
  expect(usePlayerStore.getState().currentId).toBe('mixed');
});

it('applies reliable sounds to instrument choices, suggestions and playback without interrupting the current clip', () => {
  const mixed = clip('first.wav');
  mixed.audio!.soundProfile = { version: 1, models: [], roles: [], character: [], disagreement: false, djTags: [
    { group: 'source', label: 'drums', score: .91, model: 'Trained head (maybe)' },
    { group: 'source', label: 'voice', score: .88, model: 'Trained head' },
  ] };
  useGraphStore.getState().addNodes([clip('voice.wav'), mixed, clip('other.wav', ['piano']), clip('last.wav', ['voice'])]);
  useUiStore.getState().setFilter({ sounds: ['voice'], reliableSounds: true });
  render(<Observatory graph={null} onSwitch={() => {}} />);

  const list = within(screen.getByRole('listbox', { name: 'Graph nodes' }));
  expect(list.getAllByRole('option')).toHaveLength(2);
  expect(list.getByRole('option', { name: /first.wav/ })).toHaveTextContent('voice');
  expect(screen.getByText('voice · likely')).toBeVisible();
  expect(screen.getByRole('combobox', { name: 'Instrument' })).not.toHaveTextContent('drums');
  const player = within(screen.getByRole('contentinfo', { name: 'Player' }));
  fireEvent.click(player.getByRole('button', { name: 'Play' }));
  expect(usePlayerStore.getState().currentId).toBe('first.wav');
  fireEvent.click(player.getByRole('button', { name: 'Next sample' }));
  expect(usePlayerStore.getState().currentId).toBe('last.wav');
  expect(screen.getByText('voice · confirmed')).toBeVisible();

  fireEvent.click(screen.getByRole('button', { name: 'Discover' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Find a sound' }), { target: { value: 'drums' } });
  fireEvent.click(screen.getByRole('button', { name: 'Search sounds' }));
  expect(screen.getByText(/No matching sounds/)).toBeVisible();
  act(() => useUiStore.getState().setFilter({ sounds: ['piano'] }));
  expect(usePlayerStore.getState().currentId).toBe('last.wav');
  fireEvent.click(player.getByRole('button', { name: 'Next sample' }));
  expect(usePlayerStore.getState().currentId).toBe('other.wav');
  fireEvent.click(player.getByRole('button', { name: 'Previous sample' }));
  expect(usePlayerStore.getState().command).toMatchObject({ kind: 'play', at: 0 });
});

it('shows an empty selection instead of opening or playing an excluded sample', () => {
  useGraphStore.getState().addNodes([clip('piano.wav')]);
  useUiStore.setState({ dims: 2 });
  useUiStore.getState().setFilter({ reliableSounds: true });
  render(<Observatory graph={null} onSwitch={() => {}} />);
  expect(screen.getByText('No matches in this selection.')).toBeVisible();
  const player = within(screen.getByRole('contentinfo', { name: 'Player' }));
  for (const name of ['Previous sample', 'Play', 'Next sample']) {
    expect(player.getByRole('button', { name })).toBeDisabled();
  }
  expect(screen.queryByText('piano.wav')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Discover' }));
  expect(screen.getByText('0 samples')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Sound Map' }));
  expect(screen.getByRole('region', { name: 'Sound connections' })).toHaveTextContent('No matching samples');
  expect(usePlayerStore.getState().currentId).toBeNull();
});

it('requires both a matching sound and a matching edge for a related clip', () => {
  useGraphStore.getState().addNodes([clip('first', ['piano']), clip('second', ['piano']), clip('third', ['piano']), clip('piano.wav')]);
  useGraphStore.getState().setEdges([
    { id: 'a', kind: 'similar', source: 'first', target: 'second', weight: .8, evidence: [] },
    { id: 'b', kind: 'similar', source: 'second', target: 'third', weight: .8, evidence: [] },
    { id: 'c', kind: 'title', source: 'first', target: 'third', weight: .9, evidence: [] },
    { id: 'd', kind: 'similar', source: 'first', target: 'piano.wav', weight: .9, evidence: [] },
  ]);
  useUiStore.getState().setFilter({ reliableSounds: true, sounds: ['piano'], edgeKinds: ['similar'] });
  render(<Observatory graph={null} onSwitch={() => {}} />);
  expect(within(screen.getByRole('listbox', { name: 'Graph nodes' })).getAllByRole('option')).toHaveLength(3);
  const related = within(screen.getByRole('heading', { name: 'Related sounds' }).closest('aside')!);
  expect(related.getByText('second')).toBeVisible();
  expect(related.queryByText('third')).toBeNull();
  expect(related.queryByText('piano.wav')).toBeNull();
});

it('collapses the 3D legend without losing its filter and can center the active file', () => {
  useUiStore.setState({ selectedId: readme.id });
  render(<Observatory graph={null} onSwitch={() => {}} />);
  const toggle = screen.getByRole('button', { name: /^Groups/ });
  const groupName = /^Cluster 1/;
  fireEvent.click(screen.getByRole('button', { name: groupName }));
  expect(useUiStore.getState().filter.clusters).toEqual([0]);
  fireEvent.click(toggle);
  expect(screen.queryByRole('button', { name: groupName })).toBeNull();
  fireEvent.click(toggle);
  expect(screen.getByRole('button', { name: groupName })).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(screen.getByRole('button', { name: 'Center on selection' }));
  expect(useUiStore.getState().cameraCommand).toMatchObject({ kind: 'frameNode', ids: [readme.id] });
  act(() => useUiStore.setState({ dims: 2 }));
  expect(screen.queryByRole('button', { name: 'Center on selection' })).toBeNull();
  expect(screen.getByRole('button', { name: groupName })).toHaveAttribute('aria-pressed', 'true');
});

it('keeps Center on selection from interrupting a jump to a search result', () => {
  useUiStore.setState({ selectedId: readme.id });
  render(<Observatory graph={null} onSwitch={() => {}} />);
  const center = screen.getByRole('button', { name: 'Center on selection' });
  act(() => {
    useUiStore.getState().sendCamera('frameNode', ['next']);
    useUiStore.getState().setPendingFocus({ id: 'next' });
  });
  expect(center).toBeDisabled();
  fireEvent.click(center);
  expect(useUiStore.getState().cameraCommand?.ids).toEqual(['next']);
  act(() => useUiStore.getState().setPendingFocus(null));
  expect(center).toBeEnabled();
});

it('follows an incremental import and leaves Discover when the last audio file is removed', () => {
  render(<Observatory graph={<button>Canvas control</button>} onSwitch={() => {}} />);
  expect(screen.getByRole('button', { name: 'Graph' })).toHaveAttribute('aria-current', 'page');
  act(() => useGraphStore.getState().addNodes([audio]));
  expect(screen.getByRole('button', { name: 'Library' })).toHaveAttribute('aria-current', 'page');
  expect(screen.getByText('Canvas control').closest('[inert]')).not.toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Discover' }));
  act(() => useGraphStore.getState().removeNodes([audio.id]));
  expect(screen.getByRole('button', { name: 'Graph' })).toHaveAttribute('aria-current', 'page');
  expect(screen.getByText('Canvas control').closest('[inert]')).toBeNull();
});

it('preserves an explicit view while the first sound is loading', () => {
  render(<Observatory graph={null} onSwitch={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: 'Export' }));
  act(() => useGraphStore.getState().addNodes([audio]));
  expect(screen.getByRole('main').closest('[data-view]')).toHaveAttribute('data-view', 'Export');
});
