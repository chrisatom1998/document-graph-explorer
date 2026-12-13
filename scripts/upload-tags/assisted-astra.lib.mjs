// Offline diagnostic of the app's optional checker on public, blinded
// browser benchmarks. No API client, remote inference or user-library input.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hash, manifestDigest, scoreClips, soundClassifierHashes, stableJSON, validateManifest } from '../benchmarks/core.mjs';
import { ASTRA_CANDIDATES, localShownTags } from '../../src/ai/astraTagRun';
import { ASTRA_MODEL, ASTRA_SAMPLE_RATE, ASTRA_SECONDS, ASTRA_YES, astraClip, readAstraVerdict } from '../../src/ai/astraTagCheck';
import { astraPrompt, parseAstraReply } from '../../api/astra';
import { applyAstraTags } from '../../src/audio/astraSoundSummary';
import { confidentSoundSummary, SOUND_DISPLAY_POLICY } from '../../src/audio/confidentSoundSummary';
import { validateCopilotWave } from '../../src/audio/copilotWave';
import { soundLabelText } from '../../src/audio/djTags';
import { soundReviewKey } from '../../src/audio/soundReviewIdentity';
import { TAGGER_POLICY } from '../../src/audio/tagger';

const COHORTS = {
  '438a89b34de85f68b7bb0d3e665c589cebe34c0dbb39a09692b84eb1aa45e701': ['mixed', 36],
  '9824ff339699403f4e3aa9ac191c12e80d08e13694e04a99d14bb8ab22ccfb96': ['controls', 54],
  '4241d4ece27ef63b14c87242966290b3c09ccb1807684e85b115c4ded807d428': ['focused', 80],
};
const read = (dir, file) => readFileSync(join(dir, file));
const json = (dir, file) => JSON.parse(read(dir, file));
const sealText = value => stableJSON(value) + '\n';
const sha = value => hash(sealText(value));
const write = (dir, file, contents) => writeFileSync(join(dir, file), contents, { flag: 'wx' });
const candidates = tags => ASTRA_CANDIDATES.filter(label => !tags.includes(label));
const asked = tags => new Set(tags.map(soundLabelText)).size;
function shown(tags) {
  const checked = [...new Set(tags.map(soundLabelText))];
  const possible = [...new Set(candidates(tags).map(soundLabelText))].filter(t => !checked.includes(t));
  return [checked, possible];
}
// Preserve the provider-prefixed ID recorded by the original offline sessions.
export const instructions = Object.freeze({ model: 'openai/' + ASTRA_MODEL, threshold: ASTRA_YES, sampleRate: ASTRA_SAMPLE_RATE,
  seconds: ASTRA_SECONDS, candidatesSha256: sha(ASTRA_CANDIDATES) });

// Use the same FFmpeg channel mix and resampling as decodeMusic.ts. Consume
// the complete WAV before cropping to avoid a broken pipe on long controls.
// The longest file in the frozen cohorts is 75 seconds. Only very short
// clips need extra silence for delivery through the listening interface.
export function playback(wav, seconds) {
  assert.equal(ASTRA_SAMPLE_RATE, 16000);
  assert.equal(ASTRA_SECONDS, 30);
  const pcm = execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'wav', '-i', 'pipe:0',
    '-map', '0:a:0', '-vn', '-ac', '1', '-ar', String(ASTRA_SAMPLE_RATE), '-f', 'f32le', 'pipe:1'],
  { input: wav, timeout: 30000, maxBuffer: 8 << 20 });
  const frames = Math.min(pcm.length / 4, ASTRA_SECONDS * ASTRA_SAMPLE_RATE);
  assert.ok(frames > 0 && Number.isInteger(frames) && Math.abs(Math.min(seconds, ASTRA_SECONDS) * ASTRA_SAMPLE_RATE - frames) < 2,
    'Incomplete or incorrect recording');
  const paddingFrames = frames < ASTRA_SAMPLE_RATE / 10 ? ASTRA_SAMPLE_RATE / 4 - frames : 0;
  const samples = new Float32Array(frames + paddingFrames);
  for (let i = 0; i < frames; i++) samples[i] = pcm.readFloatLE(i * 4);
  const audio = Buffer.from(astraClip(samples), 'base64');
  assert.equal(validateCopilotWave(audio), samples.length / ASTRA_SAMPLE_RATE);
  return { audio, frames, paddingFrames, truncated: seconds > ASTRA_SECONDS };
}

