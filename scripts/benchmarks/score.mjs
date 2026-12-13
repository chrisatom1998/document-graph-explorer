// CLI entry point: run with vite-node so the shipped TypeScript policy is used.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { displayedPredictions, SOUND_DISPLAY_POLICY } from './displayed-predictions.mjs';
import { hash, scoreClips, soundClassifierHashes, stableJSON, validateManifest } from './core.mjs';
import { TAGGER_POLICY } from '../../src/audio/tagger';

const [manifestPath, graphPath, output, split = 'test'] = process.argv.slice(2);
if (!output) throw new Error('Usage: npx vite-node scripts/benchmarks/score.mjs <manifest.json> <graph.json> <report.json> [test|development]');
const manifest = validateManifest(JSON.parse(readFileSync(manifestPath, 'utf8')));
// The two runs have the same manifest. Bind each scorecard to its own
// exported evidence and to the policy actually used by the scorer.
const graphBytes = readFileSync(graphPath);
const graph = JSON.parse(graphBytes.toString('utf8'));
const policyBytes = readFileSync(new URL('../../src/audio/taggerPolicy.json', import.meta.url));
if (stableJSON(JSON.parse(policyBytes.toString('utf8'))) !== stableJSON(TAGGER_POLICY)) {
  throw new Error('The loaded tagger policy differs from the scoring checkout');
}
const reports = Object.fromEntries(['all', 'likely'].map(tier => [tier, scoreClips(manifest, displayedPredictions(manifest, graph, tier), { split })]));
writeFileSync(output, JSON.stringify({ displayPolicy: SOUND_DISPLAY_POLICY, graphSha256: hash(graphBytes),
  classifiers: soundClassifierHashes(fileURLToPath(new URL('../../public/', import.meta.url))),
  taggerPolicySha256: hash(policyBytes), ...reports }, null, 2) + '\n');
console.log(JSON.stringify({ report: output, clips: reports.all.clips, status: reports.all.status }));
if (!reports.all.complete) process.exitCode = 1;
