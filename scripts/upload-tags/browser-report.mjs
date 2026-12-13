// Pair two completed production imports. A successful import alone cannot
// guarantee the optional trained tagger answered or heard every window.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hash, manifestDigest, stableJSON } from '../benchmarks/core.mjs';
import { TAGGER_POLICY, taggerWindowStarts, taggerTailStart } from '../../src/audio/tagger';

const [beforePath, afterPath, output] = process.argv.slice(2);
if (!output) throw new Error('Usage: vite-node scripts/upload-tags/browser-report.mjs BEFORE AFTER REPORT.json');
const read = (dir, file) => JSON.parse(readFileSync(join(dir, file), 'utf8'));
const valid = n => Number.isFinite(n) && n >= 0 && n <= 1;
const near = (actual, expected) => assert.ok(Math.abs(expected - actual) < .001, 'Unexpected audio interval');

function coverage(audio, policy) {
  assert.equal(audio.recognition?.mode, 'full');
  assert.equal(audio.recognition.status, 'complete');
  assert.notEqual(audio.stage, 'preview');
  const t = audio.tagger, seconds = audio.durationSeconds;
  const starts = taggerWindowStarts(seconds), tail = taggerTailStart(seconds);
  assert.ok(starts.length > 0);
  assert.equal(t?.revision, policy.revision, 'Missing or stale tagger');
  assert.equal(t.windows, starts.length);
  assert.equal(t.intervals.length, starts.length);
  t.intervals.forEach((w, i) => {
    near(w.start, starts[i]);
    near(w.end, Math.min(seconds, w.start + TAGGER_POLICY.input.windowSamples / TAGGER_POLICY.input.sampleRate));
  });
  if (tail !== undefined) {
    near(t.tail?.start, tail);
    near(t.tail?.end, seconds);
  }
  for (const { output, tail: usesTail } of policy.tags) {
    const values = t.windowScores?.[output];
    assert.ok(values?.length === starts.length && values.every(valid), 'Missing windows for ' + output);
    assert.equal(t.scores[output], Math.max(...values));
    if (tail !== undefined && usesTail) assert.ok(valid(t.tail?.scores[output]), 'Missing tail for ' + output);
  }
  const jobs = Object.fromEntries(audio.recognition.jobs.map(job => [job.modelId, job.status]));
  assert.equal(jobs.clap, 'complete');
  assert.equal(jobs.ast, 'complete');
  assert.ok(Object.values(jobs).every(s => s === 'complete' || s === 'unsupported'));
  return { jobs, tagger: starts.length, tail: tail !== undefined, fullMix: !!audio.fullMix, fusion: !!audio.fusion };
}

function totals(rows) {
  const values = Object.values(rows);
  const sum = k => values.reduce((n, r) => n + r[k], 0);
  const tp = sum('tp'), fp = sum('fp'), fn = sum('fn'), tn = sum('tn');
  assert.equal(sum('unscored'), 0);
  const ratio = (n, d) => d ? n / d : null;
  const f1 = values.filter(r => r.positiveSupport).map(r => r.f1);
  return { tp, fp, fn, tn, unknown: sum('unknown'), precision: ratio(tp, tp + fp), recall: ratio(tp, tp + fn),
    f1: ratio(2 * tp, 2 * tp + fp + fn), macroF1: ratio(f1.reduce((a, b) => a + b, 0), f1.length), measured: f1.length };
}

function summarize(dir) {
  const run = read(dir, 'run.json'), graph = read(dir, 'graph-export.json'), scores = read(dir, 'scorecard.json');
  const manifest = read(dir, 'manifest.json'), policy = read(dir, 'tagger-policy.json');
  assert.equal(policy.modelSha256, TAGGER_POLICY.modelSha256);
  assert.deepEqual(policy.input, TAGGER_POLICY.input);
  assert.ok(run.valid && run.mode === 'accuracy' && run.runs.length === 1);
  const r = run.runs[0];
  assert.ok(r.valid && r.count === r.complete && r.elapsedMs > 0 && !r.timedOut);
  assert.equal(r.requestFailures.length + r.pageErrors.length + r.stats.pending, 0);
  assert.ok(r.stats.requests.every(req => !req.failed));
  assert.equal(run.manifestSha256, manifestDigest(manifest));
  const byName = new Map(graph.nodes.filter(n => n.audio).map(n => [n.path ?? n.title, n.audio]));
  assert.equal(byName.size, r.count);
  const pipelines = manifest.clips.filter(c => c.split === 'test').map(c => {
    const audio = byName.get(c.file);
    near(audio.durationSeconds, c.seconds);
    return coverage(audio, policy);
  });
  assert.equal(pipelines.length, r.count);
  const summary = { manifest: run.manifestSha256, build: run.buildSha256, policy: scores.displayPolicy,
    tagger: policy.revision, browser: run.browser, hardware: run.hardware, identityOnnx: run.identityOnnx,
    clips: r.count, seconds: r.elapsedMs / 1000, coverageDigest: hash(stableJSON(pipelines)),
    taggerWindows: pipelines.reduce((n, p) => n + p.tagger, 0), tails: pipelines.filter(p => p.tail).length,
    fullMix: pipelines.filter(p => p.fullMix).length, fusion: pipelines.filter(p => p.fusion).length,
    jamendo: pipelines.filter(p => p.jobs.jamendo === 'complete').length };
  for (const tier of ['all', 'likely']) {
    const s = scores[tier];
    assert.equal(s.manifestSha256, run.manifestSha256);
    assert.ok(s.complete && s.clips === r.count && s.split === 'test');
    summary[tier] = { overall: totals(s.labels) };
    for (const k of ['oneShots', 'shortSamples', 'medium', 'longSamples', 'songs']) {
      const section = s.slices[k];
      if (section.clips) summary[tier][k] = { clips: section.clips, ...totals(section.labels) };
    }
  }
  return summary;
}

const before = summarize(beforePath), after = summarize(afterPath);
for (const key of ['manifest', 'tagger', 'browser', 'hardware', 'identityOnnx', 'clips', 'coverageDigest']) {
  assert.deepEqual(before[key], after[key], 'Mismatched ' + key);
}
const change = after.seconds / before.seconds - 1;
writeFileSync(output, JSON.stringify({ before, after, relativeTimeChange: change }, null, 2) + '\n');
console.log(before.clips, 'complete paired uploads. Relative time change', change);