// Same display-key handling as scripts/benchmarks/displayed-predictions.mjs.
// The saved local scorecard must reproduce exactly, including each error ID.
export function displayKeys(rows, vocabulary) {
  const aliases = new Map(vocabulary.map(key => [soundReviewKey(...key.split(':')), key]));
  return [...new Set(rows.map(({ dimension, label }) => {
    const key = dimension + ':' + label;
    if (key === 'source:violin' && vocabulary.includes('source:violin / fiddle')) return 'source:violin / fiddle';
    return vocabulary.includes(key) ? key : aliases.get(soundReviewKey(dimension, label)) ?? key;
  }))];
}

export function localTask(clip, audio, vocabulary) {
  assert.ok(audio?.recognition?.mode === 'full' && audio.recognition.status === 'complete'
    && audio.stage !== 'preview' && audio.instrumentScan?.complete && audio.tagger?.revision === TAGGER_POLICY.revision,
  'Expected a complete, unassisted full scan');
  assert.ok(audio.recognition.audioFingerprint === clip.sha256 && Math.abs(audio.durationSeconds - clip.seconds) < .001,
    'Browser and reference audio differ');
  assert.ok(audio.confirmedInstruments === undefined && audio.confirmedDjTags === undefined && !audio.soundReviews?.length
    && !audio.soundTagFixes?.length && !audio.copilotProperties, 'Listener edits and assistant output are excluded');
  const rows = confidentSoundSummary(audio, 'full');
  const tags = localShownTags(audio, { path: '', title: '' });
  assert.deepEqual(tags, [...new Set(rows.map(r => r.label))], 'Unexpected filename or display evidence');
  const code = 'C' + hash('assisted-v1|' + clip.sha256).slice(0, 12);
  const prompt = astraPrompt(...shown(tags));
  const prediction = { id: clip.id, status: 'complete', labels: displayKeys(rows, vocabulary) };
  return { code, clip, tags, rows, audio, prompt, prediction };
}

