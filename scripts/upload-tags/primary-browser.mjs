// Offline replay only. Apply the blind listening answers to a completed
// full browser import. One answer per clip, including valid empty lists.
// node_modules/.bin/vite-node --script scripts/upload-tags/primary-browser.mjs SET RUN ANSWERS REPORT [SINGLE_ANSWERS]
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
const SINGLES = '12f5c5d15789ee8fbaf419fe2ac3655d856ccf9e20c15af2d3b1c8f634fbb078';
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

function byDuration(scores) {
  assert.ok(scores.complete);
  const parts = {};
  for (const key of ['oneShots', 'shortSamples', 'medium', 'longSamples', 'songs']) {
    const part = scores.slices[key];
    if (part.clips) parts[key] = { clips: part.clips, ...summarize(part) };
  }
  return { ...summarize(scores), parts };
}

// The unassisted answers span the full vocabulary, even if the app
// ultimately routes just a subset of the measured decisions to Astra.
export function repeatCheck(manifest, batched, singles) {
  const keys = new Map(manifest.labels.map(key => [key.split(':')[1], key]));
  const score = answers => byDuration(scoreClips(manifest, manifest.clips.map(clip => {
    const tags = answers[clip.provenance.reference.split(' ').at(-1)];
    assert.ok(validAstraPrimary(tags) && tags.every(t => keys.has(t)), 'Invalid or missing repeat');
    return { id: clip.id, status: 'complete', labels: tags.map(t => keys.get(t)) };
  })));
  const batch = score(batched), single = score(singles);
  let identical = 0, added = 0, removed = 0;
  for (const clip of manifest.clips) {
    const id = clip.provenance.reference.split(' ').at(-1);
    const a = batched[id], b = singles[id];
    if (a.length === b.length && a.every(t => b.includes(t))) identical++;
    added += b.filter(t => !a.includes(t)).length;
    removed += a.filter(t => !b.includes(t)).length;
  }
  return { clips: manifest.clips.length, identical, added, removed, batch, single };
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
  const scope = new Set(manifest.labels.filter(key => inPrimaryScope(...key.split(':'))));
  const localKeys = new Map();
  function run(localShort, allLabels = false) {
    const coverage = { clips: inputs.length, astra: 0, emptyAnswers: 0, localOnly: 0 };
    const estimates = inputs.map(({ clip, audio, labels }) => {
      const use = localShort !== undefined && isAstraEligible(audio.durationSeconds, 'primary', localShort);
      if (use) {
        coverage.astra++;
        if (!labels.length) coverage.emptyAnswers++;
      } else coverage.localOnly++;
      // Skip filename hints in every arm. The app handles aliases and
      // reliable evidence, including the case where Astra heard nothing.
      const { scored } = displayedSounds(audio, undefined, 'full', use ? labels : undefined, allLabels);
      const keys = displayKeys(scored, manifest.labels).filter(key => manifest.labels.includes(key));
      if (localShort === undefined) localKeys.set(clip.id, keys);
      else {
        const expected = manifest.labels.filter(key => {
          if (!use || (!allLabels && !scope.has(key))) return localKeys.get(clip.id).includes(key);
          return labels.includes(key.split(':')[1]);
        });
        assert.deepEqual(keys.sort(), expected.sort(), 'Display differs from the measured label selection');
      }
      return { id: clip.id, scored };
    });
    const result = { coverage };
    for (const [name, tier] of [['all', 'all'], ['reliableOnly', 'likely']]) {
      const scores = scoreClips(manifest, estimates.map(({ id, scored }) => ({ id, status: 'complete',
        labels: displayKeys(tier === 'all' ? scored : scored.filter(isReliableSound), manifest.labels) })));
      if (localShort === undefined) {
        assert.equal(hash(stableJSON(scores)), hash(stableJSON(scorecard[tier])), 'Different local ' + tier + ' scorecard');
      }
      result[name] = byDuration(scores);
      if (tier === 'all') {
        result.selectedLabels = {};
        for (const [key, row] of Object.entries(scores.labels)) {
          if (inPrimaryScope(...key.split(':'))) {
            const { tp, fp, fn, tn, precision, recall, f1 } = row;
            result.selectedLabels[key] = { tp, fp, fn, tn, precision, recall, f1 };
          }
        }
      }
    }
    return result;
  }
  return { local: run(), primary: run(false), allLabels: run(false, true),
    selectedKeepUnder10Local: run(true), keepUnder10Local: run(true, true) };
}

export function score(setDir, runDir, answerFile, singleFile) {
  const { manifest, origin } = benchmark(setDir, runDir);
  assert.ok(['mixed', 'focused'].includes(origin.cohort), 'Expected an FSD50K browser set');
  assert.equal(ASTRA_MODEL, 'gpt-6.3-astra');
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
  const graph = read('graph-export.json', origin.graphSha256);
  const card = read('scorecard.json', origin.scorecardSha256);
  const answers = sealedAnswers(readFileSync(answerFile));
  const comparisons = replay(manifest, graph, answers, card);
  let repeat;
  if (singleFile) {
    assert.equal(origin.cohort, 'mixed', 'Single-clip answers belong to the 36-file mixed set');
    const bytes = readFileSync(singleFile);
    assert.equal(hash(bytes), SINGLES, 'Expected the sealed one-clip answers');
    const singles = JSON.parse(bytes);
    repeat = { answersSha256: SINGLES, ...repeatCheck(manifest, answers, singles),
      comparisons: replay(manifest, graph, singles, card) };
  }
  const primaryScope = manifest.labels.filter(key => inPrimaryScope(...key.split(':')));
  // When every measured tag and clip is routed to Astra, the app should
  // reproduce the original Python subset counts, including empty answers.
  assert.deepEqual(primaryScope.slice().sort(), ['effect:siren', 'source:drums']);
  if (origin.cohort === 'mixed' && !comparisons.allLabels.coverage.localOnly) {
    const frozen = new URL('../../docs/evaluations/upload-accuracy-2026-12-13/frozen/astra.json', import.meta.url);
    const { browserSubset } = JSON.parse(readFileSync(frozen));
    assert.equal(origin.manifestSha256, browserSubset.manifest);
    for (const key of ['tp', 'fp', 'fn']) {
      assert.equal(comparisons.allLabels.all[key], browserSubset[key], 'Different direct browser decisions');
    }
  }
  for (const name of ['audio/soundFilterTags.ts', 'audio/astraEligibility.ts', 'audio/astraPolicy.json',
    'audio/primarySounds.ts', 'ai/astraPrimary.ts']) {
    origin.sourceSha256[name] = hash(readFileSync(new URL('../../src/' + name, import.meta.url)));
  }
  return { diagnostic: 'Blind audio answers replayed on full browser evidence. No live provider requests.',
    ...origin, model: 'openai/' + ASTRA_MODEL, source: 'agents', promptSha256: PROMPT, answersSha256: ANSWERS,
    labels: manifest.labels.length, primaryScope, comparisons, repeat };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const args = process.argv.slice(2);
  assert.ok([4, 5].includes(args.length), 'Expected SET RUN ANSWERS NEW_REPORT.json [SINGLE_ANSWERS]');
  const report = score(...args.slice(0, 3), args[4]);
  writeFileSync(args[3], JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify(report.comparisons, null, 2));
}
