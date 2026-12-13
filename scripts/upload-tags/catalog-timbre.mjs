// Local replay of the nine descriptive words. These are fixed DSP rules
// shown separately from the scored model tags. Requires FFmpeg and ffprobe.
// vite-node --script scripts/upload-tags/catalog-timbre.mjs ITEMS_JSON AUDIO_DIR .flac OUT_JSON
// Keep OUT_JSON beside the inputs outside the repository. The report on stdout
// pins the file bytes, duration and order even for manifests containing IDs only.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { computeTimbre, TIMBRE_SAMPLE_RATE, TIMBRE_VERSION } from '../../src/audio/timbre';
import { timbreDescriptions } from '../../src/audio/timbreDescriptions';
import { hash, stableJSON } from '../benchmarks/core.mjs';

const opts = { timeout: 90_000, maxBuffer: 4 << 20 };
const ffmpeg = (...args) => execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-xerror', '-threads', '1', ...args], opts);

function duration(path, item, extension) {
  const info = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'a:0',
    '-show_entries', 'format=duration,format_name:stream=sample_rate', '-of', 'json', path], opts));
  const seconds = Number(info.format?.duration);
  const rate = Number(info.streams?.[0]?.sample_rate);
  assert.equal(info.format?.format_name, extension.slice(1), 'Unexpected audio container for ' + item.id);
  assert.ok(Number.isFinite(seconds) && seconds > 0 && seconds <= 86400 &&
    Number.isInteger(rate) && rate > 0, 'Invalid audio duration or rate for ' + item.id);
  for (const key of ['seconds', 'durationSeconds', 'duration']) {
    if (Object.hasOwn(item, key)) {
      assert.ok(Number.isFinite(item[key]) && item[key] > 0 && Math.abs(item[key] - seconds) <= 1 / rate + 1e-6,
        'Mismatched duration for ' + item.id);
    }
  }
  return seconds;
}

// decodeMusic.ts decodes 32 kHz audio by section, including short clips.
// Match its input-side seek, one second of codec flush and sample-count crop.
// Decoding a whole file and slicing the PCM would move the resampling grid.
function excerpt(path, start, seconds) {
  const seek = start === 0 ? [] : ['-ss', String(start)];
  const pcm = ffmpeg(...seek, '-i', path, '-t', String(seconds + 1),
    '-map', '0:a:0', '-vn', '-ac', '1', '-ar', String(TIMBRE_SAMPLE_RATE), '-f', 'f32le', 'pipe:1');
  const target = Math.round(seconds * TIMBRE_SAMPLE_RATE);
  const frames = Math.min(target, pcm.length / 4);
  assert.ok(pcm.length % 4 === 0 && frames > 0 && frames >= target - 1, 'Truncated timbre window');
  const samples = new Float32Array(frames);
  for (let i = 0; i < frames; i++) samples[i] = pcm.readFloatLE(i * 4);
  assert.ok(samples.every(Number.isFinite), 'Non-finite sample');
  return samples;
}

export async function replayTimbre({ items }, audioDir, extension) {
  assert.ok(extension === '.wav' || extension === '.flac', 'Expected .wav or .flac');
  assert.ok(Array.isArray(items) && items.length > 0, 'Empty input manifest');
  const root = realpathSync(audioDir);
  const paths = new Map();
  const stems = new Set();
  for (const { id } of items) {
    assert.ok(typeof id === 'string' && /^[a-zA-Z0-9_-]+:[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(id), 'Invalid recording ID');
    const stem = id.split(':')[1];
    assert.ok(!paths.has(id) && !stems.has(stem), 'Repeated recording ID or filename');
    const path = realpathSync(join(root, stem + extension));
    assert.equal(dirname(path), root, 'Audio outside the supplied directory');
    paths.set(id, path);
    stems.add(stem);
  }

  const identities = [], answers = {};
  const seen = new Set();
  for (const item of items) {
    const { id } = item;
    const path = paths.get(id);
    const initial = statSync(path);
    assert.ok(initial.isFile() && initial.size > 0, 'Missing recording for ' + id);
    const sha256 = hash(readFileSync(path));
    for (const name of ['sha256', 'audioSha256']) {
      if (Object.hasOwn(item, name)) assert.equal(sha256, item[name], 'Audio hash mismatch for ' + id);
    }
    assert.ok(!seen.has(sha256), 'Repeated recording bytes for ' + id);
    seen.add(sha256);
    const seconds = duration(path, item, extension);
    if (Object.hasOwn(item, 'pcmSha256')) {
      // Normalized controls are mono signed 16-bit PCM at their native rate.
      const pcm = ffmpeg('-i', path, '-map', '0:a:0', '-c:a', 'pcm_s16le',
        '-f', 'hash', '-hash', 'sha256', 'pipe:1').toString().trim();
      assert.equal(pcm, 'SHA256=' + item.pcmSha256, 'PCM hash mismatch for ' + id);
    }
    const summary = await computeTimbre(async (start, count) => excerpt(path, start, count), seconds);
    const current = statSync(path);
    assert.ok(current.ino === initial.ino && current.size === initial.size && current.mtimeMs === initial.mtimeMs,
      'Audio changed during replay for ' + id);
    answers[id] = timbreDescriptions(summary).map(word => 'character:' + word);
    identities.push({ id, seconds, sha256 });
  }
  return { answers, provenance: { clips: items.length, inputSha256: hash(stableJSON(identities)),
    sampleRate: TIMBRE_SAMPLE_RATE, timbreVersion: TIMBRE_VERSION } };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [manifest, dir, extension, out] = process.argv.slice(2);
  assert.ok(out && process.argv.length === 6, 'Expected ITEMS_JSON AUDIO_DIR EXT_WITH_DOT OUT_JSON');
  const { answers, provenance } = await replayTimbre(JSON.parse(readFileSync(manifest)), dir, extension);
  const bytes = JSON.stringify(answers) + '\n';
  writeFileSync(out, bytes, { flag: 'wx' });
  console.log(JSON.stringify({ ...provenance, outputSha256: hash(bytes) }));
}