export function benchmark(setDir, runDir) {
  const manifest = validateManifest(json(setDir, 'manifest.json'));
  const manifestSha256 = manifestDigest(manifest);
  const [cohort, size] = COHORTS[manifestSha256] ?? [];
  assert.ok(cohort && manifest.clips.length === size && manifest.clips.every(c => c.split === 'test'),
    'Only frozen public browser cohorts are eligible');
  assert.equal(read(setDir, 'manifest.sha256').toString().trim(), manifestSha256);
  assert.equal(manifestDigest(json(runDir, 'manifest.json')), manifestSha256);
  const run = json(runDir, 'run.json'), scores = json(runDir, 'scorecard.json');
  const r = run.runs[0];
  assert.ok(run.valid && run.mode === 'accuracy' && run.split === 'test' && run.runs.length === 1 && r.valid
    && r.count === size && r.complete === size && !r.timedOut && !r.pageErrors.length && !r.requestFailures.length,
  'Missing or incomplete browser run');
  assert.equal(run.manifestSha256, manifestSha256);
  assert.match(run.buildSha256, /^[a-f0-9]{64}$/);
  const source = name => readFileSync(new URL('../../src/' + name, import.meta.url));
  const graph = read(runDir, 'graph-export.json');
  const policy = source('audio/taggerPolicy.json');
  assert.equal(scores.graphSha256, hash(graph));
  assert.equal(scores.displayPolicy, SOUND_DISPLAY_POLICY);
  assert.equal(scores.taggerPolicySha256, hash(policy));
  assert.equal(hash(read(runDir, 'tagger-policy.json')), hash(policy));
  assert.equal(stableJSON(TAGGER_POLICY), stableJSON(JSON.parse(policy)));
  const classifiers = soundClassifierHashes(fileURLToPath(new URL('../../public/', import.meta.url)));
  assert.deepEqual(scores.classifiers, classifiers);
  assert.deepEqual(run.classifiers, classifiers);
  const nodes = JSON.parse(graph).nodes.filter(n => n.audio);
  const byName = new Map(nodes.map(n => [n.path ?? n.title, n.audio]));
  assert.ok(byName.size === size && nodes.length === size, 'Missing or duplicate browser recordings');
  const entries = manifest.clips.map(c => localTask(c, byName.get(c.file), manifest.labels));
  assert.equal(new Set(entries.map(t => t.code)).size, size);
  const local = scoreClips(manifest, entries.map(e => e.prediction));
  assert.ok(local.complete && sha(local) === sha(scores.all), 'Local decisions do not reproduce the browser scorecard');
  const sourceSha256 = Object.fromEntries(['ai/astraTagRun.ts', 'ai/astraTagCheck.ts', 'audio/astraSoundSummary.ts',
    'audio/confidentSoundSummary.ts', 'audio/djTags.ts', 'audio/copilotWave.ts'].map(name => [name, hash(source(name))]));
  const origin = { cohort, manifestSha256, buildSha256: run.buildSha256, graphSha256: scores.graphSha256,
    scorecardSha256: hash(read(runDir, 'scorecard.json')), taggerPolicySha256: hash(policy),
    displayPolicy: SOUND_DISPLAY_POLICY, classifiers, sourceSha256 };
  return { manifest, origin, entries, local };
}

function encoded(setDir, entry) {
  const { code, clip, tags, prompt } = entry;
  const data = read(join(setDir, 'audio'), clip.file);
  assert.equal(hash(data), clip.sha256, 'Changed WAV');
  const { audio, ...excerpt } = playback(data, clip.seconds);
  const record = { code, tags, ...excerpt, originalSha256: clip.sha256, audioSha256: hash(audio), promptSha256: hash(prompt) };
  return { record, audio };
}

export function parseAnswer(raw, tags) {
  const answer = JSON.parse(raw);
  assert.ok(answer && Object.keys(answer).sort().join(',') === 'checked,extras'
    && answer.checked && typeof answer.checked === 'object' && !Array.isArray(answer.checked)
    && answer.extras && typeof answer.extras === 'object', 'Expected checked and extras in one JSON object');
  // A valid reply can omit a tag. The app keeps it. Use the production
  // parser for shown names, probability bounds and the limit on extra tags.
  return readAstraVerdict(parseAstraReply(raw, ...shown(tags)), tags, candidates(tags));
}

function checkDigest(bytes, expected, name) {
  assert.match(expected, /^[a-f0-9]{64}$/);
  assert.equal(hash(bytes), expected, 'Changed ' + name);
}

// Sealing checks the actual listening folders. The returned digest is
// supplied explicitly at scoring time so rewriting a nearby lock cannot
// silently change the inputs or the answers.
function collect(dir, taskSha256) {
  const bytes = read(dir, 'task-lock.json');
  checkDigest(bytes, taskSha256, 'listening task');
  const task = JSON.parse(bytes);
  assert.equal(task.version, 1);
  assert.deepEqual(task.instructions, instructions);
  const records = new Map(), responses = {};
  const folders = new Map();
  for (const item of task.items) {
    const { code, folder, tags } = item;
    assert.match(code, /^C[0-9a-f]{12}$/);
    assert.match(folder, /^(blind-\d{2}|reused)$/);
    assert.ok(!records.has(code), 'Duplicate listening code');
    if (!folders.has(folder)) folders.set(folder, []);
    folders.get(folder).push(code);
    const root = join(dir, folder);
    checkDigest(read(root, code + '.txt'), item.promptSha256, 'prompt');
    checkDigest(read(root, code + '.wav'), item.audioSha256, 'playback audio');
    const raw = read(root, code + '.json');
    if (folder === 'reused') checkDigest(raw, item.priorReplySha256, 'reused answer');
    const verdict = parseAnswer(raw.toString(), tags);
    responses[code] = { rawSha256: hash(raw), verdictSha256: sha(verdict) };
    records.set(code, { item, raw, verdict });
  }
  for (const [folder, codes] of folders) {
    const root = join(dir, folder);
    assert.deepEqual(json(root, 'codes.json'), codes);
    const files = ['codes.json', ...codes.flatMap(code => ['.txt', '.wav', '.json'].map(ext => code + ext))];
    assert.deepEqual(readdirSync(root).sort(), files.sort(), 'Unexpected files in listening folder');
  }
  return { task, records, proof: sealText({ taskSha256, responses }) };
}

