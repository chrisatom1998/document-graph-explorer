// Freeze a duration-stratified browser spot check of the FSD50K evaluation set.
// npx vite-node scripts/upload-tags/browser-set.mjs <eval.json> <wav-directory> <out> [per-bucket=12]
// Then use npm run bench:dj:run and npm run bench:dj:score with <out>/manifest.json.
import { closeSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { hash } from '../benchmarks/core.mjs';
import { prepare } from '../benchmarks/prepare.mjs';
import { DJ_CATALOG, mergedDjLabel } from '../../src/audio/djTags';

const [setPath, audio, output, perBucket = '12'] = process.argv.slice(2);
const count = Number(perBucket);
if (!output || !Number.isSafeInteger(count) || count < 1) throw new Error('Expected <eval.json> <wav-directory> <out> [per-bucket=12]');
const set = JSON.parse(readFileSync(setPath, 'utf8'));
if (!set.source || !set.revision || !set.items.every(c => /^fsd50k-eval:\d+$/.test(c.id) && c.artist)) {
  throw new Error('Expected an FSD50K evaluation manifest from scripts/tag-baseline/build_set.py');
}

// Count each visible label once, including guitar, breath and vinyl scratch.
const aliases = new Map();
for (const tag of set.tags) {
  const entry = DJ_CATALOG.find(c => c.label === tag);
  if (!entry) throw new Error(`Unknown label ${tag}`);
  const { group, label } = mergedDjLabel(entry.group, entry.label);
  const key = `${group === 'production' ? 'effect' : group}:${label}`;
  if (!aliases.has(key)) aliases.set(key, []);
  aliases.get(key).push(`cat:${tag}`);
}
const labels = [...aliases.keys()];
// Look only at the FSD50K PCM header while sampling. prepare() independently
// checks the selected files with ffprobe before sealing their durations.
function durationOf(path) {
  const header = Buffer.alloc(65536), fd = openSync(path, 'r');
  let bytes;
  try { bytes = readSync(fd, header); } finally { closeSync(fd); }
  const field = i => header.toString('ascii', i, i + 4);
  if (field(0) === 'RIFF' && field(8) === 'WAVE' && field(12) === 'fmt ' && header.readUInt16LE(20) === 1) {
    for (let i = 12; i + 8 <= bytes;) {
      const size = header.readUInt32LE(i + 4);
      if (field(i) === 'data') return size / header.readUInt32LE(28);
      i += 8 + size + (size % 2);
    }
  }
  throw new Error(`Expected FSD50K PCM WAV: ${path}`);
}

const groups = [[], [], []];
const order = set.items.map(item => ({ item, rank: hash('browser-20261213' + item.id) }));
for (const { item } of order.sort((a, b) => a.rank.localeCompare(b.rank))) {
  const id = item.id.split(':')[1], path = resolve(audio, id + '.wav');
  const duration = durationOf(path);
  if (!Number.isFinite(duration) || duration <= 0) throw new Error(`Missing duration for ${item.id}`);
  const bucket = groups[duration <= 2.25 ? 2 : duration < 10 ? 1 : 0];
  if (bucket.length === count) continue;
  const truth = Object.fromEntries(labels.map(key => {
    const values = aliases.get(key).map(alias => item.labels[alias]);
    return [key, values.includes('present') ? 1 : values.every(v => v === 'absent') ? 0 : null];
  }));
  bucket.push({ id: 'tg-' + hash(id).slice(0, 10), group: hash(item.artist), split: 'test', kind: 'sample',
    path, truth, provenance: { type: 'published-annotation', reference: `${set.source}@${set.revision} ${item.id}` } });
  if (groups.every(g => g.length === count)) break;
}
if (groups.some(g => g.length !== count)) throw new Error('Too few clips to fill every duration bucket');
const clips = groups[0].flatMap((_, i) => groups.map(g => g[i]));
const dir = mkdtempSync(join(tmpdir(), 'sound-sample-'));
try {
  const inventory = join(dir, 'inventory.json');
  writeFileSync(inventory, JSON.stringify({ labels, clips }));
  prepare(inventory, output);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
