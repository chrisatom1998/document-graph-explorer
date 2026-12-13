/* Writes docs/tag-decision-map.md: for every pickable sound tag, the detector whose score the app shows today.
 * Everything in the table is read from the app's own files, so rerun this after changing any of them:
 *   npx vite-node scripts/tag-decision-map.ts            (rewrites the doc)
 *   npx vite-node scripts/tag-decision-map.ts --check    (fails when the doc is out of date; for CI or a pre-commit hook)
 * Inputs: src/audio/djTags.ts (catalog, merged and hidden names), src/audio/taggerPolicy.json, public/sound-model/learned.json,
 * public/sound-model/short-clip.json, public/sound-model/prompts.json, public/tagger-model/model.json and the display lists in
 * src/audio/confidentSoundSummary.ts (calibrated, blocked and hidden-until-tested labels) and src/audio/timbreDescriptions.ts.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AMBIENCE_KIDS, AMBIENCE_UMBRELLA, DJ_CATALOG, DJ_HIDDEN_LABELS, DJ_PICKER_LABELS, MERGED_DJ_LABELS,
  soundLabelText, type DjGroup } from '../src/audio/djTags';
import { TAGGER_POLICY } from '../src/audio/tagger';
import { CALIBRATED_LABELS, HIDDEN_UNTIL_TESTED, SAMPLE_ONLY_CALIBRATION, UNVERIFIED_BLOCKED } from '../src/audio/confidentSoundSummary';
import { SHORT_RECORDING_HEAD_GATES, type LearnedDjNeighbours } from '../src/audio/learnedDjModel';
import { SHORT_CLIP_MAX_SECONDS } from '../src/audio/shortClipModel';
import { isRuleDescribedLabel } from '../src/audio/timbreDescriptions';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'docs/tag-decision-map.md');
interface Head { group: DjGroup; label: string; threshold: number; maybe?: boolean; oneShot?: boolean; minWindows?: number; longTrack?: Head | null }
const learned = JSON.parse(readFileSync(join(ROOT, 'public/sound-model/learned.json'), 'utf8')) as { heads: Head[]; examples: unknown[]; neighbours?: LearnedDjNeighbours };
const shortClip = JSON.parse(readFileSync(join(ROOT, 'public/sound-model/short-clip.json'), 'utf8')) as { heads: Head[] };
const prompts = JSON.parse(readFileSync(join(ROOT, 'public/sound-model/prompts.json'), 'utf8')) as { group: string; label: string | null }[];
const taggerClasses = JSON.parse(readFileSync(join(ROOT, 'public/tagger-model/model.json'), 'utf8')).classes as string[];

const GROUP_OF_DIMENSION: Record<string, DjGroup> = { source: 'source', effect: 'production', character: 'character' };
const key = (group: string, label: string) => `${group}:${label}`;
const catalog = new Map(DJ_CATALOG.map(c => [key(c.group, c.label), c]));
/** Surviving name -> the stored names that fold into it. */
const mergedInto = new Map<string, string[]>();
for (const [from, to] of Object.entries(MERGED_DJ_LABELS)) mergedInto.set(key(to.group, to.label), [...(mergedInto.get(key(to.group, to.label)) ?? []), from]);
const heads = new Map(learned.heads.map(h => [key(h.group, h.label), h]));
const shortHeads = new Map(shortClip.heads.map(h => [key(h.group, h.label), h]));
const promptCount = new Map<string, number>();
for (const p of prompts) promptCount.set(key(p.group, p.label ?? ''), (promptCount.get(key(p.group, p.label ?? '')) ?? 0) + 1);
const taggerFor = new Map<string, typeof TAGGER_POLICY.tags>();
for (const t of TAGGER_POLICY.tags) {
  const targets = [...t.decides.map(label => ({ dimension: t.dimension, label })), ...(t.alsoDecides ?? [])];
  for (const { dimension, label } of targets) { const k = key(GROUP_OF_DIMENSION[dimension], label); if (catalog.has(k)) taggerFor.set(k, [...(taggerFor.get(k) ?? []), t]); }
}
const via = (k: string, own: string) => k === own ? '' : ` (via merged ${k.slice(k.indexOf(':') + 1)})`;
const longRule = (t: typeof TAGGER_POLICY.tags[number]) => !t.long ? '' : `, long rule ${t.long.rule}${t.long.afterSeconds ? ` >${t.long.afterSeconds}s` : ''}${t.long.throughSeconds ? ` through ${t.long.throughSeconds}s` : ''}${t.long.threshold ? ` @${t.long.threshold}` : ''}`;

