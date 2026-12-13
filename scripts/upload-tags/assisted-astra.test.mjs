// node_modules/.bin/vite-node scripts/upload-tags/assisted-astra.test.mjs
// Toy inputs only. This check requires local FFmpeg, no models or credentials.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hash, scoreClips } from '../benchmarks/core.mjs';
import { copilotWave } from '../../src/audio/copilotWave';
import { TAGGER_POLICY } from '../../src/audio/tagger';
import { benchmark, compareRows, displayKeys, instructions, localTask, parseAnswer, playback, seal, sealed } from './assisted-astra.lib.mjs';

const clip = { id: 'hidden_reference', group: 'artist', file: 'c000000.wav', sha256: hash('toy'),
  kind: 'sample', split: 'test', seconds: 8, provenance: { type: 'published-annotation', reference: 'secret-text' },
  truth: { 'source:drums': 1, 'effect:snare': 1, 'effect:kick': 0, 'source:guitar': null } };
const manifest = { version: 1, labels: Object.keys(clip.truth), clips: [clip] };
const audio = { version: 2, durationSeconds: 8, analyzedSeconds: 8, instruments: [], notes: [],
  recognition: { audioFingerprint: clip.sha256, status: 'complete', mode: 'full', observations: [], evidence: [] },
  instrumentScan: { complete: true }, tagger: { revision: TAGGER_POLICY.revision, windows: 1, scores: {} },
  soundProfile: { version: 1, character: [], roles: [], models: [], disagreement: false,
    djTags: [{ group: 'production', label: 'kick', score: .85, model: 'Trained head' }] } };

const entry = localTask(clip, audio, manifest.labels);
assert.deepEqual(entry.prediction.labels, ['effect:kick', 'source:drums']);
assert.match(entry.prompt, /"kick","drums"/);
assert.ok([clip.id, clip.file, clip.provenance.reference, clip.sha256].every(v => !entry.prompt.includes(v)));
assert.throws(() => localTask(clip, { ...audio, confirmedDjTags: [] }, manifest.labels), /Listener edits/);
assert.throws(() => localTask(clip, { ...audio, stage: 'preview' }, manifest.labels), /complete/);
assert.throws(() => localTask({ ...clip, sha256: hash('another') }, audio, manifest.labels), /differ/);
assert.deepEqual(displayKeys([{ label: 'cymbals', dimension: 'source' }], ['effect:cymbal']), ['effect:cymbal']);

// The production checker accepts shown names, handles missing answers, and
// treats the probability threshold as inclusive. Unknown extras do not count.
assert.deepEqual(parseAnswer('{"checked":{"one shot":0.3},"extras":{"brass":0.9,"dragon":1}}', ['plucked']),
  { checked: { plucked: .3 }, extras: { horn: .9 } });
assert.throws(() => parseAnswer('{}', ['snare']), /checked/);
const reply = '{"checked":{"kick":0.2},"extras":{"snare":0.5,"guitar":0.8}}';
const verdict = parseAnswer(reply, entry.tags);
const local = scoreClips(manifest, [entry.prediction]);
const result = compareRows(manifest, local, [entry], new Map([[entry.code, { verdict }]]));
assert.deepEqual(result.changes, { falsePositivesRemoved: 1, falsePositivesAdded: 0, truePositivesRemoved: 0, truePositivesAdded: 1 });
assert.equal(result.parts.all.local.f1, .5);
assert.equal(result.parts.all.assisted.f1, 1);
assert.equal(result.parts.all.assisted.unknown, 1);
assert.equal(result.coverage.asked, 2);
assert.equal(result.coverage.answered, 1);
assert.equal(JSON.stringify(result).includes(clip.id), false);

// The local tagger shows source:cymbals. The assisted inspector blocks the
// equivalent effect:cymbal if the review already rejected the first spelling.
const cymbalClip = { ...clip, truth: { 'effect:cymbal': 0 } };
const cymbalManifest = { ...manifest, labels: ['effect:cymbal'], clips: [cymbalClip] };
const cymbalEntry = localTask(cymbalClip, { ...audio, soundProfile: undefined,
  tagger: { ...audio.tagger, scores: { 'cat:cymbal': .95 } } }, cymbalManifest.labels);
