// vite-node scripts/upload-tags/catalog-upload-evidence.test.mjs
// No inference, network requests or test recordings.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hash, manifestDigest, scoreClips, soundClassifierHashes } from '../benchmarks/core.mjs';
import { displayedPredictions, SOUND_DISPLAY_POLICY } from '../benchmarks/displayed-predictions.mjs';
import { DJ_PICKER_LABELS } from '../../src/audio/djTags';
import { TAGGER_POLICY } from '../../src/audio/tagger';
import { extract } from './catalog-upload-evidence.mjs';

const root = mkdtempSync(join(tmpdir(), 'catalog-evidence-'));
try {
  const set = join(root, 'set'), run = join(root, 'run');
  mkdirSync(join(set, 'audio'), { recursive: true });
  mkdirSync(run);
  const source = Buffer.from('imaginary audio');
  const labels = ['source', 'production', 'character'].flatMap(group =>
    DJ_PICKER_LABELS[group].map(label => (group === 'production' ? 'effect' : group) + ':' + label)).sort();
  const truth = Object.fromEntries(labels.map(k => [k, k === 'source:drums' ? 1 : null]));
  const clip = { id: 'opaque', file: 'c000001.flac', sha256: hash(source), group: 'group', split: 'test',
    seconds: 8, kind: 'sample', truth, provenance: { type: 'published-annotation', reference: 'test set:one' } };
  const manifest = { version: 1, labels, clips: [clip] };
  const manifestSha256 = manifestDigest(manifest);
  const savedAudio = join(set, 'audio', clip.file);
  writeFileSync(savedAudio, source);
  writeFileSync(join(set, 'manifest.sha256'), manifestSha256);
  for (const dir of [set, run]) writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest));

  const policy = readFileSync(new URL('../../src/audio/taggerPolicy.json', import.meta.url));
  writeFileSync(join(run, 'tagger-policy.json'), policy);
  const classifiers = soundClassifierHashes(fileURLToPath(new URL('../../public/', import.meta.url)));
  const buildSha256 = hash('build');
  const report = { mode: 'accuracy', split: 'test', valid: true, buildSha256, manifestSha256, classifiers,
    runs: [{ valid: true, count: 1, complete: 1, elapsedMs: 9, pageErrors: [], requestFailures: [],
      terminal: true, statuses: [{ file: clip.file, status: 'complete' }],
      stats: { pending: 0, requests: [] } }] };
  const audio = { durationSeconds: clip.seconds, instruments: [], instrumentScan: { complete: true },
    recognition: { audioFingerprint: clip.sha256, status: 'complete', mode: 'full', observations: [], evidence: [] },
    tagger: { revision: TAGGER_POLICY.revision, windows: 1, scores: {} },
    soundProfile: { version: 1, character: [], roles: [], models: [],
      djTags: [{ group: 'source', label: 'drums', score: .85, model: 'Trained head' }] },
    timbre: { bands: [0, 0, 0, 0, 0, 1], airFlatness: .8 } };
  const graph = { nodes: [{ path: clip.file, audio }] };
  const all = scoreClips(manifest, displayedPredictions(manifest, graph));
  const scorecard = { classifiers, displayPolicy: SOUND_DISPLAY_POLICY, taggerPolicySha256: hash(policy), all };
  const save = (file, data) => writeFileSync(join(run, file + '.json'), JSON.stringify(data));
  const fixture = () => {
    save('run', report);
    save('graph-export', graph);
    save('scorecard', { ...scorecard, graphSha256: hash(JSON.stringify(graph)) });
    return extract(set, run);
  };
  const result = fixture();
  assert.equal(result.manifestSha256, manifestSha256);
  assert.equal(result.buildSha256, buildSha256);
  assert.deepEqual(result.labels.opaque, { sha256: clip.sha256, tags: ['source:drums'], timbre: ['character:airy'], extras: [] });
  assert.ok(!JSON.stringify(result).includes(clip.file));
  audio.instruments = [{ label: 'harpsichord', score: .92, status: 'likely' }];
  assert.deepEqual(fixture().labels.opaque.extras, ['source:harpsichord']);
  audio.instruments = [];
  delete audio.timbre;
  assert.deepEqual(fixture().labels.opaque.timbre, []);
  audio.confirmedInstruments = ['piano'];
  assert.throws(fixture, /Corrected/);
  delete audio.confirmedInstruments;
  audio.copilotProperties = {};
  assert.throws(fixture, /assisted/);
  delete audio.copilotProperties;
  audio.recognition.mode = 'fast';
  assert.throws(fixture, /full scan/);
  audio.recognition.mode = 'full';
  report.runs[0].stats.pending = 1;
  assert.throws(fixture, /Incomplete/);
  report.runs[0].stats.pending = 0;
  report.runs[0].statuses[0].file = 'c000002.flac';
  assert.throws(fixture, /incomplete browser sources/);
  report.runs[0].statuses[0].file = clip.file;
  audio.recognition.audioFingerprint = hash('different');
  assert.throws(fixture, /Different source audio/);
  audio.recognition.audioFingerprint = clip.sha256;
  scorecard.all = { ...all, manifestSha256: hash('old') };
  assert.throws(fixture, /differ from scorecard/);
  scorecard.all = all;
  scorecard.classifiers = { ...classifiers, learned: hash('changed') };
  assert.throws(fixture, /Different scorecard classifiers/);
  scorecard.classifiers = classifiers;
  writeFileSync(savedAudio, 'altered');
  assert.throws(fixture, /Different source audio/);
} finally {
  rmSync(root, { force: true, recursive: true });
}
console.log('Verified full picker browser extraction on synthetic evidence.');
