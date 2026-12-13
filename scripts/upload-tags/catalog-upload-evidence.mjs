// vite-node --script scripts/upload-tags/catalog-upload-evidence.mjs SET_DIR RUN_DIR
// Run with the matching app checkout. Keep the output with the private graph.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { hash, manifestDigest, scoreClips, soundClassifierHashes, stableJSON, validateManifest } from '../benchmarks/core.mjs';
import { displayedPredictions, SOUND_DISPLAY_POLICY } from '../benchmarks/displayed-predictions.mjs';
import { confidentSoundSummary } from '../../src/audio/confidentSoundSummary';
import { DJ_PICKER_LABELS } from '../../src/audio/djTags';
import { soundReviewKey } from '../../src/audio/soundReviewIdentity';
import { TAGGER_POLICY } from '../../src/audio/tagger';
import { timbreDescriptions } from '../../src/audio/timbreDescriptions';
import { likelyExtraSounds } from '../../src/ui/MainSoundAttributes';

const read = (dir, name) => readFileSync(join(dir, name));
const json = (dir, name) => JSON.parse(read(dir, name));

export function extract(setDir, runDir) {
  const manifest = validateManifest(json(setDir, 'manifest.json'));
  const manifestSha256 = manifestDigest(manifest);
  const keys = Object.entries(DJ_PICKER_LABELS).flatMap(([group, labels]) =>
    labels.map(label => (group === 'production' ? 'effect' : group) + ':' + label)).sort();
  assert.ok(keys.length === 172 && stableJSON(manifest.labels) === stableJSON(keys)
    && manifest.clips.every(c => c.split === 'test'), 'Expected the complete sound picker on test audio');
  const run = json(runDir, 'run.json'), card = json(runDir, 'scorecard.json');
  assert.ok(read(setDir, 'manifest.sha256').toString().trim() === manifestSha256
    && manifestDigest(json(runDir, 'manifest.json')) === manifestSha256
    && run.manifestSha256 === manifestSha256, 'Changed upload manifest');
  const r = run.runs[0], size = manifest.clips.length;
  assert.ok(run.valid && run.mode === 'accuracy' && run.split === 'test' && run.runs.length === 1
    && r.valid && r.count === size && r.complete === size && r.elapsedMs > 0 && !r.timedOut
    && !r.pageErrors.length && !r.requestFailures.length && r.stats.pending === 0
    && r.stats.requests.every(req => !req.failed), 'Incomplete or failed browser run');
  const expected = manifest.clips.map(c => c.file).sort();
  assert.ok(r.terminal && r.statuses?.every(s => s.status === 'complete')
    && stableJSON(r.statuses.map(s => s.file).sort()) === stableJSON(expected), 'Different or incomplete browser sources');
  assert.match(run.buildSha256, /^[a-f0-9]{64}$/, 'Missing build identity');
  const classifiers = soundClassifierHashes(fileURLToPath(new URL('../../public/', import.meta.url)));
  assert.deepEqual(run.classifiers, classifiers, 'Different production classifiers');
  assert.deepEqual(card.classifiers, classifiers, 'Different scorecard classifiers');
  const policy = readFileSync(new URL('../../src/audio/taggerPolicy.json', import.meta.url));
  const taggerPolicySha256 = hash(policy);
  assert.ok(card.taggerPolicySha256 === taggerPolicySha256 && hash(read(runDir, 'tagger-policy.json')) === taggerPolicySha256
    && stableJSON(JSON.parse(policy)) === stableJSON(TAGGER_POLICY), 'Different tagger policy');

  const bytes = read(runDir, 'graph-export.json'), graphSha256 = hash(bytes);
  assert.ok(card.graphSha256 === graphSha256 && card.displayPolicy === SOUND_DISPLAY_POLICY,
    'Different graph or display policy');
  const graph = JSON.parse(bytes);
  // This path also rejects listener corrections and assisted results. Verify the
  // normal scorecard before adding the separate rule-based description line.
  const scored = scoreClips(manifest, displayedPredictions(manifest, graph));
  assert.ok(scored.complete && stableJSON(scored) === stableJSON(card.all), 'Browser decisions differ from scorecard');
  const nodes = graph.nodes.filter(n => n.audio);
  const byFile = new Map(nodes.map(n => [n.path ?? n.title, n.audio]));
  assert.ok(nodes.length === size && byFile.size === size, 'Missing or duplicate recordings');
  const labels = Object.create(null);
  for (const clip of manifest.clips) {
    const audio = byFile.get(clip.file);
    assert.ok(audio?.recognition?.mode === 'full' && audio.instrumentScan?.complete
      && audio.tagger?.revision === TAGGER_POLICY.revision && audio.confirmedDjTags === undefined,
    'Expected an unassisted full scan');
    assert.ok(audio.recognition.audioFingerprint === clip.sha256 && Math.abs(audio.durationSeconds - clip.seconds) < .001
      && hash(read(join(setDir, 'audio'), clip.file)) === clip.sha256, 'Different source audio');
    const rows = confidentSoundSummary(audio, 'full');
    const tags = [...new Set(rows.map(s => s.dimension + ':' + s.label))];
    const shown = new Set(rows.map(s => s.label));
    const timbre = timbreDescriptions(audio.timbre).filter(word => !shown.has(word)).map(word => 'character:' + word);
    // Count the secondary suggestions to document what a listener can see.
    // The main label comparison deliberately excludes these untested scores.
    const seen = new Set(rows.flatMap(s => [s.label, soundReviewKey(s.dimension, s.label)]));
    const extras = likelyExtraSounds(audio, { path: clip.file, title: clip.file }, seen)
      .map(s => s.dimension + ':' + s.label);
    labels[clip.id] = { sha256: clip.sha256, tags, timbre, extras };
  }
  return { manifestSha256, buildSha256: run.buildSha256, graphSha256, taggerPolicySha256, classifiers, labels };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [setDir, runDir] = process.argv.slice(2);
  assert.ok(setDir && runDir, 'Expected SET_DIR RUN_DIR');
  const evidence = extract(setDir, runDir);
  writeFileSync(join(runDir, 'catalog-evidence.json'), JSON.stringify(evidence) + '\n', { flag: 'wx', mode: 0o600 });
}
