// Reopen a frozen, fully scored production import in its own checkout.
// The output contains individual decisions and stays outside Git.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hash } from '../benchmarks/core.mjs';
import { benchmark } from './assisted-astra.lib.mjs';

const [setDir, runDir] = process.argv.slice(2);
assert.ok(setDir && runDir, 'Expected SET RUN');
const { origin, entries } = benchmark(setDir, runDir);
assert.ok(['mixed', 'focused'].includes(origin.cohort));
const labels = {};
for (const { clip, rows } of entries) {
  const id = clip.provenance.reference.split(' ').at(-1);
  assert.ok(/^fsd50k-eval:\d+$/.test(id) && !Object.hasOwn(labels, id), 'Invalid or repeated audio ID');
  assert.equal(hash(readFileSync(join(setDir, 'audio', clip.file))), clip.sha256);
  labels[id] = { sha256: clip.sha256, tags: rows.map(r => r.dimension + ':' + r.label) };
}
writeFileSync(join(runDir, 'catalog-native.json'), JSON.stringify({ origin, labels }) + '\n', { flag: 'wx' });
