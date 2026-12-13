// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { DocNode } from '../model/types';
import MusicFeatures from './MusicFeatures';
import { createRecognition, recordEvidence } from '../audio/recognition';
import { beginMusicJob, finishMusicJob } from '../store/musicJobs';
import { useSettingsStore } from '../store/settingsStore';
import { useGraphStore } from '../store/graphStore';
import { useAstraTags } from '../store/astraTags';
import { ASTRA_MODEL } from '../ai/astraTagCheck';
import { TAGGER_REVISION } from '../audio/tagger';
function renderExpanded(ui: Parameters<typeof render>[0]) {
  const view = render(ui);
  const details = screen.queryByText('Technical details');
  if (details) fireEvent.click(details);
  fireEvent.click(screen.getByText('Track actions'));
  return view;
}
afterEach(() => { cleanup(); useSettingsStore.getState().setMusicAnalysisMode('full'); });
it.each([
  ['Bleacher_D#m_130.wav', 'D♯ minor', 'E♭ minor'],
  ['Clip_Ebm_130.wav', 'E♭ minor', 'D♯ minor'],
])('keeps the file name key spelling for %s when the audio agrees', (path, label, otherSpelling) => {
  const audio = { ...node.audio!, key: { tonic: 3, mode: 'minor' as const, strength: .8 }, tempo: { bpm: 130, confidence: .9 }, detectedPitch: { pitchClass: 3, confidence: .9 } };
  renderExpanded(<MusicFeatures node={{ ...node, path, audio }} />);
  expect(screen.getByText(label, { selector: 'dd' })).toBeVisible();
  expect(screen.queryByText(/^audio /, { selector: 'small' })).toBeNull();
  expect(screen.queryByText(new RegExp(otherSpelling))).toBeNull();
  expect(audio.key).toEqual({ tonic: 3, mode: 'minor', strength: .8 });
});
it('drops the filename D-sharp minor when the audio hears a different key, and shows the audio key', () => {
  render(<MusicFeatures node={{ ...node, path: 'SHADOW_UK1_Melodic_Loop_Bleacher_D#m_130.wav', audio: { ...node.audio!, key: { tonic: 4, mode: 'minor', strength: .8 } } }} />);
  expect(screen.getByText('E minor', { selector: 'dd' })).toBeVisible();
  expect(screen.queryByText('D♯ minor', { selector: 'dd' })).toBeNull();
  expect(screen.queryByText('from name', { selector: 'dt small' })).toBeNull();
});
it('shows the automatic synth label with uncertainty without requiring a confirmation', () => {
  renderExpanded(<MusicFeatures node={{ ...node, audio: { ...node.audio!, instruments: [{ label: 'synthesizer', score: 0.39, status: 'possible' }, { label: 'trumpet', score: 0.376, status: 'possible' }], instrumentPrediction: { label: 'synthesizer', score: 0.39, margin: 0.014 } } }} />);
  expect(screen.getByRole('heading', { name: 'Estimated instrument' })).toBeVisible();
  expect(screen.getByText('synthesizer', { selector: 'p' })).toBeVisible();
  expect(screen.getByText(/Automatically classified from the audio.*Uncertain/)).toBeVisible();
  expect(screen.queryByText('Confirmed by you. These instruments are used for connections.')).toBeNull();
});
it('clearly distinguishes confirmed instruments from model guesses', () => {
  renderExpanded(<MusicFeatures node={{ ...node, audio: { ...node.audio!, confirmedInstruments: ['synthesizer'] } }} />);
  expect(screen.getByText('synthesizer', { selector: '.sound-tag--confirmed > span:not(.sr-only):not(.sound-tag__mark)' })).toBeVisible();
  expect(screen.queryByText('trumpet', { selector: 'span' })).toBeNull();
  expect(screen.queryByRole('region', { name: 'Other model guesses' })).toBeNull();
});
it('updates the confirmed summary after a later rejection', () => {
  renderExpanded(<MusicFeatures node={{ ...node, audio: { ...node.audio!, confirmedInstruments: ['synthesizer', 'trumpet'], soundReviews: [{ labelId: 'synthesizer', dimension: 'source', decision: 'rejected', scope: 'track', at: '2026-10-03T00:00:00Z', evidenceRunId: 'run' }] } }} />);
  expect(screen.getByText('trumpet', { selector: '.sound-tag--confirmed > span:not(.sr-only):not(.sound-tag__mark)' })).toBeVisible();
  expect(screen.queryByText('synthesizer', { selector: '.sound-tag > span' })).toBeNull();
  expect(screen.queryByText('synthesizer', { selector: '.dj-tag-groups .chip' })).toBeNull();
  expect(screen.getByText('trumpet', { selector: '.sound-tag > span:not(.sr-only):not(.sound-tag__mark):not(.sound-tag__note)' })).toBeVisible();
});
it('keeps name-derived instruments after an unsure machine-label review', () => {
  renderExpanded(<MusicFeatures node={{ ...node, path: 'Piano Loop.wav', audio: { ...node.audio!, soundReviews: [{ labelId: 'oboe', dimension: 'source', decision: 'uncertain', scope: 'track', at: '2026-10-03T00:00:00Z', evidenceRunId: 'run' }] } }} />);
  expect(within(screen.getByRole('region', { name: 'Sound identification' })).getByText('piano')).toBeVisible();
});
const node: DocNode = { id: 'track', kind: 'document', title: 'Track', fileType: 'audio', topics: [], entities: [], keywords: [], wordCount: 0, cluster: 0, degree: 0, status: 'ok', audio: { version: 2, durationSeconds: 180, analyzedSeconds: 60, notes: [], instrumentScan: { complete: true, analyzedSeconds: 180, windows: 35 }, instruments: [{ label: 'trumpet', status: 'likely', score: .9, segments: [{ start: 70, end: 80, score: .9 }] }, { label: 'cello', status: 'possible', score: .5 }] } };
it('shows the playable length while a preview is still being analyzed', () => {
  const clip = { ...node, audio: { ...node.audio!, durationSeconds: 0, stage: 'preview' as const } };
  const view = render(<MusicFeatures node={clip} />);
  expect(screen.getByText('Length').nextElementSibling).toHaveTextContent('—');
  view.rerender(<MusicFeatures node={clip} playbackDuration={0.43} />);
  expect(screen.getByText('Length').nextElementSibling).toHaveTextContent('0.4 s');
});
it('shows whole-track coverage and lets listeners verify the strongest instrument passage', () => {
  useGraphStore.getState().setPhase('ready');
  const seek = vi.fn();
  renderExpanded(<MusicFeatures node={node} onSeek={seek} />);
  expect(screen.getByText('Full-track instrument scan: 3:00 of 3:00.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Listen for trumpet at 1:10' }));
  expect(seek).toHaveBeenCalledWith(70);
  expect(screen.getByText('Possible instruments (1)')).toBeTruthy();
  expect(screen.getByText('Weaker detections. These do not create instrument links.')).toBeTruthy();
});

