// vite-node scripts/upload-tags/browser-controls.mjs WORK NEW_OUTPUT_DIRECTORY
// Separate browser check of controlled uploads. No original filenames, titles,
// model outputs or predictions enter either selection or the browser file list.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DJ_CATALOG, mergedDjLabel } from '../../src/audio/djTags';
import { hash } from '../benchmarks/core.mjs';
import { prepare } from '../benchmarks/prepare.mjs';

const [work, output] = process.argv.slice(2);
assert.ok(work && output, 'Expected a work directory and a new output directory');
const instruments = ['synthesizer', 'synth bass', 'bass guitar', 'guitar', 'flute', 'strings',
  'voice', 'mallet instrument', 'piano', 'organ'];
const strata = [
  ['test-hit', 'one-shot', instruments, 2],
  ['drum-hit', 'one-shot', ['clap', 'hi-hat', 'kick', 'snare'], 4],
  ['test-tail', 'sample', ['piano', 'bass guitar', 'organ', 'mallet instrument'], 1],
  ['test-end', 'sample', ['crowd ambience', 'gong', 'rain ambience', 'tambourine'], 1],
  ['test-loop', 'loop', ['bass guitar', 'synth bass', 'organ', 'voice'], 1],
  ['test-repeat', 'loop', ['machine ambience', 'wind ambience', 'foley', 'environmental sound'], 1],
  // One vocal-only target and one drum-only target in separate mixes.
  ['songs-minus', 'mix', ['voice', 'drums'], 1],
];

function display(tag) {
  const entry = DJ_CATALOG.find(c => c.label === tag);
  assert.ok(entry, 'Unknown label ' + tag);
  const { group, label } = mergedDjLabel(entry.group, entry.label);
  return (group === 'production' ? 'effect' : group) + ':' + label;
}
function value(v) {
  if (v === 'present' || v === 1) return 1;
  if (v === 'absent' || v === 0) return 0;
  assert.ok(v == null || v === 'unknown', 'Invalid annotation');
  return null;
}

const vocabulary = new Set(), selected = [], sources = new Set();
for (const [name, kind, targets, count] of strata) {
  const { items, tags } = JSON.parse(readFileSync(join(work, name, name + '.json'), 'utf8'));
  const aliases = new Map();
  for (const t of tags) {
    const key = display(t);
    vocabulary.add(key);
    if (!aliases.has(key)) aliases.set(key, []);
    aliases.get(key).push('cat:' + t);
  }
  const rows = items.map(item => {
    assert.match(item.id, /^(?:nsynth:test-(?:hit|tail|loop)-|drums:drum-hit-|control:field-(?:end|repeat)-|musdb:musdb-)[\w-]+$/);
    assert.ok(item.artist);
    // Avoid reusing the same event as both an ending and a loop.
    const source = item.id.replace(/^(nsynth:test|control:field)-\w+?-/, '$1-').replace(/-no-(drums|voice)$/, '');
    return { item, source, order: hash('uploads-control-v1:' + item.id) };
  }).sort((a, b) => a.order.localeCompare(b.order));
  const artists = new Set();
  for (const target of targets) for (let i = 0; i < count; i++) {
    const eligible = rows.filter(r => !sources.has(r.source) && value(r.item.labels['cat:' + target]) === 1);
    assert.ok(eligible.length, 'Insufficient examples for ' + name + ' / ' + target);
    const { item, source } = eligible.find(r => !artists.has(r.item.artist)) ?? eligible[0];
    sources.add(source);
    artists.add(item.artist);
    const truth = Object.fromEntries([...aliases].map(([key, keys]) => {
      const values = keys.map(k => value(item.labels[k]));
      return [key, values.includes(1) ? 1 : values.every(v => v === 0) ? 0 : null];
    }));
    selected.push({ id: 'ct-' + hash(item.id).slice(0, 16), group: hash(item.artist), kind, split: 'test', truth,
      path: resolve(work, 'audio', item.id.split(':')[1] + '.wav'),
      provenance: { type: 'published-annotation', reference: name + '/' + hash(item.id) } });
  }
}
// Unmeasured tags stay unknown, including omitted backing instruments,
// percussion on mallets and the other member of the clap/snare pair.
const labels = [...vocabulary].sort();
const clips = selected.sort((a, b) => a.id.localeCompare(b.id)).map(c => ({
  ...c, truth: Object.fromEntries(labels.map(k => [k, c.truth[k] ?? null])),
}));
const dir = mkdtempSync(join(tmpdir(), 'upload-controls-'));
try {
  const inventory = join(dir, 'inventory.json');
  writeFileSync(inventory, JSON.stringify({ labels, clips }));
  const frozen = prepare(inventory, output);
  const seconds = frozen.clips.reduce((sum, clip) => sum + clip.seconds, 0);
  assert.ok(clips.length === 54 && seconds <= 750, 'Unexpected control size');
  console.log(labels.length, 'labels,', seconds.toFixed(3), 'seconds');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
