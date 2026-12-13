// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react';
import DjTagCorrection from './DjTagCorrection';
import type { DocNode } from '../model/types';
import { useGraphStore } from '../store/graphStore';
import { loadAstraState, useAstraTags } from '../store/astraTags';
import { useSettingsStore } from '../store/settingsStore';
import { TAGGER_REVISION } from '../audio/tagger';

const setAudioDjTags = vi.hoisted(() => vi.fn());
vi.mock('../pipeline/coordinatorLazy', () => ({ setAudioDjTags }));
afterEach(() => {
  cleanup();
  setAudioDjTags.mockReset();
  useGraphStore.getState().reset();
  useAstraTags.setState(loadAstraState(null));
  useSettingsStore.setState({ showHiddenSoundTags: true });
});

it('keeps corrections when turning automatic DJ tags into a saved list', async () => {
  const at = '2026-12-13T09:00:00Z';
  const node = { id: 'clip', audio: {
    durationSeconds: 12, instruments: [],
    soundProfile: { djTags: [{ group: 'source', label: 'guitar' }, { group: 'production', label: 'snare' },
      { group: 'production', label: 'riser' }] },
    soundTagFixes: [
      { dimension: 'source', label: 'guitar', action: 'replace', to: { dimension: 'source', label: 'piano' }, at },
      { dimension: 'effect', label: 'snare', action: 'remove', at },
    ],
  } } as unknown as DocNode;
  useGraphStore.getState().setPhase('ready');
  setAudioDjTags.mockResolvedValueOnce(true);
  render(<DjTagCorrection node={node}/>);
  expect(screen.getByLabelText('guitar')).not.toBeChecked();
  expect(screen.getByLabelText('piano')).toBeChecked();
  expect(screen.getByLabelText('snare')).not.toBeChecked();
  fireEvent.click(screen.getByText('Save DJ tags'));
  await screen.findByText('Your DJ tags are saved.');
  expect(setAudioDjTags).toHaveBeenCalledWith('clip', { source: ['piano'], production: ['riser'], character: [] });
});

it('saves the displayed tagger decisions and leaves unrelated DJ estimates in place', async () => {
  const node = { id: 'clip', audio: {
    durationSeconds: 4, instruments: [],
    soundProfile: { djTags: [
      { group: 'source', label: 'acoustic guitar', model: 'Trained head', score: .9 },
      { group: 'production', label: 'riser', model: 'Trained head', score: .9 },
    ] },
    tagger: { revision: TAGGER_REVISION, windows: 1, scores: { 'cat:guitar': 0, 'cat:cymbal': .9 } },
  } } as unknown as DocNode;
  useGraphStore.getState().setPhase('ready');
  setAudioDjTags.mockResolvedValueOnce(true);
  render(<DjTagCorrection node={node}/>);
  expect(screen.getByLabelText('guitar')).not.toBeChecked();
  expect(screen.getByLabelText('cymbal')).toBeChecked();
  fireEvent.click(screen.getByLabelText('piano'));
  fireEvent.click(screen.getByText('Save DJ tags'));
  await screen.findByText('Your DJ tags are saved.');
  expect(setAudioDjTags).toHaveBeenCalledWith('clip', {
    source: ['piano'], production: ['riser', 'cymbal'], character: [],
  });
});

it('keeps legacy estimates of manual-only labels unchecked until the listener picks them', () => {
  const node = { id: 'clip', audio: {
    durationSeconds: 8, instruments: [],
    soundProfile: { character: ['distorted'], djTags: [
      { group: 'production', label: 'reverse impact', score: .95 },
      { group: 'character', label: 'saturated', score: .95 },
    ] },
  } } as unknown as DocNode;
  render(<DjTagCorrection node={node}/>);
  for (const label of ['reverse effect', 'distorted']) {
    const pick = screen.getByLabelText(label);
    expect(pick).not.toBeChecked();
    fireEvent.click(pick);
    expect(pick).toBeChecked();
  }
});

