// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { DocNode } from '../../model/types';
import { useGraphStore } from '../../store/graphStore';
import { beginMusicJob, cancelAllMusicJobs, setPendingAudioTags } from '../../store/musicJobs';
import { clearRuntimeStores } from '../../store/runtimeStores';
import { DEFAULT_FILTER, useUiStore } from '../../store/uiStore';
import { resetPlayer, usePlayerStore } from '../music/player';
import Observatory from './Observatory';

const readme: DocNode = {
  id: 'note', title: 'Readme', kind: 'document', fileType: 'txt', topics: [], entities: [], keywords: [],
  wordCount: 20, cluster: 0, degree: 0, status: 'ok',
};
const audio: DocNode = { ...readme, id: 'pad', title: 'Warm pad', fileType: 'audio' };

beforeEach(() => {
  useUiStore.setState({ selectedId: null, pendingFocus: null, cameraCommand: null, filter: DEFAULT_FILTER, dims: 3 });
  useGraphStore.getState().reset();
  useGraphStore.getState().addNodes([readme]);
});
afterEach(() => {
  cleanup();
  setPendingAudioTags(null);
  cancelAllMusicJobs();
  resetPlayer();
  clearRuntimeStores();
});

it('lets a pending sample play and stay organized when its tags arrive', () => {
  const saved = { ...audio, id: 'saved', title: 'Saved pad' };
  useGraphStore.getState().addNodes([audio, saved]);
  useGraphStore.getState().setPhase('parsing');
  setPendingAudioTags(new Set([audio.id]));
  render(<Observatory graph={null} onSwitch={() => {}} />);
  const row = screen.getByRole('option', { name: /Warm pad/ });
  const list = within(screen.getByRole('listbox', { name: 'Graph nodes' }));
  expect(row).toHaveTextContent('Tagging…');
  expect(list.getByRole('option', { name: /Saved pad/ })).not.toHaveTextContent('Tagging…');
  expect(list.getByRole('option', { name: /Readme/ })).not.toHaveTextContent('Tagging…');
  fireEvent.click(list.getByRole('button', { name: 'Play Warm pad' }));
  expect(usePlayerStore.getState()).toMatchObject({ currentId: audio.id, command: { kind: 'play' } });
  const favorite = list.getByRole('button', { name: 'Favorite Warm pad' });
  fireEvent.click(favorite);
  fireEvent.click(screen.getByRole('button', { name: 'Add to crate' }));
  act(() => {
    beginMusicJob(audio.id);
    setPendingAudioTags(null);
    useGraphStore.getState().setPhase('ready');
  });
  expect(row).toHaveTextContent('Tagging…');
  act(() => useGraphStore.getState().patchNodes(new Map([[audio.id, {
    audio: { version: 2, durationSeconds: 6, analyzedSeconds: 6, notes: [], instruments: [], confirmedInstruments: ['flute'] },
  }]])));
  expect(row).not.toHaveTextContent('Tagging…');
  expect(row).toHaveTextContent('flute');
  expect(favorite).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByRole('button', { name: 'Remove from crate' })).toHaveAttribute('aria-pressed', 'true');
  expect(usePlayerStore.getState().currentId).toBe(audio.id);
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
