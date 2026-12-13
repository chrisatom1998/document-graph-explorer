import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { hash, manifestDigest, soundClassifierHashes } from './core.mjs';

const cli = (entry, ...args) => spawnSync(process.execPath, ['node_modules/vite-node/dist/cli.mjs',
  entry, ...args], { encoding: 'utf8', timeout: 60_000 });

test('score CLI writes a real report and fails incomplete audio instead of silently succeeding', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dge-score-cli-'));
  try {
    const manifest = { version: 1, labels: ['source:voice'], clips: [{
      id: 'one', file: 'c000001.wav', sha256: 'a'.repeat(64), group: 'one',
      split: 'test', kind: 'mix', seconds: 30, truth: { 'source:voice': 1 },
      provenance: { type: 'published-annotation', reference: 'test fixture' },
    }] };
    const manifestPath = join(dir, 'manifest.json'), graphPath = join(dir, 'graph.json'), output = join(dir, 'score.json');
    writeFileSync(manifestPath, JSON.stringify(manifest));
    writeFileSync(graphPath, JSON.stringify({ nodes: [], edges: [] }));
    const result = cli('scripts/benchmarks/score.mjs', manifestPath, graphPath, output, 'test');
    assert.equal(result.status, 1, result.stderr || result.stdout);
    assert.equal(existsSync(output), true, 'CLI must write a score report');
    const report = JSON.parse(readFileSync(output, 'utf8'));
    assert.equal(report.graphSha256, hash(readFileSync(graphPath)));
    assert.equal(report.taggerPolicySha256, hash(readFileSync('src/audio/taggerPolicy.json')));
    assert.equal(report.all.complete, false);
    assert.equal(report.all.status.missing, 1);
    assert.equal(report.all.labels['source:voice'].fn, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('paired upload reports bind the scored graph and policy, and reject failed optional models', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dge-pair-cli-'));
  try {
    const policyBytes = readFileSync('src/audio/taggerPolicy.json');
    const policy = JSON.parse(policyBytes);
    const clip = { id: 'one', file: 'c000001.wav', sha256: hash('fixture'), group: 'one',
      split: 'test', kind: 'sample', seconds: 4, truth: { 'source:voice': 1 },
      provenance: { type: 'published-annotation', reference: 'test fixture' } };
    const manifest = { version: 1, labels: ['source:voice'], clips: [clip] };
    const intervals = [{ start: 0, end: clip.seconds }];
    const jobs = ['ast', 'clap', 'jamendo'].map(modelId => ({ modelId, status: 'complete',
      weightsVersion: 'weights', preprocessingVersion: 'preparation', planned: intervals, successful: intervals }));
    const scores = Object.fromEntries(policy.tags.map(t => [t.output, 0]));
    const decisions = JSON.parse(readFileSync('public/fusion-model/model.json')).labels.map(label => ({
      label, state: 'unavailable', headProbability: null, decisionProbability: null, source: 'unavailable',
      eligible: false, positiveGroups: 0, negativeGroups: 0,
    }));
    const audio = { durationSeconds: clip.seconds, instruments: [], instrumentScan: { complete: true },
      timbre: { version: 2, bands: [.1, .3, .3, .1, .1, .1], flatness: .2, airFlatness: .5,
        richness: .6, sustain: .5, inharmonicity: .1, crest: 2, scoopDb: 0, resonanceDb: 0 },
      fusion: { version: 1, scope: 'window', validation: 'unvalidated', planned: 1, omittedWindows: 0,
        identity: { modelSha256: hash('model'), policySha256: hash('policy'), scorerSha256: hash('scorer') },
        counts: { complete: 0, failed: 0, unsupported: 0, empty: 1 },
        windows: [{ ...intervals[0], decisions, status: 'empty' }] },
      recognition: { audioFingerprint: clip.sha256, status: 'complete', mode: 'full', jobs, observations: [], evidence: [] },
      tagger: { revision: policy.revision, windows: 1, intervals, scores,
        windowScores: Object.fromEntries(policy.tags.map(t => [t.output, [0]])) } };
    const graph = { nodes: [{ path: clip.file, audio }], edges: [] };
    const run = { mode: 'accuracy', valid: true, classifiers: soundClassifierHashes('public'), manifestSha256: manifestDigest(manifest), runs: [{
      valid: true, count: 1, complete: 1, elapsedMs: 100, pageErrors: [], requestFailures: [], stats: { pending: 0, requests: [] },
    }] };
    const before = join(dir, 'before'), after = join(dir, 'after'), output = join(dir, 'result.json');
    const save = (folder, name, data) => writeFileSync(join(folder, name + '.json'), JSON.stringify(data));
    for (const folder of [before, after]) {
      mkdirSync(folder);
      save(folder, 'manifest', manifest);
      save(folder, 'run', run);
      save(folder, 'graph-export', graph);
      writeFileSync(join(folder, 'tagger-policy.json'), policyBytes);
    }
    const score = cli('scripts/benchmarks/score.mjs', join(before, 'manifest.json'),
      join(before, 'graph-export.json'), join(before, 'scorecard.json'));
    assert.equal(score.status, 0, score.stderr);
    const card = JSON.parse(readFileSync(join(before, 'scorecard.json')));
    const pair = () => cli('scripts/upload-tags/browser-report.mjs', before, after, output);
    save(after, 'scorecard', card);
    const paired = pair();
    assert.equal(paired.status, 0, paired.stderr);
    assert.equal(JSON.parse(readFileSync(output)).after.fusion, 0);
    assert.equal(JSON.parse(readFileSync(output)).after.emptyFusionWindows, 1);
    save(after, 'scorecard', { ...card, classifiers: { ...card.classifiers, learned: hash('wrong head') } });
    assert.match(pair().stderr, /classifiers differ/);
    save(after, 'scorecard', { ...card, graphSha256: hash('other graph') });
    assert.match(pair().stderr, /different graph/);
    save(after, 'scorecard', { ...card, taggerPolicySha256: hash('other policy') });
    assert.match(pair().stderr, /matching tagger policy/);
    for (const [field, reason] of [['timbre', /timbre measurement/], ['fusion', /Missing eligible fusion/]]) {
      const original = audio[field];
      delete audio[field];
      save(after, 'graph-export', graph);
      save(after, 'scorecard', { ...card, graphSha256: hash(JSON.stringify(graph)) });
      assert.match(pair().stderr, reason);
      audio[field] = original;
    }
    audio.fusion = { version: 1, scope: 'window', validation: 'unvalidated', planned: 1,
      identity: { modelSha256: hash('model'), policySha256: hash('policy'), scorerSha256: hash('scorer') },
      counts: { complete: 0, failed: 1, unsupported: 0, empty: 0 }, omittedWindows: 1, windows: [] };
    save(after, 'graph-export', graph);
    save(after, 'scorecard', { ...card, graphSha256: hash(JSON.stringify(graph)) });
    assert.match(pair().stderr, /Failed fusion window/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