it('keeps other model guesses inside Technical details until it is opened', () => {
  const soundProfile = { version: 1 as const, character: [], roles: [], models: [], disagreement: false, djTags: [
    { group: 'production' as const, label: 'drum loop', score: .4 }, { group: 'character' as const, label: 'rhythmic_stabs', score: .4 },
  ] };
  render(<MusicFeatures node={{ ...node, audio: { ...node.audio!, soundProfile } }} />);
  const guesses = screen.getByRole('region', { name: 'Other model guesses' });
  expect(guesses).not.toBeVisible();
  expect(guesses.closest('details')).toBe(screen.getByText('Technical details').closest('details'));
  fireEvent.click(screen.getByText('Technical details'));
  expect(guesses).toBeVisible();
  expect(screen.getByText('drum loop', { selector: '.chip--guess' })).toBeVisible();
});

it('shows a weak synth suggestion immediately instead of claiming nothing was detected', () => {
  renderExpanded(<MusicFeatures node={{ ...node, audio: { ...node.audio!, instruments: [{ label: 'synthesizer', score: 0.115, status: 'possible' }] } }} />);
  expect(screen.getByRole('heading', { name: 'Suggested instruments' })).toBeTruthy();
  expect(screen.getByText('synthesizer', { selector: 'span' })).toBeVisible();
  expect(screen.getByText(/Low-confidence suggestions/)).toBeVisible();
  expect(screen.queryByText('None identified confidently.')).toBeNull();
});
it('explains the alternative tempo for a short clip', () => {
  renderExpanded(<MusicFeatures node={{ ...node, audio: { ...node.audio!, tempo: { bpm: 70, confidence: 0.75, alternatives: [140] } } }} />);
  expect(screen.getByText('70 BPM')).toBeVisible();
  expect(screen.getByText(/140.0 BPM may also fit at half or double time/)).toBeVisible();
});
it('lists no alternative tempo for a clip under two seconds, which has no tempo to show', () => {
  renderExpanded(<MusicFeatures node={{ ...node, audio: { ...node.audio!, durationSeconds: 1.2, analyzedSeconds: 1.2, tempo: { bpm: 70, confidence: 0.75, alternatives: [140] } } }} />);
  expect(screen.getByText('Tempo').nextElementSibling).toHaveTextContent('—');
  expect(screen.queryByText('70 BPM')).toBeNull();
  expect(screen.queryByText(/may also fit at half or double time/)).toBeNull();
});
it('lists no alternative tempo for a one-shot of two seconds or more either', () => {
  renderExpanded(<MusicFeatures node={{ ...node, path: 'Pack/One Shots/Bell.wav', audio: { ...node.audio!, durationSeconds: 4, analyzedSeconds: 4, tempo: { bpm: 70, confidence: 0.75, alternatives: [140] } } }} />);
  expect(screen.getByText('Tempo').nextElementSibling).toHaveTextContent('—');
  expect(screen.queryByText(/may also fit at half or double time/)).toBeNull();
});
it('shows the detected pitch without inventing a major or minor mode', () => {
  renderExpanded(<MusicFeatures node={{ ...node, audio: { ...node.audio!, detectedPitch: { pitchClass: 2, confidence: 0.94 } } }} />);
  expect(screen.getByText('Key')).toBeVisible();
  expect(screen.getByText(/Detected pitch: D/)).toBeVisible();
  expect(screen.getByText(/A repeated note alone cannot establish/)).toBeVisible();
});
it('shows name-derived features and marks the conflicting audio tempo', () => {
  renderExpanded(<MusicFeatures node={{ ...node, path: 'Synths/Action_Dm_140.wav', audio: { ...node.audio!, tempo: { bpm: 70, confidence: .75 }, key: { tonic: 2, mode: 'minor', strength: .7 } } }} />);
  expect(screen.getByText('140 BPM')).toBeVisible();
  expect(screen.getByText('D minor')).toBeVisible();
  expect(screen.getByText('audio 70', { selector: 'small' })).toBeVisible();
  expect(screen.queryByText('Key tonic from name')).toBeNull();
  expect(screen.queryByText(/Audio comparison/)).toBeNull();
  expect(screen.queryByText('View source names')).toBeNull();
  expect(screen.queryByText('Action_Dm_140')).toBeNull();
});
it('attributes the added music model instead of presenting it as a confirmed label', () => {
  renderExpanded(<MusicFeatures node={{ ...node, audio: { ...node.audio!, instruments: [], instrumentPrediction: { label: 'synthesizer', score: .56, margin: .2, model: 'MTG-Jamendo' } } }} />);
  expect(screen.getByText(/Music model: MTG-Jamendo/)).toBeVisible();
});

