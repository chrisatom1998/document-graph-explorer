// Pair two completed production imports. A successful import alone cannot
// guarantee the optional trained tagger answered or heard every window.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hash, manifestDigest, stableJSON } from '../benchmarks/core.mjs';
import { FULL_MIX_REVISION, FULL_MIX_WINDOW_SECONDS } from '../../src/audio/fullMixHeads';
import { fusionPresentation } from '../../src/audio/fusionPresentation';
import { FUSION_MINIMUM_SECONDS } from '../../src/audio/fusionRelease';
import { instrumentWindowStarts, INSTRUMENT_WINDOW_SECONDS } from '../../src/audio/instrumentEvidence';
import { TAGGER_POLICY, taggerWindowStarts, taggerTailStart, usesTaggerTail } from '../../src/audio/tagger';
import { sanitizeTimbre } from '../../src/audio/timbre';

const read = (dir, file) => JSON.parse(readFileSync(join(dir, file), 'utf8'));
const valid = n => Number.isFinite(n) && n >= 0 && n <= 1;
const near = (actual, expected) => assert.ok(Math.abs(expected - actual) < .001, 'Unexpected audio interval');

function checkIntervals(windows, starts, seconds) {
  assert.equal(windows.length, starts.length, 'Incomplete model windows');
  windows.forEach((w, i) => {
    near(w.start, starts[i]);
    near(w.end, Math.min(seconds, starts[i] + INSTRUMENT_WINDOW_SECONDS));
  });
}

// Native job completion alone does not imply that the optional fusion
// scorer finished, or that its results qualified for display.
function fusionCoverage(audio, starts) {
  if (!audio.fusion) return null;
  const f = fusionPresentation(audio.fusion, audio.durationSeconds, 'full');
  assert.ok(f, 'Malformed fusion evidence');
  assert.equal(f.counts.failed, 0, 'Failed fusion window');
  assert.equal(f.omittedWindows, 0, 'Omitted fusion window');
  assert.equal(audio.fusion.planned, starts.length, 'Unexpected fusion plan');
  checkIntervals(f.windows, starts, audio.durationSeconds);
  assert.equal(f.counts.unsupported, 0, 'Unsupported fusion window');
  // Empty native input (silence) is a legitimate abstention.
  if (f.counts.complete) assert.ok(f.qualified, 'Unqualified fusion evidence');
  return { qualified: f.qualified, counts: f.counts, statuses: f.windows.map(w => w.status), identity: audio.fusion.identity };
}