it('never saves a blocked prompt as a listener correction when editing a different tag', async () => {
  const node = { id: 'clip', audio: {
    durationSeconds: 8, instruments: [],
    soundProfile: { character: ['dry'], djTags: [
      { group: 'character', label: 'filtered', model: 'Music CLAP', score: .95 },
      { group: 'character', label: 'syncopated', model: 'Music CLAP', score: .95 },
      { group: 'production', label: 'texture', model: 'Music CLAP', score: .95 },
      { group: 'production', label: 'ambience', model: 'Music CLAP', score: .95 },
      { group: 'production', label: 'synth stab', model: 'Trained head', score: .95 },
    ] },
  } } as unknown as DocNode;
  useGraphStore.getState().setPhase('ready');
  setAudioDjTags.mockResolvedValueOnce(true);
  render(<DjTagCorrection node={node}/>);
  for (const label of ['dry', 'filtered', 'atmospheric pad', 'ambience']) {
    expect(screen.getByLabelText(label)).not.toBeChecked();
  }
  expect(screen.queryByLabelText('syncopated')).toBeNull();
  expect(screen.getByLabelText('synth hit')).toBeChecked();
  fireEvent.click(screen.getByLabelText('piano'));
  fireEvent.click(screen.getByText('Save DJ tags'));
  await screen.findByText('Your DJ tags are saved.');
  expect(setAudioDjTags).toHaveBeenCalledWith('clip', {
    source: ['piano'], production: ['synth hit'], character: [],
  });
});

it('preselects displayed ambience and drums even when only their children have direct evidence', () => {
  const node = { id: 'clip', audio: {
    durationSeconds: 1, instruments: [],
    soundProfile: { djTags: [{ group: 'production', label: 'snare', model: 'Trained head', score: .95 }] },
    tagger: { revision: TAGGER_REVISION, windows: 1, scores: { 'cat:rain ambience': .95 } },
  } } as unknown as DocNode;
  const view = render(<DjTagCorrection node={node}/>);
  for (const label of ['rain ambience', 'ambience', 'snare', 'drums']) {
    expect(screen.getByLabelText(label)).toBeChecked();
  }
  const audio = { ...node.audio!, tagger: {
    revision: TAGGER_REVISION, windows: 1, scores: { 'cat:drums': 0, 'cat:rain ambience': 0 },
  } };
  view.rerender(<DjTagCorrection node={{ ...node, audio }}/>);
  expect(screen.getByLabelText('snare')).toBeChecked();
  expect(screen.getByLabelText('drums')).not.toBeChecked();
  expect(screen.getByLabelText('ambience')).not.toBeChecked();
});

it('leaves a rejected instrument unchecked even if the production model used an old alias', () => {
  const node = { id: 'clip', audio: {
    durationSeconds: 4, instruments: [],
    soundProfile: { djTags: [{ group: 'production', label: 'closed hi-hat', model: 'Trained head', score: .95 }] },
    soundReviews: [{ dimension: 'source', labelId: 'hi-hat', decision: 'rejected',
      at: '2026-12-13T09:00:00Z', scope: 'track', evidenceRunId: 'r' }],
  } } as unknown as DocNode;
  render(<DjTagCorrection node={node}/>);
  expect(screen.getByLabelText('hi-hat')).not.toBeChecked();
});

it.each(['cymbal', 'cymbals', 'hi-hat', 'bongo'])('preserves a confirmed %s when saving an unrelated change', async label => {
  const choice = label === 'cymbals' ? 'cymbal' : label;
  const node = { id: 'clip', audio: {
    durationSeconds: 12, instruments: [], confirmedInstruments: [label],
  } } as unknown as DocNode;
  useGraphStore.getState().setPhase('ready');
  setAudioDjTags.mockResolvedValueOnce(true);
  render(<DjTagCorrection node={node}/>);
  expect(screen.getByLabelText(choice)).toBeChecked();
  expect(screen.queryByLabelText(`Keep ${label}`)).toBeNull();
  fireEvent.click(screen.getByLabelText('piano'));
  fireEvent.click(screen.getByText('Save DJ tags'));
  await screen.findByText('Your DJ tags are saved.');
  expect(setAudioDjTags).toHaveBeenCalledWith('clip', { source: ['piano'], production: [choice], character: [] });
});

