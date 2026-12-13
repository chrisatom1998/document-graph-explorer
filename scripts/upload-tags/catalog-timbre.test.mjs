// Run with vite-node. All inputs are generated locally. No model weights needed.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hash } from '../benchmarks/core.mjs';
import { replayTimbre } from './catalog-timbre.mjs';

const root = mkdtempSync(join(tmpdir(), 'catalog-timbre-'));
function tone(stem, extension, seconds, play) {
  const rate = 44100;
  const pcm = Buffer.alloc(2 * rate * seconds);
  for (let i = 0; i < pcm.length / 2; i++) {
    if (play(i / rate)) pcm.writeInt16LE(Math.round(16000 * Math.sin(2 * Math.PI * 220 * i / rate)), i * 2);
  }
  const path = join(root, stem + extension);
  execFileSync('ffmpeg', ['-v', 'error', '-f', 's16le', '-ar', String(rate), '-ac', '1', '-i', 'pipe:0', path], { input: pcm });
  return { id: 'probe:' + stem, seconds, sha256: hash(readFileSync(path)), pcmSha256: hash(pcm) };
}

try {
  const a = tone('short', '.wav', .5, () => true);
  const b = tone('silent', '.wav', .5, () => false);
  // The first second of a 20 s recording lies outside all three DSP excerpts.
  const c = tone('long', '.flac', 20, time => time < 1);
  const d = tone('inside', '.flac', 20, time => time >= 2 && time < 18);
  const test = (items, ext = '.wav') => replayTimbre({ items }, root, ext);
  const words = ['character:warm', 'character:smooth'];
  const short = await test([a, b]);
  assert.deepEqual(short.answers, { [a.id]: words, [b.id]: [] });
  assert.equal(short.provenance.sampleRate, 32000);
  assert.equal(short.provenance.clips, 2);
  assert.match(short.provenance.inputSha256, /^[a-f\d]{64}$/);
  assert.deepEqual((await test([c, d], '.flac')).answers, { [c.id]: [], [d.id]: words });
  // A single FLAC frame can decode to zero samples under input-side -ss 0.
  const hit = tone('singleframe', '.flac', 873 / 44100, () => true);
  const sameHit = tone('singleframe', '.wav', 873 / 44100, () => true);
  assert.deepEqual((await test([hit], '.flac')).answers, (await test([sameHit])).answers);
  await assert.rejects(test([a, a]), /Repeated recording/);
  await assert.rejects(test([a, { id: 'another:short' }]), /Repeated recording/);
  await assert.rejects(test([{ id: 'escape:../short' }]), /Invalid recording/);
  await assert.rejects(test([{ ...a, seconds: .75 }]), /Mismatched duration/);
  await assert.rejects(test([{ ...a, sha256: b.sha256 }]), /Audio hash mismatch/);
  await assert.rejects(test([{ ...a, pcmSha256: b.pcmSha256 }]), /PCM hash mismatch/);
  writeFileSync(join(root, 'copy.wav'), readFileSync(join(root, 'short.wav')));
  await assert.rejects(test([a, { id: 'probe:copy' }]), /Repeated recording bytes/);
  console.log('Timbre replay checks passed.');
} finally {
  rmSync(root, { force: true, recursive: true });
}