assert.deepEqual(cymbalEntry.tags, ['cymbals']);
const rejected = parseAnswer('{"checked":{"cymbals":0.1},"extras":{"cymbal":0.95}}', cymbalEntry.tags);
assert.equal(rejected.extras.cymbal, .95);
const revised = compareRows(cymbalManifest, scoreClips(cymbalManifest, [cymbalEntry.prediction]),
  [cymbalEntry], new Map([[cymbalEntry.code, { verdict: rejected }]]));
assert.equal(revised.coverage.extrasAccepted, 0);
assert.equal(revised.changes.falsePositivesRemoved, 1);

const short = Buffer.from(copilotWave(new Float32Array(800).fill(.25)));
const padded = playback(short, .05);
assert.equal(padded.frames, 800);
assert.equal(padded.paddingFrames, 3200);
assert.equal(padded.audio.length, 44 + 4000 * 2);
assert.ok(padded.audio.subarray(44, short.length).equals(short.subarray(44)));
assert.ok(padded.audio.subarray(short.length).every(v => v === 0));
assert.equal(playback(Buffer.from(copilotWave(new Float32Array(1600))), .1).paddingFrames, 0);
const longer = Buffer.concat([Buffer.from(copilotWave(new Float32Array(30 * 16000))), Buffer.alloc(45 * 32000, 7)]);
longer.writeUInt32LE(longer.length - 8, 4);
longer.writeUInt32LE(longer.length - 44, 40);
const excerpt = playback(longer, 75);
assert.ok(excerpt.truncated && excerpt.frames === 30 * 16000 && excerpt.audio.subarray(44).every(v => v === 0));

const root = mkdtempSync(join(tmpdir(), 'assisted-toy-'));
try {
  writeFileSync(join(root, 'manifest.json'), JSON.stringify(manifest));
  assert.throws(() => benchmark(root, root), /frozen public/);
  const folder = 'blind-01', { code, tags, prompt } = entry;
  mkdirSync(join(root, folder));
  const put = (file, bytes) => writeFileSync(join(root, folder, file), bytes);
  const task = JSON.stringify({ version: 1, instructions, items: [
    { folder, code, tags, promptSha256: hash(prompt), audioSha256: hash(padded.audio) },
  ] });
  writeFileSync(join(root, 'task-lock.json'), task);
  put('codes.json', JSON.stringify([code]));
  put(code + '.txt', prompt);
  put(code + '.wav', padded.audio);
  assert.throws(() => seal(root, hash(task)), /ENOENT/);
  put(code + '.json', reply);
  const answers = seal(root, hash(task));
  assert.deepEqual(sealed(root, hash(task), answers).records.get(code).verdict, verdict);
  assert.throws(() => seal(root, hash(task)), /EEXIST/);
  assert.throws(() => sealed(root, hash('changed'), answers), /Changed listening task/);
  put(code + '.json', '{"checked":{},"extras":{}}');
  assert.throws(() => sealed(root, hash(task), answers), /Changed sealed answers/);
  put(code + '.txt', 'filename');
  assert.throws(() => sealed(root, hash(task), answers), /Changed prompt/);
  put(code + '.txt', prompt);
  put(code + '.wav', short);
  assert.throws(() => sealed(root, hash(task), answers), /Changed playback/);
  const reused = JSON.parse(task);
  Object.assign(reused.items[0], { folder: 'reused', priorReplySha256: hash(reply) });
  const reuseDir = join(root, 'second-run');
  mkdirSync(join(reuseDir, 'reused'), { recursive: true });
  writeFileSync(join(reuseDir, 'task-lock.json'), JSON.stringify(reused));
  const copy = (file, bytes) => writeFileSync(join(reuseDir, 'reused', file), bytes);
  copy('codes.json', JSON.stringify([code]));
  copy(code + '.txt', prompt);
  copy(code + '.wav', padded.audio);
  copy(code + '.json', '{"checked":{},"extras":{}}');
  assert.throws(() => seal(reuseDir, hash(JSON.stringify(reused))), /Changed reused answer/);
  copy(code + '.json', reply);
  assert.match(seal(reuseDir, hash(JSON.stringify(reused))), /^[a-f0-9]{64}$/);
} finally {
  rmSync(root, { recursive: true, force: true });
}
console.log('Assisted Astra checks passed on synthetic inputs.');