it('labels sampled coverage truthfully and keeps the analysis mode out of Track actions', () => {
  useGraphStore.getState().setPhase('ready');
  renderExpanded(<MusicFeatures node={{...node,audio:{...node.audio!,instrumentScan:{complete:true,mode:'fast',analyzedSeconds:30,windows:3}}}} />);
  expect(screen.queryByRole('combobox',{name:'Music analysis mode'})).toBeNull();
  expect(screen.getByText('Sampled instrument scan: 0:30 of 3:00.')).toBeVisible();
  expect(screen.queryByText(/Full-track instrument scan/)).toBeNull();
});
it('distinguishes active verification from an interrupted saved preview', () => {
  useGraphStore.getState().setPhase('parsing');
  const {rerender}=renderExpanded(<MusicFeatures node={{...node,audio:{...node.audio!,stage:'preview'}}} />);
  expect(screen.getByText(/Quick estimate — still checking/)).toBeVisible();
  expect(screen.queryByText(/Analysis: partial/)).toBeNull();
  useGraphStore.getState().setPhase('ready');
  rerender(<MusicFeatures node={{...node,audio:{...node.audio!,stage:'preview'}}} />);
  expect(screen.getByText(/Quick estimate only\. Reanalyze to finish/)).toBeVisible();
});
it('names a partial analysis while the quick pass is still open after a model fails', () => {
  useGraphStore.getState().setPhase('ready');
  const controller = beginMusicJob(node.id);
  const recognition = createRecognition(3, 'fast');
  try {
    const view = renderExpanded(<MusicFeatures node={{ ...node, audio: { ...node.audio!, stage: 'preview', recognition } }} />);
    expect(screen.getByText(/Quick estimate — still checking/)).toBeVisible();
    expect(screen.queryByText(/Analysis: partial/)).toBeNull();
    recognition.jobs.find(entry => entry.modelId === 'clap')!.status = 'failed';
    view.rerender(<MusicFeatures node={{ ...node, audio: { ...node.audio!, stage: 'preview', recognition } }} />);
    expect(screen.getByText(/Analysis: partial/)).toBeVisible();
    expect(screen.getByText(/still checking in the background/)).toBeVisible();
  } finally {
    finishMusicJob(node.id, controller);
  }
});

