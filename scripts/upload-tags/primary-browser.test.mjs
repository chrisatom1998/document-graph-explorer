// node_modules/.bin/vite-node scripts/upload-tags/primary-browser.test.mjs
// Synthetic evidence only. No audio, credentials or provider client needed.
import assert from 'node:assert/strict';
import { hash, scoreClips } from '../benchmarks/core.mjs';
import { TAGGER_POLICY } from '../../src/audio/tagger';
import { repeatCheck, replay, sealedAnswers } from './primary-browser.mjs';

const labels = ['source:drums', 'effect:siren'];
const clips = [2.25, 8, 10, 30, 31].map((seconds, i) => ({
  id: 'hidden_' + i, group: 'person_' + i, file: 'c00000' + i + '.wav', sha256: hash('clip-' + i),
  kind: 'sample', split: 'test', seconds, provenance: { type: 'published-annotation', reference: 'test fsd50k-eval:' + i },
  truth: { 'source:drums': +(i === 2 || i === 4), 'effect:siren': +(i === 1 || i === 3) },
}));
const manifest = { version: 1, labels, clips };
const graph = { nodes: clips.map(clip => ({ path: clip.file, audio: {
  version: 2, durationSeconds: clip.seconds, analyzedSeconds: clip.seconds, instruments: [], notes: [],
  recognition: { audioFingerprint: clip.sha256, status: 'complete', mode: 'full', observations: [], evidence: [] },
  instrumentScan: { complete: true }, tagger: { revision: TAGGER_POLICY.revision, windows: 1, scores: {} },
  soundProfile: { version: 1, character: [], roles: [], models: [], disagreement: false,
    djTags: [{ group: 'source', label: 'drums', score: .85, model: 'Trained head' }] },
} })) };
const answers = { 'fsd50k-eval:0': [], 'fsd50k-eval:1': ['siren'], 'fsd50k-eval:2': ['drums'],
  'fsd50k-eval:3': ['siren'], 'fsd50k-eval:4': [] };
const all = scoreClips(manifest, clips.map(({ id }) => ({ id, status: 'complete', labels: ['source:drums'] })));
const card = { all, likely: all };
const result = replay(manifest, graph, answers, card);
assert.deepEqual(result.primary.coverage, { clips: 5, astra: 4, emptyAnswers: 1, localOnly: 1 });
assert.deepEqual(result.keepUnder10Local.coverage, { clips: 5, astra: 2, emptyAnswers: 0, localOnly: 3 });
assert.equal(result.local.all.f1, 4 / 9);
assert.deepEqual(result.local.all, result.local.reliableOnly);
assert.equal(result.primary.all.f1, 1);
assert.equal(result.primary.reliableOnly.f1, 2 / 3);
assert.equal(result.keepUnder10Local.all.f1, 6 / 9);
assert.equal(result.keepUnder10Local.reliableOnly.f1, .5);
assert.equal(result.keepUnder10Local.all.parts.medium.f1, 1);
const singles = { ...answers, 'fsd50k-eval:0': ['siren'], 'fsd50k-eval:3': [] };
const repeat = repeatCheck(manifest, answers, singles);
assert.equal(repeat.identical, 3);
assert.equal(repeat.added, 1);
assert.equal(repeat.removed, 1);
assert.equal(repeat.batch.tp, 3);
assert.equal(repeat.single.tp, 2);
assert.equal(repeat.single.parts.oneShots.fp, 1);
assert.throws(() => repeatCheck(manifest, answers, {}), /missing repeat/);
for (const clip of clips) {
  for (const value of [clip.id, clip.file, clip.group, clip.sha256, 'fsd50k-eval:']) {
    assert.ok(!JSON.stringify(result).includes(value));
  }
}

assert.throws(() => sealedAnswers(JSON.stringify(answers)), /sealed/);
for (const invalid of [undefined, null, ['other'], ['drums', 'drums']]) {
  assert.throws(() => replay(manifest, graph, { ...answers, 'fsd50k-eval:0': invalid }, card), /blind answer/);
}
const duplicated = structuredClone(manifest);
duplicated.clips[1].provenance = clips[0].provenance;
assert.throws(() => replay(duplicated, graph, answers, card), /repeated reference/);
const mismatched = structuredClone(graph);
mismatched.nodes[1].audio.recognition.audioFingerprint = clips[0].sha256;
assert.throws(() => replay(manifest, mismatched, answers, card), /Different browser/);
for (const tier of ['all', 'likely']) {
  assert.throws(() => replay(manifest, graph, answers, { ...card, [tier]: {} }), /Different local/);
}
console.log('Primary Astra browser replay checks passed on synthetic evidence.');