function coverage(audio, policy) {
  assert.equal(audio.recognition?.mode, 'full');
  assert.equal(audio.recognition.status, 'complete');
  assert.ok(audio.instrumentScan?.complete, 'Incomplete instrument scan');
  assert.notEqual(audio.stage, 'preview');
  const t = audio.tagger, seconds = audio.durationSeconds;
  // These reference panels contain audible recordings. A matching absence
  // on both arms could conceal a missing model or a broken measurement.
  assert.ok(sanitizeTimbre(audio.timbre), 'Missing or invalid timbre measurement');
  assert.ok(seconds < FUSION_MINIMUM_SECONDS || audio.fusion, 'Missing eligible fusion evidence');
  assert.ok(seconds < FULL_MIX_WINDOW_SECONDS - .001 || audio.fullMix, 'Missing eligible full-mix evidence');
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
  } else assert.equal(t.tail, undefined, 'Unexpected overlapping tail');
  assert.deepEqual(Object.keys(t.scores).sort(), policy.tags.map(t => t.output).sort(), 'Different tagger outputs');
  for (const tag of policy.tags) {
    const { output } = tag;
    const values = t.windowScores?.[output];
    assert.ok(values?.length === starts.length && values.every(valid), 'Missing windows for ' + output);
    assert.equal(t.scores[output], Math.max(...values));
    if (tail !== undefined && usesTaggerTail(tag)) assert.ok(valid(t.tail?.scores[output]), 'Missing tail for ' + output);
  }
  const nativeStarts = instrumentWindowStarts(seconds);
  const jobs = {};
  for (const job of audio.recognition.jobs) {
    const { modelId, status, weightsVersion, preprocessingVersion, promptVersion } = job;
    assert.ok(!Object.hasOwn(jobs, modelId), 'Duplicate model job');
    const skipped = modelId === 'jamendo' && seconds < FUSION_MINIMUM_SECONDS;
    assert.equal(status, skipped ? 'unsupported' : 'complete', 'Unexpected job status for ' + modelId);
    if (['ast', 'clap', 'jamendo'].includes(modelId)) {
      checkIntervals(job.planned, nativeStarts, seconds);
      checkIntervals(job.successful, skipped ? [] : nativeStarts, seconds);
    }
    jobs[modelId] = { status, weightsVersion, preprocessingVersion, promptVersion };
  }
  for (const id of ['ast', 'clap', 'jamendo']) assert.ok(jobs[id], 'Missing model job for ' + id);
  const fusion = fusionCoverage(audio, nativeStarts);
  let fullMix = null;
  if (audio.fullMix) {
    const { revision, windows } = audio.fullMix;
    assert.equal(revision, FULL_MIX_REVISION, 'Stale full-mix heads');
    assert.ok(seconds >= FULL_MIX_WINDOW_SECONDS - .001 && Number.isInteger(windows)
      && windows > 0 && windows <= nativeStarts.length, 'Invalid full-mix coverage');
    // A completed fusion window here has full-length AST, Jamendo and CLAP
    // inputs. Empty windows may legitimately have no CLAP embedding.
    assert.ok(fusion && windows >= fusion.counts.complete, 'Missing eligible full-mix windows');
    fullMix = { revision, windows };
  }
  return { jobs, tagger: starts.length, tail: tail !== undefined, fullMix, fusion };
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
  const run = read(dir, 'run.json'), scores = read(dir, 'scorecard.json'), manifest = read(dir, 'manifest.json');
  const graphBytes = readFileSync(join(dir, 'graph-export.json')), policyBytes = readFileSync(join(dir, 'tagger-policy.json'));
  assert.equal(scores.graphSha256, hash(graphBytes), 'Scorecard belongs to a different graph. Rescore this export.');
  assert.equal(scores.taggerPolicySha256, hash(policyBytes), 'Rescore with the matching tagger policy checkout.');
  assert.ok(run.classifiers && scores.classifiers, 'Missing sound classifier identities.');
  assert.deepEqual(run.classifiers, scores.classifiers, 'The scored classifiers differ from the production build.');
  const graph = JSON.parse(graphBytes.toString('utf8')), policy = JSON.parse(policyBytes.toString('utf8'));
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
    assert.equal(audio?.recognition?.audioFingerprint, c.sha256, 'Graph audio differs from the manifest');
    near(audio.durationSeconds, c.seconds);
    return coverage(audio, policy);
  });
  assert.equal(pipelines.length, r.count);
  const summary = { manifest: run.manifestSha256, build: run.buildSha256, policy: scores.displayPolicy,
    classifiers: run.classifiers,
    graphSha256: scores.graphSha256, taggerPolicySha256: scores.taggerPolicySha256,
    tagger: policy.revision, browser: run.browser, hardware: run.hardware, identityOnnx: run.identityOnnx,
    clips: r.count, seconds: r.elapsedMs / 1000, coverageDigest: hash(stableJSON(pipelines)),
    taggerWindows: pipelines.reduce((n, p) => n + p.tagger, 0), tails: pipelines.filter(p => p.tail).length,
    fullMix: pipelines.filter(p => p.fullMix).length, fusion: pipelines.filter(p => p.fusion?.qualified).length,
    fullMixWindows: pipelines.reduce((n, p) => n + (p.fullMix?.windows ?? 0), 0),
    fusionWindows: pipelines.reduce((n, p) => n + (p.fusion?.counts.complete ?? 0), 0),
    emptyFusionWindows: pipelines.reduce((n, p) => n + (p.fusion?.counts.empty ?? 0), 0),
    jamendo: pipelines.filter(p => p.jobs.jamendo.status === 'complete').length };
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

const [beforePath, afterPath, output] = process.argv.slice(2);
if (!output) throw new Error('Usage: vite-node scripts/upload-tags/browser-report.mjs BEFORE AFTER REPORT.json');
const before = summarize(beforePath), after = summarize(afterPath);
for (const fixed of ['fullMix', 'prompts']) {
  assert.equal(before.classifiers[fixed], after.classifiers[fixed], 'Mismatched ' + fixed);
}
for (const key of ['manifest', 'tagger', 'browser', 'hardware', 'identityOnnx', 'clips', 'coverageDigest']) {
  assert.deepEqual(before[key], after[key], 'Mismatched ' + key);
}
const change = after.seconds / before.seconds - 1;
writeFileSync(output, JSON.stringify({ before, after, relativeTimeChange: change }, null, 2) + '\n');
console.log(before.clips, 'complete paired uploads. Relative time change', change);