it('keeps explanations collapsed while showing the main musical values', () => {
  // The audio's 70 BPM estimate (half time) backs the 140 in the name, and its key agrees, so the name's values show.
  render(<MusicFeatures node={{ ...node, path: 'Synths/Action_Dm_140.wav', audio: { ...node.audio!, tempo: { bpm: 70, confidence: .9 }, key: { tonic: 2, mode: 'minor', strength: .7 } } }} />);
  expect(screen.getByText('140 BPM')).toBeVisible();
  expect(screen.getByText('D minor')).toBeVisible();
  expect(screen.getByText('Technical details').closest('details')).not.toHaveAttribute('open');
  expect(screen.getByRole('button', { name: 'All sound attributes' })).not.toBeVisible();
  fireEvent.click(screen.getByText('Track actions'));
  expect(screen.getByRole('button', { name: 'Reanalyze musical features' })).toHaveTextContent('Reanalyze');
});

it('keeps removed and rejected sounds out of filename hints, extra guesses and legacy instrument lists', () => {
  const at = '2026-11-01T00:00:00Z';
  renderExpanded(<MusicFeatures node={{ ...node, path: 'trumpet.wav', audio: { ...node.audio!,
    soundProfile: { version: 1, character: [], roles: [], models: [], disagreement: false,
      djTags: [{ group: 'source', label: 'trumpet', score: .45, model: 'Trained head' }] },
    soundTagFixes: [{ dimension: 'source', label: 'trumpet', action: 'remove', at }],
    soundReviews: [{ dimension: 'source', labelId: 'cello', decision: 'rejected', at, scope: 'track', evidenceRunId: 'r' }],
  } }} />);
  expect(screen.getByRole('region', { name: 'Sound identification' })).not.toHaveTextContent(/trumpet|cello/);
  expect(screen.queryByRole('region', { name: 'Other model guesses' })).toBeNull();
  expect(document.querySelector('.music-instruments')).toBeNull();
  expect(screen.getByRole('region', { name: 'All sound attributes' })).toHaveTextContent('removed by you');
});

it('closes a pending correction when switching to another clip with the same uncertain estimate', () => {
  useGraphStore.getState().setPhase('ready');
  const clip: DocNode = { ...node, audio: { ...node.audio!, soundProfile: {
    version: 1, character: [], roles: [], models: [], disagreement: false,
    djTags: [{ group: 'source', label: 'organ', score: .45, model: 'Trained head' }],
  } } };
  const { rerender } = render(<MusicFeatures node={clip} />);
  fireEvent.click(screen.getByRole('button', { name: 'Not sure? Fix organ' }));
  expect(screen.getByRole('group', { name: 'Fix organ' })).toBeVisible();
  rerender(<MusicFeatures node={{ ...clip, id: 'another' }} />);
  expect(screen.queryByRole('group', { name: 'Fix organ' })).toBeNull();
});

