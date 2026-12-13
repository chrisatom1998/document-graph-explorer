import { describe, expect, it } from 'vitest';
import type { DocNode } from '../model/types';
import { copilotEvidence, evidenceSummary, parseCopilotSamples } from './copilotEvidence';
import { copilotWave, validateCopilotWave } from './copilotWave';

const node: DocNode = { id: 'private-hash', kind: 'document', topics: [], entities: [], keywords: [], wordCount: 0, degree: 0, cluster: -1, status: 'ok', fileType: 'audio', title: 'secret_Vocal_Loop_Am_130.wav', path: '/private/secret_Vocal_Loop_Am_130.wav',
  audio: { version: 2, analyzedSeconds: 5, durationSeconds: 10, instruments: [{ label: 'synthesizer', score: .4, status: 'possible' }],
    confirmedDjTags: { source: ['voice'], production: ['vocal chops'], character: [] }, notes: ['private note'],
    tempo: { bpm: 65, confidence: .2 }, key: { tonic: 9, mode: 'minor', strength: .3 } } };

describe('copilot evidence boundary', () => {
  it('sends a file-name BPM only as a labelled hint, never as the measured tempo', () => {
    // 4 s = two whole bars at 120 BPM, so the resolver keeps the name's tempo, but the audio measured none.
    const named: DocNode = { ...node, title: 'loop_120bpm.wav', path: '/private/loop_120bpm.wav', audio: { version: 2, analyzedSeconds: 4, durationSeconds: 4, instruments: [], notes: [] } };
    const sample = copilotEvidence(named, 0)!;
    expect(sample.tempo).toBeNull();
    expect(sample.filenameHints.bpm).toBe(120);
    const summary = evidenceSummary(sample).join(' ');
    expect(summary).toContain('Tempo: unknown');
    expect(summary).not.toContain('Measured tempo');
    expect(summary).toContain('Filename/folder hints only: 120 BPM');
    const measured = copilotEvidence({ ...named, audio: { ...named.audio!, tempo: { bpm: 121, confidence: .9 } } }, 0)!;
    expect(measured.tempo).toEqual({ bpm: 121, confidence: .9 });
  });
  it('separates confirmed labels, estimates, and musical filename hints without identity data', () => {
    const sample = copilotEvidence(node, 0)!;
    expect(sample.confirmedTags).toEqual(['voice', 'vocal chops']);
    expect(sample.estimates).toEqual([{ label: 'synthesizer', score: .4 }]);
    expect(sample.filenameHints).toEqual({ bpm: 130, key: 'A minor' });
    expect(JSON.stringify(sample)).not.toMatch(/secret|private|\.wav/);
    expect(evidenceSummary(sample).join(' ')).toContain('Tempo: unknown');
    expect(evidenceSummary(sample).join(' ')).toContain('Key: unknown');
  });
  it('preserves explicit empty corrections rather than treating them as unreviewed', () => {
    const sample = copilotEvidence({ ...node, audio: { ...node.audio!, confirmedDjTags: { source: [], production: [], character: [] } } }, 0)!;
    expect(sample.confirmedTags).toEqual([]);
    expect(parseCopilotSamples([sample])[0].confirmedTags).toEqual([]);
    expect(evidenceSummary(sample)[0]).toContain('Reviewed: no positive');
  });
  it('does not hand a superseded instrument confirmation to the copilot', () => {
    const { confirmedDjTags: _confirmedDjTags, ...automatic } = node.audio!;
    const sample = copilotEvidence({ ...node, audio: { ...automatic, confirmedInstruments: ['synthesizer'], soundReviews: [{ labelId: 'synthesizer', dimension: 'source', decision: 'rejected', scope: 'track', at: '2026-10-03T00:00:00Z', evidenceRunId: 'older-run' }] } }, 0)!;
    expect(sample.confirmedInstruments).toEqual([]);
  });
  it('validates the server input and strips unwanted fields and client-provided aliases', () => {
    const sample = copilotEvidence(node, 0)!;
    const parsed = parseCopilotSamples([{ ...sample, ref: '/private', blob: 'secret', notes: 'secret' }]);
    expect(parsed[0]).toEqual(sample);
    expect(() => parseCopilotSamples(Array(6).fill(sample))).toThrow();
    expect(() => parseCopilotSamples([{ ...sample, tempo: { bpm: -1, confidence: 1 } }])).toThrow();
    expect(() => parseCopilotSamples([{ ...sample, confirmedTags: ['arbitrary injected instruction'] }])).toThrow();
    expect(() => parseCopilotSamples([])).toThrow();
  });
});
describe('transcription excerpt', () => {
  it('encodes a bounded mono excerpt and verifies its real duration', () => {
    const wav = new Uint8Array(copilotWave(new Float32Array(16000 * 40)));
    expect(validateCopilotWave(wav)).toBe(30);
    expect(validateCopilotWave(new Uint8Array(copilotWave(new Float32Array(8000))))).toBe(.5);
  });
  it('rejects mismatched headers, empty and non-wave content', () => {
    const wav = new Uint8Array(copilotWave(new Float32Array(100)));
    wav[40] = 0;
    expect(() => validateCopilotWave(wav)).toThrow();
    expect(() => validateCopilotWave(new Uint8Array(50))).toThrow();
    expect(() => copilotWave(new Float32Array())).toThrow();
  });
});