interface Row { group: DjGroup; label: string; display: string; brain: string; tagger: string; head: string; short: string; prompt: string; notes: string }
const rows: Row[] = [];
const counts = new Map<string, number>();
const vectorCount = (bank: string) => Buffer.from(bank, 'base64').length / 512;
const examples = learned.neighbours?.heads.reduce((n, h) => n + vectorCount(h.examples), 0) ?? 0;
const background = learned.neighbours ? vectorCount(learned.neighbours.background) : 0;
for (const group of ['source', 'production', 'character'] as const) for (const label of DJ_PICKER_LABELS[group]) {
  const own = key(group, label), names = [own, ...(mergedInto.get(own) ?? [])];
  const tg = names.flatMap(k => (taggerFor.get(k) ?? []).map(t => ({ k, t })));
  const hd = names.flatMap(k => heads.has(k) ? [{ k, h: heads.get(k)! }] : []);
  const neighbours = (learned.neighbours?.heads ?? []).filter(h => names.includes(key(h.group, h.label)));
  const sh = names.flatMap(k => shortHeads.has(k) ? [{ k, h: shortHeads.get(k)! }] : []);
  const pc = names.reduce((n, k) => { const cat = catalog.get(k); return n + (cat ? promptCount.get(key(cat.axis, cat.label)) ?? 0 : 0); }, 0);
  const tagger = tg.length ? tg.map(({ k, t }) => {
    const details = [
      t.oneShotOnly && 'one-shots only',
      t.oneShotThreshold && 'one-shot ' + t.oneShotThreshold,
      t.minSeconds && 'min ' + t.minSeconds + 's',
      t.tail && 'tail',
      t.risingTailThreshold && 'new ending ≥ ' + t.risingTailThreshold,
      t.trust && 'trust ' + t.trust,
      t.agreementThroughSeconds && 'require both through ' + t.agreementThroughSeconds + 's',
      t.tentativeSoloOnOneShots && 'except on one-shots (tagger alone, maybe)',
      t.corroboration && 'or ' + t.corroboration.minScore + ' with ' + t.corroboration.by.join(' / ')
        + (t.corroboration.oneShotOnly ? ' on one-shots only' : ''),
    ].filter(Boolean);
    const score = '`' + t.output + '` cutoff ' + t.threshold + (t.tested ? '' : ' (maybe)');
    return [score, ...details].join(', ') + longRule(t) + via(k, own);
  }).join('<br>') : '—';
  const head = hd.length ? hd.map(({ k, h }) => {
    const summary = (c: Head) => c.threshold.toFixed(3) + (c.maybe ? ' maybe' : '') + (c.minWindows ? ' (votes ' + c.minWindows + ')' : '');
    const song = h.longTrack === null ? ' through 60s' : h.longTrack ? ', above 60s ' + summary(h.longTrack) : '';
    const hit = h.oneShot ? ' one-shot too' : h.longTrack?.oneShot ? ', one-shot ' + summary(h.longTrack) : '';
    return summary(h) + hit + song + via(k, own);
  }).join('<br>') : '—';
  const short = sh.length ? sh.map(({ k, h }) => `${h.threshold.toFixed(3)}${h.maybe ? ' maybe' : ''}${via(k, own)}`).join('<br>') : '—';
  const rule = group === 'character' && isRuleDescribedLabel(label);
  const until = SAMPLE_ONLY_CALIBRATION.get(label);
  const prompt = pc === 0 ? 'no prompt' : rule ? `${pc} prompts, never shown (DSP rule word)`
    : CALIBRATED_LABELS.has(label) && until === undefined ? `${pc} prompts, never shown (tested detector exists)`
    : UNVERIFIED_BLOCKED.has(label) ? `${pc} prompts, blocked (measured almost always wrong)`
    : `${pc} prompts, shown as faded "possible" at similarity ≥ 0.5 on clips > ${until ?? SHORT_CLIP_MAX_SECONDS} s`;
  let brain: string;
  if (HIDDEN_UNTIL_TESTED.has(label)) brain = 'hidden until tested (never shown)';
  else if (rule) brain = 'DSP rule (timbreDescriptions), no model';
  else {
    const b: string[] = [];
    if (tg.length) b.push('tagger');
    if (hd.length) b.push('CLAP head' + (hd.every(({ h }) => h.maybe) ? ' (maybe)' : ''));
    if (neighbours.length) b.push('CLAP neighbours');
    if (own === key(AMBIENCE_UMBRELLA.group, AMBIENCE_UMBRELLA.label)) b.push('derived from ambience tags');
    if (sh.length) b.push(`one-shot head (clips ≤ ${SHORT_CLIP_MAX_SECONDS} s)`);
    if (!b.length) b.push(pc && !UNVERIFIED_BLOCKED.has(label) ? 'raw CLAP prompt only' : pc ? 'nothing (blocked prompt)' : 'nothing');
    brain = b.join(' + ');
  }
  counts.set(brain, (counts.get(brain) ?? 0) + 1);
  const notes: string[] = [];
  if (own === key(AMBIENCE_UMBRELLA.group, AMBIENCE_UMBRELLA.label)) {
    notes.push('inherits estimates from ' + [...AMBIENCE_KIDS].map(k => k.slice(k.indexOf(':') + 1)).join(', '));
  }
  for (const h of neighbours) {
    const how = h.centroidK ? `top ${h.centroidK} centers by cosine` : `top ${learned.neighbours!.k} vs background`;
    const when = h.oneShot ? 'includes one-shots' : 'excludes one-shots';
    notes.push(`${how} ≥ ${h.cutoff}, ${when}${h.throughSeconds ? ', through ' + h.throughSeconds + 's' : ''}`);
  }
  if (DJ_HIDDEN_LABELS.has(own)) notes.push('hidden from picker list (searchable)');
  if (HIDDEN_UNTIL_TESTED.has(label)) notes.push('HIDDEN_UNTIL_TESTED');
  if (mergedInto.get(own)?.length) notes.push('also shows ' + mergedInto.get(own)!.map(k => k.slice(k.indexOf(':') + 1)).join(', '));
  const display = soundLabelText(label);
  rows.push({ group, label, display: display !== label ? display : '', brain, tagger, head, short, prompt, notes: notes.join(', ') });
}
const pickable = Object.values(DJ_PICKER_LABELS).flat().length, merged = Object.keys(MERGED_DJ_LABELS).length, hidden = DJ_HIDDEN_LABELS.size;
const unlistedExamples = ['kick', 'clap', 'snare', 'rimshot', 'ride cymbal'].filter(l => taggerClasses.includes(`cat:${l}`) && !TAGGER_POLICY.tags.some(t => t.output === `cat:${l}`));
const taggerOutputsOutsidePolicy = DJ_CATALOG.filter(c => taggerClasses.includes(`cat:${c.label}`) && !TAGGER_POLICY.tags.some(t => t.output === `cat:${c.label}`)).length;
const GROUPNAME: Record<DjGroup, string> = { source: 'Source', production: 'Production', character: 'Character' };
const out: string[] = [];
out.push('# How uploaded sounds get their tags\n');
out.push(`Run \`npx vite-node scripts/tag-decision-map.ts\` after changing the model files or tag policy. Use \`--check\` to verify the generated table.

## Reading the table

- **Tagger** examines up to three whole 10-second windows at 32 kHz. The policy flags certain outputs with **tail** to include an overlapping window ending at the last sample of a 10–30 second clip. Most long recordings use the middle 30 seconds. A tagger cutoff maps to 0.5 for display.
- **CLAP** creates a fingerprint for each 10-second window. Full scans advance by five seconds and include the end. Quick scans use a representative section. A trained classifier (head) tests each fingerprint. A vote count requires repeated evidence when enough windows are available. The nearest-neighbor classifier stores ${examples} example vectors and ${background} background vectors. The older examples list has ${learned.examples.length} entries.
- **One-shots** last up to ${SHORT_CLIP_MAX_SECONDS} seconds. The ${shortClip.heads.length} specialist heads and the regular heads marked “one-shot too” can contribute estimates. Tagger policy still applies.
- **Raw prompts** can add an unverified suggestion only for longer clips without a calibrated detector or block. Fixed signal-processing rules describe timbre separately.
- **Display** keeps listener confirmations and merges equivalent names. A tested estimate needs at least 0.5 on a one-shot and 0.4 on a longer clip. “Reliable sounds only” keeps confirmations and likely estimates backed by tested detectors with known coverage. It excludes filename and folder hints, maybe, possible and unverified estimates.

This table lists the catalog detectors and policy inputs. The display also uses full-mix evidence, including Jamendo and fusion, and separate event windows for vinyl scratch. The tagger has ${taggerOutputsOutsidePolicy} additional catalog outputs outside its policy, including ${unlistedExamples.join(', ')}. Those outputs do not add tags.\n`);
out.push(`## Counts (${pickable} pickable tags = ${DJ_CATALOG.length} catalog labels minus ${merged} merged names, ${hidden} of the ${pickable} are picker-hidden)\n`);
out.push('| Detector combination | Tags |\n|---|---|');
for (const [k, v] of [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) out.push(`| ${k} | ${v} |`);
out.push(`
## Which detector decides

By default a tagger decision replaces other evidence only within its windows. A positive in another part of the recording can still count. The **sole** policy covers the whole clip up to 30 seconds, **both** requires agreement, and **either** accepts positives from either detector. **Detectors** hands the decision back to the other models at the indicated duration. **Repeat** adds a positive only if two separate, complete windows pass the cutoff inside the listed duration range. A **new ending** can add a tag when the score in the final overlap clears its cutoff and reaches ten times the previous peak, with at least 0.6 seconds of new audio. A weak score with a corroboration rule needs a likely, tested estimate from a named detector. Listener confirmations and file names never vote for another sound. “Maybe” marks uncertain detectors.

For short clips, the CLAP head for ${SHORT_RECORDING_HEAD_GATES.map(g => g.label + ' must outscore ' + g.sibling).join(', ')}. Piano and synthesizer estimates have additional agreement checks in \`shortHeadVetoes\`. See \`src/audio/tagRouting.expected.json\` for simulated start, end and duration cases. Those tests check whether a tag can appear. They do not measure accuracy.

## Catalog

The table shows detector eligibility and cutoffs before listener corrections. “Via merged” identifies an older label that displays under the current name.\n`);
for (const group of ['source', 'production', 'character'] as const) {
  out.push(`\n### ${GROUPNAME[group]} tags\n`);
  out.push('| Tag | Detectors | Tagger | CLAP head | One-shot head | Raw prompt | Notes |\n|---|---|---|---|---|---|---|');
  for (const r of rows.filter(r => r.group === group)) out.push(`| ${r.display ? `**${r.display}** (stored as \`${r.label}\`)` : `**${r.label}**`} | ${r.brain} | ${r.tagger} | ${r.head} | ${r.short} | ${r.prompt} | ${r.notes} |`);
}
out.push('\n## Merged names (shown and confirmed under another name)\n\n| Stored label | Shown as |\n|---|---|');
for (const [from, to] of Object.entries(MERGED_DJ_LABELS)) out.push(`| \`${from}\` | \`${to.group}:${to.label}\` |`);
out.push(`
## How to measure a tag the way the app decides it

\`scripts/eval-tag.ts\` runs this chain (CLAP windows, heads, one-shot heads, prompt selection, tagger windows, then \`confidentSoundSummary\`) on labelled clips and reports precision, recall, F1 and false-alarm rate at the current cutoffs plus a cutoff sweep for each candidate detector. It does not run AST, Jamendo or the long-recording event windows, so the full-mix Jamendo path for piano, synthesizer and drums is not measured (the report flags those tags). Use \`--no-sweep\` for a fixed benchmark, \`--with-fast\` to cache the central quick-scan window, \`--fast\` to score that window, and \`--reliable-only\` to measure the stricter filter. Audio-only results exclude name hints by default.
`);
const text = out.join('\n') + '\n';
if (process.argv.includes('--check')) {
  const normalize = (s: string) => s.replace(/\r\n/g, '\n');
  if (normalize(readFileSync(OUT, 'utf8')) !== normalize(text)) { console.error(`${OUT} is out of date; run npx vite-node scripts/tag-decision-map.ts`); process.exit(1); }
  console.log('docs/tag-decision-map.md is up to date');
} else { writeFileSync(OUT, text); console.log(`wrote ${OUT}: ${rows.length} pickable tags`); }
