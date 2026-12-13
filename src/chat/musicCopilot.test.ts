import { describe, expect, it } from 'vitest';
import type { DocNode } from '../model/types';
import { publishPrimaryAstra } from '../audio/activeAstra';
import { TAGGER_REVISION } from '../audio/tagger';
import { musicCopilotAnswer, musicEvidence } from './musicCopilot';
const sample = (id: string, bpm = 140, instrument = 'synthesizer'): DocNode => ({
  id, title: id, kind: 'document', fileType: 'audio', topics: [], entities: [], keywords: [], wordCount: 0, cluster: 0, degree: 0, status: 'ok',
  audio: { version: 2, durationSeconds: 12, analyzedSeconds: 12, tempo: { bpm, confidence: .8 }, key: { tonic: 3, mode: 'minor', strength: .8 }, confirmedInstruments: [instrument], instruments: [], notes: [] },
});
describe('music copilot', () => {
  it('searches a BPM range and instrument without returning unrelated tracks', () => {
    const answer = musicCopilotAnswer('Find synths between 135 and 145 BPM', [sample('Alpha'), sample('Slow', 90), sample('Drum', 140, 'drum kit')], [], null);
    expect(answer.sources.map(s => s.docId)).toEqual(['Alpha']);
    expect(answer.text).toContain('confirmed by you');
  });
  it('matches enharmonic keys', () => {
    expect(musicCopilotAnswer('Find D# minor samples', [sample('Alpha')], [], null).sources).toHaveLength(1);
    expect(musicCopilotAnswer('Find Eb minor samples', [sample('Alpha')], [], null).sources).toHaveLength(1);
    expect(musicCopilotAnswer('Find E minor samples', [sample('Alpha')], [], null).sources).toHaveLength(0);
  });
  it('uses current corrections instead of superseded model guesses', () => {
    const node = sample('Alpha', 140, 'trumpet');
    node.audio!.instrumentPrediction = { label: 'synthesizer', score: .9, margin: .2 };
    expect(musicEvidence(node)).toContain('trumpet (confirmed by you)');
    expect(musicEvidence(node)).not.toContain('synthesizer');
    expect(musicCopilotAnswer('Find synths', [node], [], null).sources).toHaveLength(0);
    node.title = 'Old synthesizer tag';
    expect(musicCopilotAnswer('Find synthesizer samples', [node], [], null).sources).toHaveLength(0);
  });
  it('uses a later source review over an earlier instrument confirmation', () => {
    const node = sample('Alpha', 140, 'synthesizer');
    node.audio!.soundReviews = [{ labelId: 'synthesizer', dimension: 'source', decision: 'rejected', scope: 'track', at: '2026-10-03T00:00:00Z', evidenceRunId: 'older-run' }];
    expect(musicEvidence(node)).not.toContain('synthesizer (confirmed by you)');
    expect(musicCopilotAnswer('Find synthesizer samples', [node], [], null).sources).toHaveLength(0);
  });
  it('keeps a removed sound out of semantic results and evidence while preserving literal filename lookup', () => {
    const n = sample('warehouse piano.wav');
    delete n.audio!.confirmedInstruments;
    n.audio!.instrumentPrediction = { label: 'piano', score: .95, margin: .2 };
    n.audio!.soundTagFixes = [{ dimension: 'source', label: 'piano', action: 'remove', at: '2026-12-13' }];
    const find = (question: string) => musicCopilotAnswer(question, [n], [], n.id);
    expect(musicEvidence(n)).not.toContain('piano');
    for (const q of ['Find piano', 'Find warehouse piano at 140 BPM', 'Find piano in this selected sample']) {
      expect(find(q).sources).toHaveLength(0);
    }
    expect(find('Find warehouse').sources).toHaveLength(1);
    const literal = find('Find filenames containing piano');
    expect(literal.sources).toHaveLength(1);
    expect(literal.chunks[0].text).not.toContain('piano');
  });
  it('searches replacements by their aliases and attributes them without copying local edits into prompts', () => {
    const n = sample('electric guitar.wav');
    delete n.audio!.confirmedInstruments;
    n.audio!.soundTagFixes = [{ dimension: 'source', label: 'guitar', action: 'replace',
      to: { dimension: 'source', label: 'violin / fiddle' }, at: '2026-12-13' }];
    const find = (term: string) => musicCopilotAnswer('Find ' + term, [n], [], null);
    expect(find('acoustic guitar').sources).toHaveLength(0);
    expect(find('electric guitar').sources).toHaveLength(0);
    expect(find('violin').text).toContain('violin / fiddle (confirmed by you)');
    expect(find('fiddle').sources[0].snippet).not.toContain('guitar');
    expect(find('violin').chunks[0].text).not.toContain('violin');
  });
  it('respects tagger decisions and keeps ambiguous file hints distinct from estimates', () => {
    const n = sample('violin guitar.wav');
    delete n.audio!.confirmedInstruments;
    n.audio!.durationSeconds = 4;
    n.audio!.tagger = { revision: TAGGER_REVISION, windows: 1, scores: { 'cat:guitar': 0, 'cat:violin / fiddle': .5 } };
    expect(musicCopilotAnswer('Find guitar', [n], [], null).sources).toHaveLength(0);
    expect(musicEvidence(n)).toContain('violin / fiddle (from file name)');
    expect(musicCopilotAnswer('Find fiddle', [n], [], null).sources).toHaveLength(1);
  });
  it('keeps short keyboard vetoes consistent with sample search even without a trained head', () => {
    const n = sample('piano.wav');
    delete n.audio!.confirmedInstruments;
    n.audio!.durationSeconds = 4;
    n.audio!.tagger = { revision: TAGGER_REVISION, windows: 1, scores: { piano: 0 } };
    expect(musicCopilotAnswer('Find piano', [n], [], null).sources).toHaveLength(0);
    expect(musicCopilotAnswer('Tell me about this clip', [n], [], n.id).sources).toHaveLength(1);
    expect(musicEvidence(n)).not.toContain('piano');
  });
  it('preserves distinct phrases and respects empty tag lists', () => {
    const n = sample('animal sound siren.wav', 140, 'bass guitar');
    n.audio!.soundTagFixes = [{ dimension: 'source', label: 'guitar', action: 'remove', at: '2026-12-13' }];
    const find = (term: string) => musicCopilotAnswer('Find ' + term, [n], [], null);
    expect(find('bass guitar').sources).toHaveLength(1);
    delete n.audio!.confirmedInstruments;
    n.audio!.confirmedDjTags = { source: [], production: [], character: [] };
    expect(find('animal sound').sources).toHaveLength(0);
    expect(find('siren').sources).toHaveLength(0);
  });
  it('uses short water estimates locally and keeps them out of text-provider prompts', () => {
    const short = sample('Alpha');
    short.audio!.durationSeconds = short.audio!.analyzedSeconds = 2.25;
    const long = sample('Beta');
    publishPrimaryAstra(() => ({ at: 1, model: 'astra', primary: ['water ambience'], checked: {}, extras: {} }));
    try {
      const result = musicCopilotAnswer('Find water ambience', [short, long], [], null);
      expect(result.sources.map(s => s.docId)).toEqual(['Alpha']);
      expect(result.text).toContain('water ambience (estimated, possible)');
      expect(result.chunks[0].text).not.toMatch(/water ambience|astra/i);
    } finally {
      publishPrimaryAstra(undefined);
    }
  });
  it('uses active primary decisions for local answers and keeps the answer out of text-provider prompts', () => {
    const n = sample('drums.wav');
    delete n.audio!.confirmedInstruments;
    const find = (term: string) => musicCopilotAnswer('Find ' + term, [n], [], null);
    publishPrimaryAstra(() => ({ at: 1, model: 'astra', primary: ['siren'], checked: {}, extras: {} }));
    try {
      expect(find('drums').sources).toHaveLength(0);
      const result = find('siren');
      expect(result.text).toContain('siren (estimated, possible)');
      expect(result.sources[0].snippet).not.toContain('drums');
      expect(result.chunks[0].text).not.toMatch(/siren|astra/i);
    } finally {
      publishPrimaryAstra(undefined);
    }
    expect(find('siren').sources).toHaveLength(0);
    expect(find('drums').sources).toHaveLength(1);
  });
  it('preserves missing analysis instead of inventing matches', () => {
    const node = sample('Unknown'); delete node.audio;
    expect(musicCopilotAnswer('Show uncertain samples', [node], [], null).text).toContain('unknown tempo');
    expect(musicCopilotAnswer('Find matches for this sample', [node, sample('Alpha')], [], node.id).sources.map(s => s.docId)).toEqual(['Unknown']);
    expect(musicCopilotAnswer('Find matches', [node], [], null).text).toContain('Select a sample');
  });
  it('lists a sample with no audio key as uncertain even when its name has a key', () => {
    // The audio found no key, so the name's "Dm" is not used and the key is still missing.
    const node = { ...sample('Pad'), path: 'Pad_Dm.wav' }; delete node.audio!.key;
    expect(musicCopilotAnswer('Show uncertain samples', [node], [], null).sources.map(s => s.docId)).toEqual(['Pad']);
    expect(musicCopilotAnswer('Show uncertain samples', [sample('Alpha')], [], null).sources).toHaveLength(0);
  });
  it('returns evidence for both the selected sample and its matches', () => {
    const answer = musicCopilotAnswer('Find matches for this sample', [sample('Alpha'), sample('Beta')], [], 'Alpha');
    expect(answer.sources.map(s => s.docId)).toEqual(['Alpha', 'Beta']);
    expect(answer.chunks.some(chunk => chunk.text.includes('Similar estimated tempo'))).toBe(true);
    expect(answer.text).toContain('Audition them together');
  });
  it('compares two named samples and does not include documents', () => {
    const doc = { ...sample('Document'), fileType: 'txt' as const };
    const answer = musicCopilotAnswer('Compare Alpha and Beta', [sample('Alpha'), sample('Beta'), doc], [], null);
    expect(answer.sources.map(s => s.docId)).toEqual(['Alpha', 'Beta']);
  });
});

it.each(['rejected','uncertain'] as const)('honors %s source reviews across tag, title, and estimate fallback',decision=>{
 const node=sample('piano.wav',140,'piano');
 node.audio!.confirmedDjTags={source:['piano'],production:[],character:[]};
 node.audio!.soundReviews=[{labelId:'piano',dimension:'source',decision,scope:'track',at:'2026-10-03T00:00:00Z',evidenceRunId:'run'}];
 expect(musicEvidence(node)).not.toContain('piano');
 expect(musicCopilotAnswer('Find piano samples',[node],[],null).sources).toHaveLength(0);
 delete node.audio!.confirmedInstruments;delete node.audio!.confirmedDjTags;
 node.audio!.instrumentPrediction={label:'piano',score:.99,margin:.1};
 expect(musicEvidence(node)).not.toContain('piano');
 expect(musicCopilotAnswer('Find piano samples',[node],[],null).sources).toHaveLength(0);
});