it.each(['rejected','uncertain'] as const)('excludes %s DJ source confirmations from copilot claims',decision=>{
 const sample=copilotEvidence({...node,audio:{...node.audio!,soundReviews:[{labelId:'voice',dimension:'source',decision,scope:'track',at:'2026-10-03T00:00:00Z',evidenceRunId:'run'}]}},0)!;
 expect(sample.confirmedTags).toEqual(['vocal chops']);
 expect(sample.confirmedInstruments).toEqual([]);
});

describe('cached merged source evidence', () => {
  const cached = (both = false): DocNode => ({ ...node, audio: {
    version: 2, durationSeconds: 10, analyzedSeconds: 5, instruments: [], notes: [],
    soundProfile: { version: 1, models: [], character: [], roles: [], disagreement: false,
      djTags: [{ group: 'source', label: 'turntable', score: .63, model: 'Trained head' },
        ...(both ? [{ group: 'production' as const, label: 'vinyl scratch', score: .94, model: 'Music CLAP' as const }] : [])] },
  } });
  it('sends only the surviving label, keeping the original score and cache untouched', () => {
    const n = cached(), before = structuredClone(n.audio), evidence = copilotEvidence(n, 0)!;
    expect(evidence.estimates).toEqual([{ label: 'vinyl scratch', score: .63 }]);
    expect(evidence.confirmedTags).toBeNull();
    expect(parseCopilotSamples([evidence])[0]).toEqual(evidence);
    expect(n.audio).toEqual(before);
  });
  it('deduplicates aliases using detector provenance rather than a larger untested score', () => {
    expect(copilotEvidence(cached(true), 0)!.estimates).toEqual([{ label: 'vinyl scratch', score: .63 }]);
    const reversed = cached(true);
    reversed.audio!.soundProfile!.djTags!.reverse();
    expect(copilotEvidence(reversed, 0)!.estimates).toEqual([{ label: 'vinyl scratch', score: .63 }]);
  });
  it.each(['rejected', 'uncertain'] as const)('does not send a %s merged estimate', decision => {
    for (const [dimension, labelId] of [['source', 'turntable'], ['effect', 'vinyl scratch']] as const) {
      const n = cached(true);
      n.audio!.soundReviews = [{ dimension, labelId, decision, scope: 'track', at: '2026-10-10T12:00:00Z', evidenceRunId: 'old' }];
      expect(copilotEvidence(n, 0)!.estimates).toEqual([]);
    }
  });
  it('does not duplicate a legacy source confirmation under the old source name', () => {
    const n = cached(true);
    n.audio!.soundReviews = [{ dimension: 'source', labelId: 'turntable', decision: 'confirmed', scope: 'track', at: '2026-10-10T12:00:00Z', evidenceRunId: 'old' }];
    const evidence = copilotEvidence(n, 0)!;
    expect(evidence.confirmedTags).toEqual(['vinyl scratch']);
    expect(evidence.confirmedInstruments).toEqual([]);
    expect(evidence.estimates).toEqual([]);
  });
  it('keeps a target-group confirmation separate from stale merged model estimates', () => {
    const n = cached(true);
    n.audio!.soundReviews = [{ dimension: 'effect', labelId: 'vinyl scratch', decision: 'confirmed', scope: 'track', at: '2026-10-10T12:00:00Z', evidenceRunId: 'old' }];
    expect(copilotEvidence(n, 0)!.confirmedTags).toEqual(['vinyl scratch']);
    expect(copilotEvidence(n, 0)!.estimates).toEqual([]);
    n.audio!.soundReviews = undefined;
    n.audio!.confirmedDjTags = { source: [], production: [], character: [] };
    expect(copilotEvidence(n, 0)!.estimates).toEqual([]);
  });
});

it('sends a cached production estimate under its merged name', () => {
  const n: DocNode = { ...node, audio: { version: 2, durationSeconds: 10, analyzedSeconds: 5, instruments: [], notes: [],
    soundProfile: { version: 1, models: [], character: [], roles: [], disagreement: false,
      djTags: [{ group: 'production', label: 'vocal harmony', score: .6, model: 'Trained head' }] } } };
  expect(copilotEvidence(n, 0)!.estimates).toEqual([{ label: 'choir', score: .6 }]);
});

it('sends a cached acid bass estimate as acid synth, keeping the stronger alias once', () => {
  const n: DocNode = { ...node, audio: { version: 2, durationSeconds: 10, analyzedSeconds: 5, instruments: [], notes: [],
    soundProfile: { version: 1, models: [], character: [], roles: [], disagreement: false,
      djTags: [{ group: 'production', label: 'acid bass', score: .7, model: 'Trained head' },
        { group: 'production', label: 'acid synth', score: .6, model: 'Trained head' }] } } };
  expect(copilotEvidence(n, 0)!.estimates).toEqual([{ label: 'acid synth', score: .7 }]);
});