it('keeps other confirmed instruments separate and sends only explicit removals', async () => {
  const clip = (confirmedInstruments: string[]) => ({ id: 'clip', audio: {
    durationSeconds: 12, instruments: [], confirmedInstruments,
  } } as unknown as DocNode);
  useGraphStore.getState().setPhase('ready');
  setAudioDjTags.mockResolvedValue(true);
  const view = render(<DjTagCorrection node={clip(['harpsichord'])}/>);
  fireEvent.click(screen.getByText('Correct DJ tags'));
  const keep = screen.getByRole('checkbox', { name: 'Keep harpsichord' });
  expect(keep).toBeChecked();
  keep.focus();
  expect(keep).toHaveFocus();
  fireEvent.click(screen.getByLabelText('kick'));
  fireEvent.click(screen.getByText('Save DJ tags'));
  await screen.findByText('Your DJ tags are saved.');
  const tags = { source: [], production: ['kick'], character: [] };
  expect(setAudioDjTags).toHaveBeenCalledWith('clip', tags);

  fireEvent.click(keep);
  expect(keep).not.toBeChecked();
  fireEvent.click(screen.getByLabelText('kick'));
  view.rerender(<DjTagCorrection node={clip(['harpsichord', 'bagpipes'])}/>);
  expect(screen.getByRole('checkbox', { name: 'Keep bagpipes' })).toBeChecked();
  fireEvent.click(screen.getByText('Save DJ tags'));
  await waitFor(() => expect(setAudioDjTags).toHaveBeenLastCalledWith('clip', tags, ['harpsichord']));
});

it('preselects an active water answer only for eligible short clips', () => {
  const clip = (durationSeconds: number) => ({ id: 'clip', audio: { durationSeconds, instruments: [] } }) as unknown as DocNode;
  useAstraTags.setState({ consent: 'on', mode: 'primary', allLabels: false, localShort: false, results: {
    clip: { at: 1, model: 'astra', checked: {}, extras: {}, primary: ['water ambience'] },
  } });
  const view = render(<DjTagCorrection node={clip(2.25)} />);
  expect(screen.getByLabelText('water ambience')).toBeChecked();
  view.rerender(<DjTagCorrection node={clip(2.251)} />);
  expect(screen.getByLabelText('water ambience')).not.toBeChecked();
  view.rerender(<DjTagCorrection node={clip(1)} />);
  expect(screen.getByLabelText('water ambience')).toBeChecked();
  act(() => useAstraTags.getState().setConsent('off'));
  expect(screen.getByLabelText('water ambience')).not.toBeChecked();
});

it('applies incoming primary tags without overwriting an unsaved choice', () => {
  const node = { id: 'clip', audio: {
    durationSeconds: 12, instruments: [], soundProfile: { djTags: [{ group: 'source', label: 'drums' }] },
  } } as unknown as DocNode;
  render(<DjTagCorrection node={node}/>);
  expect(screen.getByLabelText('drums')).toBeChecked();
  const answer = (primary: string[]) => act(() => useAstraTags.setState({
    consent: 'on', mode: 'primary', results: { clip: { at: 1, model: 'astra', checked: {}, extras: {}, primary } },
  }));
  answer(['siren']);
  expect(screen.getByLabelText('drums')).not.toBeChecked();
  expect(screen.getByLabelText('siren')).toBeChecked();
  fireEvent.click(screen.getByLabelText('piano'));
  answer(['drums']);
  expect(screen.getByLabelText('piano')).toBeChecked();
  expect(screen.getByLabelText('drums')).not.toBeChecked();
  expect(screen.getByLabelText('siren')).toBeChecked();
});