describe('Astra check in the Sounds row', () => {
  const clip: DocNode = { ...node, path: 'piano/snare.wav', title: 'snare.wav', audio: {
    version: 2, durationSeconds: 8, analyzedSeconds: 8, notes: [], instruments: [],
    soundProfile: { version: 1, character: [], roles: [], models: [], disagreement: false, djTags: [
      { group: 'source', label: 'synthesizer', score: .45, model: 'Trained head' },
      { group: 'source', label: 'organ', score: .95, model: 'Trained head (maybe)' },
      { group: 'production', label: 'kick', score: .8, model: 'Trained head' },
    ] },
  } };
  const result = (checked: Record<string, number>, extras: Record<string, number>) => ({
    [clip.id]: { at: 1, model: ASTRA_MODEL, checked, extras },
  });
  const sounds = () => within(screen.getByRole('region', { name: 'Sound identification' }));
  const at = '2026-10-03T00:00:00Z';
  beforeEach(() => {
    useAstraTags.setState({ session: { available: true, signedIn: true, limit: 200, remaining: 200 } });
  });
  afterEach(() => {
    useAstraTags.setState({ consent: 'unset', mode: 'primary', localShort: false, allLabels: false, results: {}, session: null });
  });

  it('shows the consent choice and keeps local tags while Astra is unset or off', () => {
    useGraphStore.getState().setPhase('ready');
    useAstraTags.setState({ consent: 'unset', results: result({ kick: .01 }, { flute: .9 }) });
    render(<MusicFeatures node={clip} />);
    expect(screen.getByRole('button', { name: 'Use Astra for tags' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Keep tags on this device' }));
    expect(useAstraTags.getState().consent).toBe('off');
    expect(sounds().getByText('kick')).toBeVisible();
    expect(sounds().queryByText('flute')).toBeNull();
  });

  it('keeps the local confidence and name source distinct from an Astra check', () => {
    useGraphStore.getState().setPhase('ready');
    useAstraTags.setState({ consent: 'on', mode: 'review', results: result(
      { synthesizer: .9, organ: .8, kick: .7, piano: .6, snare: .7 }, { flute: .95 }) });
    render(<MusicFeatures node={clip} />);
    for (const [label, note] of Object.entries({
      synthesizer: 'possible', organ: 'maybe', kick: 'likely', piano: 'folder', snare: 'filename',
    })) {
      const row = within(sounds().getByText(label).closest('li')!);
      expect(row.getByText(note)).toBeVisible();
      expect(row.getByText('Astra')).toBeVisible();
    }
    expect(sounds().getByRole('button', { name: 'Not sure? Fix organ' })).toBeVisible();
    const extra = sounds().getByText('flute').closest('li')!;
    expect(within(extra).getByText('Astra')).toBeVisible();
    expect(within(extra).queryByText('likely')).toBeNull();
  });

  it('falls back to the local tags when a saved check belongs to different audio', () => {
    const analysis = (hash: string) => ({ ...clip, audio: { ...clip.audio!, recognition: createRecognition(8, 'full', hash) } });
    useAstraTags.setState({ consent: 'on', mode: 'review', results: {
      [clip.id]: { ...result({ kick: .01 }, { flute: .8 })[clip.id], audioFingerprint: 'first' },
    } });
    const view = render(<MusicFeatures node={analysis('first')} />);
    expect(sounds().queryByText('kick')).toBeNull();
    expect(sounds().getByText('flute')).toBeVisible();
    view.rerender(<MusicFeatures node={analysis('second')} />);
    expect(sounds().getByText('kick')).toBeVisible();
    expect(sounds().queryByText('flute')).toBeNull();
  });

  it.each(['catalog', 'primary', 'review'] as const)('shows a %s hi-hat once and honors listener decisions across suggestion lists', mode => {
    useGraphStore.getState().setPhase('ready');
    const answer = mode === 'review' ? { extras: { 'hi-hat': .95 } } : { [mode]: ['hi-hat'] };
    useAstraTags.setState({ consent: 'on', mode, allLabels: true, results: {
      [clip.id]: { ...result({}, {})[clip.id], ...answer },
    } });
    // AudioSet calls this instrument source:hi-hat. The DJ picker uses effect:hi-hat.
    const audio = { ...clip.audio!, instruments: [{ label: 'hi-hat', score: .91 }, { label: 'flute', score: .78 }] };
    const view = render(<MusicFeatures node={{ ...clip, audio }} />);
    if (mode === 'catalog') {
      fireEvent.click(sounds().getByText('Astra suggestions (1)'));
      expect(sounds().getByRole('button', { name: 'Review hi-hat' })).toBeVisible();
    }
    expect(sounds().getAllByText('hi-hat')).toHaveLength(1);
    expect(sounds().getByText('flute')).toBeVisible();

    view.rerender(<MusicFeatures node={{ ...clip, audio: { ...audio,
      soundTagFixes: [{ dimension: 'effect', label: 'hi-hat', action: 'remove', at }],
    } }} />);
    expect(sounds().queryByText('hi-hat')).toBeNull();
    expect(sounds().getByText('flute')).toBeVisible();

    view.rerender(<MusicFeatures node={{ ...clip, audio: { ...audio,
      soundReviews: [{ dimension: 'source', labelId: 'hi-hat', decision: 'rejected', at, scope: 'track', evidenceRunId: 'r' }],
    } }} />);
    expect(sounds().queryByText('hi-hat')).toBeNull();
    expect(sounds().getByText('flute')).toBeVisible();

    view.rerender(<MusicFeatures node={{ ...clip, audio: { ...audio, confirmedInstruments: ['hi-hat'] } }} />);
    expect(sounds().getByText('hi-hat').closest('li')).toHaveClass('sound-tag--confirmed');
  });

  it('honors later removals, replacements, equivalent spellings and rejected or uncertain reviews', () => {
    useAstraTags.setState({ consent: 'on', mode: 'review', results: result({ kick: .01, gong: .1 },
      { snare: .9, cymbal: .8, 'violin / fiddle': .9, harp: .9, flute: .98 }) });
    render(<MusicFeatures node={{ ...clip, audio: { ...clip.audio!,
      soundTagFixes: [
        { dimension: 'effect', label: 'kick', action: 'keep', at },
        { dimension: 'effect', label: 'snare', action: 'replace', to: { dimension: 'source', label: 'gong' }, at },
        { dimension: 'source', label: 'cymbals', action: 'remove', at },
      ],
      soundReviews: [
        { dimension: 'source', labelId: 'violin', decision: 'rejected', at, scope: 'track', evidenceRunId: 'r' },
        { dimension: 'source', labelId: 'harp', decision: 'uncertain', at, scope: 'track', evidenceRunId: 'r' },
      ],
    } }} />);
    expect(sounds().getByText('flute')).toBeVisible();
    for (const label of ['snare', 'cymbal', 'violin / fiddle', 'harp']) expect(sounds().queryByText(label)).toBeNull();
    for (const label of ['kick', 'gong']) expect(sounds().getByText(label).closest('li')).toHaveClass('sound-tag--confirmed');
  });

  it('gives even empty saved source and DJ lists priority over cached Astra additions', () => {
    useAstraTags.setState({ consent: 'on', mode: 'review', results: result({}, { flute: .93, clap: .89 }) });
    const view = render(<MusicFeatures node={{ ...clip, audio: { ...clip.audio!, confirmedInstruments: [] } }} />);
    expect(sounds().queryByText('flute')).toBeNull();
    expect(sounds().getByText('clap')).toBeVisible();
    view.rerender(<MusicFeatures node={{ ...clip, audio: { ...clip.audio!,
      confirmedDjTags: { source: [], production: [], character: [] },
    } }} />);
    expect(sounds().queryByText('flute')).toBeNull();
    expect(sounds().queryByText('clap')).toBeNull();
  });
});

it.each(['source','character','vocal'] as const)('keeps saved labels while removing correction actions after a %s review',dimension=>{
 renderExpanded(<MusicFeatures node={{...node,audio:{...node.audio!,soundReviews:[{labelId:dimension==='source'?'oboe':dimension==='vocal'?'singing':'bright',dimension,decision:'confirmed',scope:'track',at:'2026-10-03T00:00:00Z',evidenceRunId:'run'}]}}}/>);
 expect(screen.queryByText('Correct the instrument')).toBeNull();
});

it('does not show a rejected DJ source as confirmed in the summary or explanation',()=>{
 renderExpanded(<MusicFeatures node={{...node,path:'piano.wav',audio:{...node.audio!,confirmedDjTags:{source:['piano'],production:[],character:[]},soundProfile:{version:1,source:{label:'piano',basis:'Music CLAP',corroborated:false},character:[],roles:[],models:[],disagreement:false},soundReviews:[{labelId:'piano',dimension:'source',decision:'rejected',scope:'track',at:'2026-10-03T00:00:00Z',evidenceRunId:'run'}]}}}/>);
 expect(screen.getByRole('region',{name:'Sound identification'})).not.toHaveTextContent('piano');
 expect(screen.queryByText('piano',{selector:'dd'})).toBeNull();
});

it('keeps duration, sound possibilities and corrections visible while diagnostics stay collapsed', () => {
  const recognition = createRecognition(180, 'full'); recognition.status = 'complete';
  recordEvidence(recognition, 'jamendo', { start: 10, end: 20 }, [{ dimension: 'source', labelId: 'oboe', score: .8 }]);
  render(<MusicFeatures node={{ ...node, audio: { ...node.audio!, recognition } }} />);
  expect(screen.getByText('3:00', { selector: 'dd' })).toBeVisible();
  // An untested model score appears only as a suggestion, with a distinct visible label.
  expect(screen.queryByText('oboe', { selector: '.sound-tag:not(.sound-tag--likely-extra) > span:not(.sr-only):not(.sound-tag__mark):not(.sound-tag__note)' })).toBeNull();
  const suggestions = within(screen.getByRole('list', { name: 'Untested model suggestions' }));
  expect(suggestions.getByText('oboe').closest('li')).toHaveTextContent('untested');
  expect(suggestions.queryByText('likely')).toBeNull();
  expect(screen.queryByText('Correct the instrument')).toBeNull();
  expect(screen.queryByText('Correct DJ tags')).toBeNull();
  expect(screen.getByText('Coverage by component')).not.toBeVisible();
  const disclosure = screen.getByText('Technical details');
  disclosure.focus(); expect(document.activeElement).toBe(disclosure);
  fireEvent.click(disclosure); expect(screen.getByText('Coverage by component')).toBeVisible();
});
it('preserves saved corrections across disclosure and rerender without offering review actions',()=>{
 const audio={...node.audio!,confirmedInstruments:['flute']};const before=structuredClone(audio);const view=render(<MusicFeatures node={{...node,audio}}/>);fireEvent.click(screen.getByText('Technical details'));fireEvent.click(screen.getByText('Technical details'));view.rerender(<MusicFeatures node={{...node,audio}}/>);expect(within(screen.getByRole('region',{name:'Sound identification'})).getByText('flute')).toBeVisible();expect(screen.queryByRole('button',{name:/^(Confirm|Reject|Unsure)$/})).toBeNull();expect(audio).toEqual(before);
});
it.each([.49,.5,.8])('hides the untested legacy prediction at score %s',score=>{
 render(<MusicFeatures node={{...node,audio:{...node.audio!,instruments:[],instrumentPrediction:{label:'synthesizer',score,margin:.01}}}}/>);
 expect(within(screen.getByRole('region',{name:'Sound identification'})).queryByText('synthesizer')).toBeNull();expect(screen.getByText('Technical details').closest('details')).not.toHaveAttribute('open');
});

it.each(['rejected','uncertain'] as const)('does not revive %s effect/character reviews in profile groups or correction defaults',decision=>{
 const audio={...node.audio!,confirmedDjTags:{source:['piano'],production:['riser'],character:['distorted']},soundProfile:{version:1 as const,character:['distorted'],roles:[],models:[],disagreement:false,djTags:[{group:'production' as const,label:'riser',score:.8},{group:'character' as const,label:'distorted',score:.8}]},soundReviews:[{dimension:'effect' as const,labelId:'riser',decision,scope:'track' as const,at:'2026-10-03T00:00:00Z',evidenceRunId:'old'},{dimension:'character' as const,labelId:'distorted',decision,scope:'track' as const,at:'2026-10-03T00:00:00Z',evidenceRunId:'old'}]};
 const before=structuredClone(audio);renderExpanded(<MusicFeatures node={{...node,audio}}/>);
 const attributes=screen.getByRole('region',{name:'All sound attributes'});
 for(const label of ['riser','distorted'])expect(within(attributes).getByText(label).closest('li')).toHaveTextContent(`${decision==='uncertain'?'unsure':decision} by you`);
 expect(screen.getByRole('region',{name:'Sound identification'})).not.toHaveTextContent(/riser|distorted/);
 expect(audio).toEqual(before);
});
it('updates profile confirmations and correction defaults on the latest review without modifying raw estimates',()=>{
 const audio={...node.audio!,soundProfile:{version:1 as const,character:['distorted'],roles:[],models:[],disagreement:false,djTags:[{group:'character' as const,label:'distorted',score:.8}]},soundReviews:[{dimension:'character' as const,labelId:'distorted',decision:'rejected' as const,scope:'track' as const,at:'2026-10-03T00:00:00Z',evidenceRunId:'old'}]};
 const view=renderExpanded(<MusicFeatures node={{...node,audio}}/>);
 expect(screen.getByRole('region',{name:'Sound identification'})).not.toHaveTextContent('distorted');
 const updated={...audio,soundReviews:[...audio.soundReviews,{...audio.soundReviews[0],decision:'confirmed' as const}]};
 view.rerender(<MusicFeatures node={{...node,audio:updated}}/>);
 expect(screen.queryByRole('region',{name:'Other model guesses'})).toBeNull(); // confirmed, so not repeated as a guess
 expect(screen.getByRole('region',{name:'Sound identification'})).toHaveTextContent(/distorted — Character · confirmed by you/);
 expect(updated.soundProfile.djTags[0].score).toBe(.8);expect(updated.soundReviews).toHaveLength(2);
});

it('lists analysis notes and retry guidance inside Technical details', () => {
  const notes = ['Only the first 30 seconds could be analyzed.', 'Instrument model failed to load. Reanalyze to retry.'];
  render(<MusicFeatures node={{ ...node, audio: { ...node.audio!, notes } }} />);
  const details = screen.getByText('Technical details').closest('details')!;
  const list = within(details).getByRole('list', { name: 'Analysis notes', hidden: true });
  for (const note of notes) expect(within(list).getByText(note)).not.toBeVisible();
  fireEvent.click(screen.getByText('Technical details'));
  for (const note of notes) expect(within(list).getByText(note)).toBeVisible();
});

it('shows a stored warning on an ok node and leaves the notes list out when there are none', () => {
  render(<MusicFeatures node={{ ...node, warning: 'Audio analysis failed. Reanalyze this track to retry.' }} />);
  expect(screen.getByRole('status')).toHaveTextContent('Audio analysis failed. Reanalyze this track to retry.');
  expect(screen.queryByRole('list', { name: 'Analysis notes', hidden: true })).toBeNull();
});

it.each([undefined, .01])('does not promote a vetoed one-shot synthesizer via untested suggestions (tagger %s)', score => {
  renderExpanded(<MusicFeatures node={{ ...node, title: 'neutral', path: 'neutral.wav', audio: {
    version: 2, durationSeconds: 1, analyzedSeconds: 1, instruments: [], notes: [],
    soundProfile: { version: 1, character: [], roles: [], models: [], disagreement: false,
      djTags: [{ group: 'source', label: 'synthesizer', score: .92, model: 'Trained head' }] },
    tagger: score === undefined ? undefined : { revision: TAGGER_REVISION, windows: 1, scores: { synthesizer: score } },
  } }} />);
  expect(screen.getByRole('region', { name: 'Sound identification' })).not.toHaveTextContent(/synthesizer/i);
  expect(screen.getByRole('region', { name: 'All sound attributes' })).toHaveTextContent(/Trained head.*0\.920/i);
});