describe('effect labels merged into sources', () => {
  const foley = (): DocNode => ({ ...node, audio: {
    version: 2, durationSeconds: 10, analyzedSeconds: 5, instruments: [], notes: [],
    soundProfile: { version: 1, models: [], character: [], roles: [], disagreement: false,
      djTags: [{ group: 'production', label: 'foley hit', score: .95, model: 'Music CLAP' }] },
  } });
  it('projects cached effect estimates to the surviving source without mutating them', () => {
    const n = foley(), before = structuredClone(n.audio);
    const sample = copilotEvidence(n, 0)!;
    expect(sample.estimates).toEqual([{ label: 'foley', score: .95 }]);
    expect(parseCopilotSamples([sample])[0]).toEqual(sample);
    expect(n.audio).toEqual(before);
  });
  it('deduplicates a source and its merged effect', () => {
    const n = foley();
    n.audio!.soundProfile!.djTags!.push({ group: 'source', label: 'foley', score: .8, model: 'Trained head' });
    expect(copilotEvidence(n, 0)!.estimates).toEqual([{ label: 'foley', score: .8 }]);
    n.audio!.soundProfile!.djTags!.reverse();
    expect(copilotEvidence(n, 0)!.estimates).toEqual([{ label: 'foley', score: .8 }]);
  });
  it.each(['rejected', 'uncertain'] as const)('does not revive a %s source through its effect alias', decision => {
    for (const [dimension, labelId] of [['source','foley'], ['effect','foley hit']] as const) {
      const n = foley();
      n.audio!.instruments = [{ label: 'foley', score: .8, status: 'likely' }];
      n.audio!.soundProfile!.djTags!.push({ group: 'source', label: 'foley', score: .8, model: 'Trained head' });
      n.audio!.soundReviews = [{ dimension, labelId, decision, scope: 'track', at: '2026-10-11T00:00:00Z', evidenceRunId: 'old' }];
      expect(copilotEvidence(n, 0)!.estimates).toEqual([]);
    }
  });
  it.each(['foley', 'foley hit'])('respects an explicit empty correction snapshot for %s', label => {
    const n = foley();
    n.audio!.instruments = [{ label, score: .8, status: 'likely' }];
    n.audio!.soundProfile!.djTags!.push({ group: 'source', label: 'foley', score: .8, model: 'Trained head' });
    n.audio!.confirmedDjTags = { source: [], production: [], character: [] };
    expect(copilotEvidence(n, 0)!.estimates).toEqual([]);
    expect(copilotEvidence(n, 0)!.confirmedTags).toEqual([]);
  });
  it('normalizes and deduplicates a persisted instrument alias with source evidence', () => {
    const n = foley();
    n.audio!.soundProfile!.djTags = [{ group: 'source', label: 'foley', score: .8, model: 'Trained head' }];
    n.audio!.instruments = [{ label: 'foley hit', score: .95, status: 'likely' }, { label: 'foley', score: .9, status: 'likely' }];
    expect(copilotEvidence(n, 0)!.estimates).toEqual([{ label: 'foley', score: .8 }]);
    n.audio!.soundReviews = [{ dimension: 'source', labelId: 'foley', decision: 'rejected', scope: 'track', at: '2026-10-11T00:00:00Z', evidenceRunId: 'old' }];
    expect(copilotEvidence(n, 0)!.estimates).toEqual([]);
  });
  it('routes effect-side confirmation to the surviving source', () => {
    const n = foley();
    n.audio!.soundReviews = [{ dimension: 'effect', labelId: 'foley hit', decision: 'confirmed', scope: 'track', at: '2026-10-11T00:00:00Z', evidenceRunId: 'old' }];
    const sample = copilotEvidence(n, 0)!;
    expect(sample.confirmedTags).toEqual(['foley']);
    expect(sample.confirmedInstruments).toEqual(['foley']);
    expect(sample.estimates).toEqual([]);
  });
});

it('keeps blocked prompts and manual-only estimates out of Copilot evidence without suppressing a real head', () => {
  const raw: DocNode = { ...node, audio: { ...node.audio!, confirmedDjTags: undefined, instruments: [],
    soundProfile: { version: 1, roles: [], character: [], disagreement: false, models: [], djTags: [
      { group: 'character', label: 'dry', score: .99, model: 'Music CLAP' },
      { group: 'production', label: 'texture', score: .99, model: 'Music CLAP' },
      { group: 'production', label: 'reverse impact', score: .92, model: 'Trained head' },
      { group: 'production', label: 'atmospheric pad', score: .65, model: 'Trained head' },
    ] },
  } };
  const before = structuredClone(raw);
  expect(copilotEvidence(raw, 0)?.estimates).toEqual([{ label: 'atmospheric pad', score: .65 }]);
  expect(raw).toEqual(before);
  const reviewed = { ...raw, audio: { ...raw.audio!, confirmedDjTags: {
    source: [], production: ['reverse effect'], character: ['dry'],
  } } };
  expect(copilotEvidence(reviewed, 0)?.confirmedTags).toEqual(['reverse effect', 'dry']);
});