export function seal(dir, taskSha256) {
  const { proof } = collect(dir, taskSha256);
  write(dir, 'answers-lock.json', proof);
  return hash(proof);
}

export function sealed(dir, taskSha256, answersSha256) {
  const result = collect(dir, taskSha256);
  checkDigest(read(dir, 'answers-lock.json'), answersSha256, 'answer lock');
  checkDigest(result.proof, answersSha256, 'sealed answers');
  return result;
}

export function prepare(setDir, runDir, dest, ...reuse) {
  const { entries, origin } = benchmark(setDir, runDir);
  assert.ok(reuse.length === 0 || reuse.length === 3, 'Reuse requires a prior job and both digests');
  const previous = reuse.length ? sealed(...reuse) : null;
  if (previous) assert.equal(previous.task.origin.manifestSha256, origin.manifestSha256, 'Different cohort');
  const tasks = entries.map(entry => ({ ...encoded(setDir, entry), prompt: entry.prompt }));
  tasks.sort((a, b) => a.record.code.localeCompare(b.record.code));
  mkdirSync(dest);
  const items = [], folders = new Map();
  let pending = 0;
  for (const { record, audio, prompt } of tasks) {
    const { code } = record;
    // Reuse a first judgment only if the same recording led to the exact
    // same question and excerpt. Keep it away from the new listeners.
    const old = previous?.records.get(code);
    const same = old && old.item.originalSha256 === record.originalSha256
      && old.item.audioSha256 === record.audioSha256 && old.item.promptSha256 === record.promptSha256;
    const folder = same ? 'reused' : 'blind-' + String(1 + Math.floor(pending++ / 9)).padStart(2, '0');
    const root = join(dest, folder);
    if (!folders.has(folder)) {
      mkdirSync(root);
      folders.set(folder, []);
    }
    folders.get(folder).push(code);
    write(root, code + '.txt', prompt);
    write(root, code + '.wav', audio);
    if (same) write(root, code + '.json', old.raw);
    items.push({ ...record, folder, ...(same ? { priorReplySha256: hash(old.raw) } : {}) });
  }
  for (const [folder, codes] of folders) write(join(dest, folder), 'codes.json', sealText(codes));
  const task = { version: 1, instructions, origin, items,
    ...(previous ? { priorTaskSha256: reuse[1], priorAnswersSha256: reuse[2] } : {}) };
  write(dest, 'task-lock.json', sealText(task));
  return { taskSha256: sha(task), pending, reused: items.length - pending, listeningFolders: Math.ceil(pending / 9),
    padded: items.filter(i => i.paddingFrames).length, truncated: items.filter(i => i.truncated).length };
}

function metrics(labels) {
  const rows = Object.values(labels);
  const sum = k => rows.reduce((s, r) => s + r[k], 0);
  assert.equal(sum('unscored'), 0);
  const tp = sum('tp'), fp = sum('fp'), fn = sum('fn'), tn = sum('tn');
  const ratio = (a, b) => b ? a / b : null;
  const measured = rows.filter(r => r.positiveSupport);
  return { tp, fp, fn, tn, unknown: sum('unknown'), precision: ratio(tp, tp + fp), recall: ratio(tp, tp + fn),
    f1: ratio(2 * tp, 2 * tp + fp + fn), macroF1: ratio(measured.reduce((s, r) => s + r.f1, 0), measured.length),
    measured: measured.length };
}