it('follows new automatic answers and corrections after a reset without saving stale tags', async () => {
  const audio = { durationSeconds: 12, instruments: [], soundProfile: { djTags: [{ group: 'source', label: 'drums' }] } };
  const node = { id: 'clip', audio: { ...audio, confirmedDjTags: { source: ['guitar'], production: [], character: [] } } } as unknown as DocNode;
  const store = useGraphStore.getState();
  store.addNodes([node]);
  store.setPhase('ready');
  setAudioDjTags.mockImplementationOnce(async () => {
    store.patchNodes(new Map([[node.id, { audio: { ...node.audio!, confirmedDjTags: undefined } }]]));
    return true;
  }).mockResolvedValueOnce(true);
  render(<DjTagCorrection node={node} />);
  fireEvent.click(screen.getByLabelText('piano'));
  fireEvent.click(screen.getByText('Use automatic DJ tags'));
  await screen.findByText('Automatic DJ tags restored.');
  expect(screen.getByLabelText('piano')).not.toBeChecked();
  expect(screen.getByLabelText('drums')).toBeChecked();
  act(() => useAstraTags.setState({ consent: 'on', mode: 'primary', results: {
    clip: { at: 1, model: 'astra', checked: {}, extras: {}, primary: ['siren'] },
  } }));
  expect(screen.getByLabelText('siren')).toBeChecked();
  expect(screen.getByLabelText('drums')).not.toBeChecked();
  act(() => store.patchNodes(new Map([[node.id, { audio: {
    ...useGraphStore.getState().nodes[0].audio!,
    soundTagFixes: [{ dimension: 'effect', label: 'siren', action: 'remove', at: '2026-12-13T00:00:00Z' }],
  } }]])));
  expect(screen.getByLabelText('siren')).not.toBeChecked();
  fireEvent.click(screen.getByLabelText('organ'));
  fireEvent.click(screen.getByText('Save DJ tags'));
  await screen.findByText('Your DJ tags are saved.');
  expect(setAudioDjTags).toHaveBeenLastCalledWith('clip', { source: ['organ'], production: [], character: [] });
});

it('refreshes hidden local and primary estimates while retaining confirmed tags', () => {
  const node = { id: 'clip', audio: {
    durationSeconds: 12, instruments: [],
    soundProfile: { djTags: [{ group: 'source', label: 'cello' }, { group: 'production', label: 'brass synth' }] },
    soundTagFixes: [{ dimension: 'source', label: 'oboe', action: 'keep', at: '2026-12-13T00:00:00Z' }],
  } } as unknown as DocNode;
  useAstraTags.setState({ consent: 'on', mode: 'primary', allLabels: true, results: {
    clip: { at: 1, model: 'astra', checked: {}, extras: {}, primary: ['cowbell'] },
  } });
  render(<DjTagCorrection node={node} />);
  fireEvent.click(screen.getByText('Correct DJ tags'));
  expect(screen.getByText(/Search all 172 sound categories, including 34/)).toBeVisible();
  for (const label of ['cello', 'brass synth', 'cowbell', 'oboe']) expect(screen.getByLabelText(label)).toBeChecked();
  act(() => useSettingsStore.getState().setShowHiddenSoundTags(false));
  expect(screen.queryByLabelText('cello')).toBeNull();
  expect(screen.queryByLabelText('brass synth')).toBeNull();
  expect(screen.queryByLabelText('cowbell')).toBeNull();
  expect(screen.getByLabelText('oboe')).toBeChecked();
  act(() => useSettingsStore.getState().setShowHiddenSoundTags(true));
  for (const label of ['cello', 'brass synth', 'cowbell', 'oboe']) expect(screen.getByLabelText(label)).toBeChecked();
});

it.each([
  { source: [], override: undefined },
  { source: ['piano'], override: undefined },
  { source: ['piano'], override: ['voice'] },
])('resets DJ sources $source while respecting instrument override $override', async ({ source, override }) => {
  const node = { id: 'clip', audio: {
    version: 2, durationSeconds: 4, analyzedSeconds: 4, instruments: [], notes: [],
    confirmedInstruments: override ?? [...source], confirmedDjTags: { source, production: ['kick'], character: [] },
    soundProfile: { version: 1, roles: [], models: [], character: [], disagreement: false, djTags: [
      { group: 'source', label: 'guitar', score: .8 }, { group: 'production', label: 'snare', score: .7 },
    ] },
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
