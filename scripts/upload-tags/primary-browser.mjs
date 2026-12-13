// Offline replay only. Apply the blind listening answers to a completed
// full browser import. One answer per clip, including valid empty lists.
// node_modules/.bin/vite-node --script scripts/upload-tags/primary-browser.mjs SET RUN ANSWERS REPORT
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ASTRA_PRIMARY_LABELS, validAstraPrimary } from '../../src/ai/astraPrimary';
import { ASTRA_PRIMARY_PROMPT } from '../../src/ai/astraPrimaryRequest';
import { ASTRA_MODEL } from '../../src/ai/astraTagCheck';
import { isAstraEligible } from '../../src/audio/astraEligibility';
import { isReliableSound } from '../../src/audio/confidentSoundSummary';
import { inPrimaryScope } from '../../src/audio/primarySounds';
import { displayedSounds } from '../../src/audio/soundFilterTags';
import { hash, scoreClips, stableJSON } from '../benchmarks/core.mjs';
import { benchmark, displayKeys } from './assisted-astra.lib.mjs';

const ANSWERS = '2aec83b9c946f3534fee99094e8ff5b542ca085f6e6f9aa73b072cf84bed94d5';
const PROMPT = 'df6956cdd8a34a2cdbfdd5da7e202905165bf54f7c84d9ffd3d476f9a77076d4';

export function sealedAnswers(bytes) {
  assert.equal(hash(bytes), ANSWERS, 'Expected the sealed mixed-recording answers');
  const answers = JSON.parse(bytes);
  assert.equal(Object.keys(answers).length, 1402);
  assert.ok(Object.entries(answers).every(([id, labels]) => /^fsd50k-eval:\d+$/.test(id) && validAstraPrimary(labels)));
  return answers;
}

// Aggregate counts before taking ratios. Never export error IDs from scoreClips.
function summarize(scores) {
  assert.ok(scores.complete);
  const rows = Object.values(scores.labels);
  const sum = key => rows.reduce((total, row) => total + row[key], 0);
  assert.equal(sum('unscored') + sum('unknown'), 0);
  const tp = sum('tp'), fp = sum('fp'), fn = sum('fn');
  const ratio = (a, b) => b ? a / b : null;
  const measured = rows.filter(r => r.positiveSupport);
  return { tp, fp, fn, tn: sum('tn'), precision: ratio(tp, tp + fp), recall: ratio(tp, tp + fn),
    f1: ratio(2 * tp, 2 * tp + fp + fn), macroF1: ratio(measured.reduce((s, r) => s + r.f1, 0), measured.length),
    measured: measured.length };
}

export function replay(manifest, graph, answers, scorecard) {
  const byFile = new Map(graph.nodes.filter(n => n.audio).map(n => [n.path ?? n.title, n.audio]));
  const seen = new Set();
  const inputs = manifest.clips.map(clip => {
    const reference = clip.provenance.reference.split(' ').at(-1);
    assert.ok(/^fsd50k-eval:\d+$/.test(reference) && !seen.has(reference), 'Invalid or repeated reference');
    seen.add(reference);
    const labels = answers[reference], audio = byFile.get(clip.file);
    assert.ok(validAstraPrimary(labels), 'Missing or invalid blind answer');
    assert.equal(audio?.recognition?.audioFingerprint, clip.sha256, 'Different browser recording');
    return { clip, audio, labels };
  });
  function run(localShort) {
    const coverage = { clips: inputs.length, astra: 0, emptyAnswers: 0, localOnly: 0 };
    const estimates = inputs.map(({ clip, audio, labels }) => {
      const use = localShort !== undefined && isAstraEligible(audio.durationSeconds, 'primary', localShort);
      if (use) {
        coverage.astra++;
        if (!labels.length) coverage.emptyAnswers++;
      } else coverage.localOnly++;
      // Skip filename hints in every arm. The app handles aliases and
      // reliable evidence, including the case where Astra heard nothing.
      const { scored } = displayedSounds(audio, undefined, 'full', use ? labels : undefined);
      return { id: clip.id, scored };
    });
    const result = { coverage };
    for (const [name, tier] of [['all', 'all'], ['reliableOnly', 'likely']]) {
      const scores = scoreClips(manifest, estimates.map(({ id, scored }) => ({ id, status: 'complete',
        labels: displayKeys(tier === 'all' ? scored : scored.filter(isReliableSound), manifest.labels) })));
      if (localShort === undefined) {
        assert.equal(hash(stableJSON(scores)), hash(stableJSON(scorecard[tier])), 'Different local ' + tier + ' scorecard');
      }
      result[name] = summarize(scores);
    }
    return result;
  }
  return { local: run(), primary: run(false), keepUnder10Local: run(true) };
}

export function score(setDir, runDir, answerFile) {
  const { manifest, origin } = benchmark(setDir, runDir);
  assert.equal(origin.cohort, 'mixed', 'Expected the 36-file mixed browser set');
  assert.equal(ASTRA_MODEL, 'openai/gpt-6.3-astra');
  assert.equal(hash(ASTRA_PRIMARY_PROMPT), PROMPT, 'The direct listening prompt changed');
  assert.deepEqual(manifest.labels.map(key => key.split(':')[1]).sort(), [...ASTRA_PRIMARY_LABELS].sort());
  for (const clip of manifest.clips) {
    assert.equal(hash(readFileSync(join(setDir, 'audio', clip.file))), clip.sha256, 'Changed browser audio');
  }
  const read = (name, digest) => {
    const bytes = readFileSync(join(runDir, name));
    assert.equal(hash(bytes), digest, 'Changed ' + name);
    return JSON.parse(bytes);
  };
  const comparisons = replay(manifest, read('graph-export.json', origin.graphSha256),
    sealedAnswers(readFileSync(answerFile)), read('scorecard.json', origin.scorecardSha256));
  const primaryScope = manifest.labels.filter(key => inPrimaryScope(...key.split(':')));
  // When every measured tag and clip is routed to Astra, the app should
  // reproduce the original Python subset counts, including empty answers.
  if (primaryScope.length === manifest.labels.length && !comparisons.primary.coverage.localOnly) {
    const frozen = new URL('../../docs/evaluations/upload-accuracy-2026-12-13/frozen/astra.json', import.meta.url);
    const { browserSubset } = JSON.parse(readFileSync(frozen));
    assert.equal(origin.manifestSha256, browserSubset.manifest);
    for (const key of ['tp', 'fp', 'fn']) {
      assert.equal(comparisons.primary.all[key], browserSubset[key], 'Different direct browser decisions');
    }
  }
  for (const name of ['audio/soundFilterTags.ts', 'audio/astraEligibility.ts', 'audio/primarySounds.ts', 'ai/astraPrimary.ts']) {
    origin.sourceSha256[name] = hash(readFileSync(new URL('../../src/' + name, import.meta.url)));
  }
  return { diagnostic: 'Blind audio answers replayed on full browser evidence. No live provider requests.',
    ...origin, model: ASTRA_MODEL, source: 'agents', promptSha256: PROMPT, answersSha256: ANSWERS,
    labels: manifest.labels.length, primaryScope, comparisons };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const args = process.argv.slice(2);
  assert.equal(args.length, 4, 'Expected SET RUN ANSWERS NEW_REPORT.json');
  const report = score(...args.slice(0, 3));
  writeFileSync(args[3], JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify(report.comparisons, null, 2));
}
