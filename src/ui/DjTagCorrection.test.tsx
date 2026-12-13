// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import DjTagCorrection from './DjTagCorrection';
import type { DocNode } from '../model/types';
import { useGraphStore } from '../store/graphStore';

const setAudioDjTags = vi.hoisted(() => vi.fn());
vi.mock('../pipeline/coordinatorLazy', () => ({ setAudioDjTags }));
afterEach(() => {
  cleanup();
  setAudioDjTags.mockReset();
  useGraphStore.getState().reset();
});

it.each([
  { source: [], override: undefined },
  { source: ['piano'], override: undefined },
  { source: ['piano'], override: ['voice'] },
])('resets DJ sources $source while respecting instrument override $override', async ({ source, override }) => {
  const node = { id: 'clip', audio: {
    confirmedInstruments: override ?? [...source], confirmedDjTags: { source, production: ['kick'], character: [] },
    soundProfile: { djTags: [{ group: 'source', label: 'guitar' }, { group: 'production', label: 'snare' }] },
  } } as unknown as DocNode;
  const store = useGraphStore.getState();
  store.addNodes([node]);
  store.setPhase('ready');
  setAudioDjTags.mockImplementationOnce(async () => {
    store.patchNodes(new Map([[node.id, { audio: { ...node.audio!, confirmedInstruments: override, confirmedDjTags: undefined } }]]));
    return true;
  });
  render(<DjTagCorrection node={node}/>);
  expect(screen.getByLabelText('piano')).toHaveProperty('checked', !override && source.length > 0);
  expect(screen.getByLabelText('kick')).toHaveProperty('checked', true);
  fireEvent.click(screen.getByText('Use automatic DJ tags'));
  await screen.findByText('Automatic DJ tags restored.');
  expect(setAudioDjTags).toHaveBeenCalledWith(node.id, undefined);
  expect(screen.getByLabelText('piano')).toHaveProperty('checked', false);
  expect(screen.getByLabelText('kick')).toHaveProperty('checked', false);
  expect(screen.getByLabelText('guitar')).toHaveProperty('checked', !override);
  expect(screen.getByLabelText('voice')).toHaveProperty('checked', !!override);
  expect(screen.getByLabelText('snare')).toHaveProperty('checked', true);
});

it('searches category aliases while retaining checked tags outside the search', () => {
  const node = {id:'clip', audio:{confirmedDjTags:{source:['voice'],production:['vocal chops'],character:[]}}} as unknown as DocNode;
  render(<DjTagCorrection node={node}/>);
  fireEvent.change(screen.getByRole('searchbox'),{target:{value:'reese'}});
  expect(screen.getByLabelText('reese bass')).toBeDefined();
  expect(screen.getByLabelText('vocal chops')).toHaveProperty('checked',true);
  expect(screen.queryByLabelText('riser')).toBeNull();
  fireEvent.change(screen.getByRole('searchbox'),{target:{value:'uplifter'}});
  expect(screen.getByLabelText('riser')).toBeDefined();
});
it('finds a merged tag by the old name and its aliases', () => {
  const node = {id:'clip', audio:{confirmedDjTags:{source:[],production:[],character:[]}}} as unknown as DocNode;
  render(<DjTagCorrection node={node}/>);
  for (const value of ['vocal harmony', 'harmony vocals']) {
    fireEvent.change(screen.getByRole('searchbox'),{target:{value}});
    expect(screen.getByLabelText('choir')).toBeDefined();
  }
  fireEvent.change(screen.getByRole('searchbox'),{target:{value:'303 bass'}});
  expect(screen.getByLabelText('acid synth')).toBeDefined();
  expect(screen.queryByLabelText('acid bass')).toBeNull();
});
it('lists rarely used tags only when searched for, or when already picked', () => {
  const node = {id:'clip', audio:{confirmedDjTags:{source:['cello'],production:[],character:[]}}} as unknown as DocNode;
  render(<DjTagCorrection node={node}/>);
  expect(screen.getByLabelText('kick')).toBeDefined();
  expect(screen.queryByLabelText('oboe')).toBeNull();
  expect(screen.queryByLabelText('rolling')).toBeNull();
  expect(screen.getByLabelText('staccato')).toBeDefined();
  expect(screen.queryByLabelText('syncopated')).toBeNull();
  expect(screen.getByLabelText('cello')).toHaveProperty('checked',true);
  fireEvent.change(screen.getByRole('searchbox'),{target:{value:'oboe'}});
  expect(screen.getByLabelText('oboe')).toBeDefined();
});
it('finds a tag by the name it shows on screen', () => {
  render(<DjTagCorrection node={{id:'clip', audio:{}} as unknown as DocNode}/>);
  for (const shown of ['brass', 'wet', 'downlifter']) {
    fireEvent.change(screen.getByRole('searchbox'),{target:{value:shown}});
    expect(screen.getByLabelText(shown)).toBeDefined();
  }
});