export function compareRows(manifest, local, entries, records) {
  const changes = { falsePositivesRemoved: 0, falsePositivesAdded: 0, truePositivesRemoved: 0, truePositivesAdded: 0 };
  const coverage = { asked: 0, answered: 0, extrasAccepted: 0, noLocalTags: 0 };
  const predictions = entries.map(({ clip, code, rows, audio, prediction, tags }) => {
    const { verdict } = records.get(code);
    // Each checkout uses its own inspector policy. Upstream's two-argument
    // implementation ignores the release's review and visibility options.
    const updated = applyAstraTags(rows, { ...verdict, model: ASTRA_MODEL, at: 1 }, { audio, showHidden: true });
    coverage.asked += asked(tags);
    coverage.answered += Object.keys(verdict.checked).length;
    coverage.extrasAccepted += updated.filter(row => !tags.includes(row.label)).length;
    if (!tags.length) coverage.noLocalTags++;
    const labels = displayKeys(updated, manifest.labels);
    for (const key of manifest.labels) {
      const before = prediction.labels.includes(key), after = labels.includes(key);
      if (clip.truth[key] === null || before === after) continue;
      changes[(clip.truth[key] ? 'true' : 'false') + 'Positives' + (after ? 'Added' : 'Removed')]++;
    }
    return { id: clip.id, status: 'complete', labels };
  });
  const assisted = scoreClips(manifest, predictions);
  assert.ok(assisted.complete && assisted.clips === local.clips);
  const parts = {};
  for (const key of ['all', 'oneShots', 'shortSamples', 'medium', 'longSamples', 'songs']) {
    const [before, after] = [local, assisted].map(s => key === 'all' ? s : s.slices[key]);
    if (before.clips) parts[key] = { clips: before.clips, local: metrics(before.labels), assisted: metrics(after.labels) };
  }
  const { local: a, assisted: b } = parts.all;
  assert.equal(b.tp - a.tp, changes.truePositivesAdded - changes.truePositivesRemoved);
  assert.equal(b.fp - a.fp, changes.falsePositivesAdded - changes.falsePositivesRemoved);
  return { parts, changes, coverage };
}

export function score(setDir, runDir, dir, taskSha256, answersSha256, report) {
  const { entries, local, manifest, origin } = benchmark(setDir, runDir);
  const { task, records } = sealed(dir, taskSha256, answersSha256);
  assert.deepEqual(task.origin, origin, 'Different browser analysis or scoring checkout');
  assert.equal(entries.length, records.size);
  for (const entry of entries) {
    const { folder, priorReplySha256, ...original } = records.get(entry.code).item;
    assert.equal(folder === 'reused', !!priorReplySha256, 'Unexpected prior answer');
    assert.equal(sha(original), sha(encoded(setDir, entry).record), 'Changed local question or audio');
  }
  const result = { diagnostic: 'Opt-in checker on local tags, separate from blind model selection',
    source: 'agents', ...origin, ...instructions, taskSha256, answersSha256,
    ...(task.priorAnswersSha256 ? { priorTaskSha256: task.priorTaskSha256, priorAnswersSha256: task.priorAnswersSha256 } : {}),
    reused: task.items.filter(item => item.folder === 'reused').length,
    padded: task.items.filter(item => item.paddingFrames).length,
    paddingSeconds: task.items.reduce((sum, item) => sum + item.paddingFrames, 0) / ASTRA_SAMPLE_RATE,
    truncated: task.items.filter(item => item.truncated).length,
    ...compareRows(manifest, local, entries, records) };
  writeFileSync(report, JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
  return result.parts.all;
}
