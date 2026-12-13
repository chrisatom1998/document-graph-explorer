// node_modules/.bin/vite-node --script scripts/upload-tags/catalog.mjs WORK/catalog.json
// No media, model inference or network access. Keep catalog keys separate from
// native classifier outputs, even when both happen to use the same spelling.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ASTRA_PRIMARY_LABELS } from '../../src/ai/astraPrimary';
import { ASTRA_CANDIDATES } from '../../src/ai/astraTagRun';
import {
  AMBIENCE_KIDS, AMBIENCE_UMBRELLA, DJ_CATALOG, DJ_HIDDEN_LABELS, DJ_PICKER_LABELS,
  DRUM_KIT_LABELS, DRUMS_UMBRELLA, mergedDjLabel, soundLabelText,
} from '../../src/audio/djTags';
import { areHiddenSoundTagsShown } from '../../src/audio/hiddenSoundTagsSwitch';
import {
  CALIBRATED_LABELS, FULL_MIX_HEADS, FULL_MIX_JAMENDO, HIDDEN_UNTIL_TESTED,
  SAMPLE_ONLY_CALIBRATION, UNVERIFIED_BLOCKED,
} from '../../src/audio/confidentSoundSummary';
import { dimensionLabels } from '../../src/audio/recognition';
import { FUSION_LABELS } from '../../src/audio/fusion';
import { INSTRUMENT_LABELS } from '../../src/audio/instrumentLabels';
import { CHARACTER_LABELS, RESEMBLANCE_LABELS, ROLE_LABELS, VOCAL_LABELS } from '../../src/audio/soundProfile';
import { soundReviewKey } from '../../src/audio/soundReviewIdentity';
import { soundTagFixOptions } from '../../src/audio/soundTagFixes';
import { TAGGER_POLICY } from '../../src/audio/tagger';
import { isRuleDescribedLabel, TIMBRE_DEFINITIONS } from '../../src/audio/timbreDescriptions';
import { ASTRA_CATALOG_PROMPT } from '../../src/ai/astraCatalog';

const dimensionOf = { source: 'source', production: 'effect', character: 'character' };
const groups = Object.keys(dimensionOf);
const keyOf = ({ group, label }) => dimensionOf[group] + ':' + label;
const model = file => JSON.parse(readFileSync(new URL('../../public/sound-model/' + file + '.json', import.meta.url)));
const byGroup = rows => Object.fromEntries(groups.map(g => [g, rows.filter(row => row.group === g).length]));
const count = (rows, property) => rows.filter(row => row[property]).length;

export function inventory() {
  const learned = model('learned'), short = model('short-clip'), prompts = model('prompts'), mix = model('full-mix');
  const raw = DJ_CATALOG.map(({ group, label, aliases, axis }) => ({
    group, label, aliases, axis, key: keyOf({ group, label }), pickerKey: keyOf(mergedDjLabel(group, label)),
  }));
  const quickFix = new Set(soundTagFixOptions().flatMap(g => g.options.map(o => o.dimension + ':' + o.label)));
  const labels = groups.flatMap(group => DJ_PICKER_LABELS[group].map(label => {
    const dimension = dimensionOf[group];
    const key = keyOf({ group, label }), reviewKey = soundReviewKey(dimension, label);
    const names = raw.filter(row => row.pickerKey === key);
    const matches = head => names.some(row => row.key === keyOf(head));
    const details = DJ_CATALOG.find(row => keyOf(row) === key);
    const signal = group === 'character' && isRuleDescribedLabel(label);
    const manual = HIDDEN_UNTIL_TESTED.has(label);
    const promptCount = prompts.filter(p => names.some(row => p.group === row.axis && p.label === row.label)).length;
    const matchesSource = source => soundReviewKey('source', source) === reviewKey;
    const head = h => ({ key: keyOf(h), maybe: !!h.maybe });
    const models = {
      tagger: TAGGER_POLICY.tags.filter(t => t.decides.some(l => names.some(row => row.key === t.dimension + ':' + l)) ||
        t.alsoDecides?.some(a => names.some(row => row.key === a.dimension + ':' + a.label)))
        .map(t => ({ output: t.output, positiveKey: t.dimension + ':' + t.label, tested: t.tested,
          ...(t.tentativeSoloOnOneShots && { tentativeSoloOnOneShots: true }) })),
      learned: learned.heads.filter(matches).map(head),
      oneShot: short.heads.filter(matches).map(head),
      neighbours: (learned.neighbours?.heads ?? []).filter(matches).map(keyOf),
      prompts: promptCount,
      calibrated: CALIBRATED_LABELS.has(label),
      calibrationLimitSeconds: SAMPLE_ONLY_CALIBRATION.get(label) ?? null,
      blockedPrompt: UNVERIFIED_BLOCKED.has(label),
      fullMix: mix.heads.filter(h => matchesSource(h.label)).map(h => h.label),
      jamendoFullMix: Object.keys(FULL_MIX_JAMENDO).filter(k => matchesSource(FULL_MIX_JAMENDO[k].label)),
      fusion: FUSION_LABELS.filter(matchesSource),
      testedFusionHeads: Object.keys(FULL_MIX_HEADS).filter(matchesSource),
    };
    const parent = [DRUMS_UMBRELLA, AMBIENCE_UMBRELLA].some(p => keyOf(p) === key);
    const blockedOnly = !signal && !manual && !parent && models.blockedPrompt &&
      ![models.tagger, models.learned, models.oneShot, models.neighbours, models.fullMix,
        models.jamendoFullMix, models.fusion, models.testedFusionHeads].some(items => items.length);
    return {
      label, shown: soundLabelText(label), key, dimension, group, reviewKey,
      family: details.family, description: details.description,
      mergedFrom: names.filter(row => row.key !== key).map(row => row.key),
      hidden: DJ_HIDDEN_LABELS.has(group + ':' + label), quickFix: quickFix.has(key),
      automatic: !manual && !signal && !blockedOnly, signal, manual, ...(blockedOnly && { blockedOnly }),
      ...(signal && { definition: TIMBRE_DEFINITIONS[label] }),
      primary: ASTRA_PRIMARY_LABELS.includes(label), assisted: ASTRA_CANDIDATES.includes(label), models,
    };
  }));
  const byReview = new Map(labels.map(row => [row.reviewKey, row.key]));
  assert.equal(byReview.size, labels.length, 'Ambiguous picker identity');
  const native = (dimension, label) => ({
    dimension, label, shown: soundLabelText(label), key: dimension + ':' + label,
    pickerKey: byReview.get(soundReviewKey(dimension, label)) ?? null,
  });
  // The separate instrument override selector prints stored instrument names.
  const instruments = INSTRUMENT_LABELS.map(label => ({ ...native('source', label), shown: label }));
  const recognition = Object.entries(dimensionLabels).flatMap(([dimension, entries]) =>
    entries.map(label => native(dimension, label)));
  const umbrella = (parent, children) => ({
    parent: keyOf(parent),
    children: labels.filter(row => children.has(row.group + ':' + row.label)).map(row => row.key),
  });
  const counts = {
    raw: raw.length, rawByGroup: byGroup(raw), merged: raw.filter(r => r.key !== r.pickerKey).length,
    picker: labels.length, pickerByGroup: byGroup(labels),
    ...Object.fromEntries(['hidden', 'quickFix', 'automatic', 'blockedOnly', 'signal', 'manual', 'primary', 'assisted']
      .map(key => [key, count(labels, key)])),
    instruments: instruments.length, instrumentsWithoutPickerIdentity: instruments.filter(row => !row.pickerKey).length,
    recognition: recognition.length, recognitionWithoutPickerIdentity: recognition.filter(row => !row.pickerKey).length,
  };
  return {
    version: 1, counts,
    methods: {
      labels: 'DJ tag editor. The key uses the sound dimension. Production labels are effects. Shown is the on-screen spelling.',
      hidden: 'Listed in the editor after search. A user setting can hide these estimates from clips.',
      hiddenEstimatesShownByDefault: areHiddenSoundTagsShown(),
      primary: 'Included in the original blind Astra vocabulary. Test coverage does not imply activation.',
      assisted: 'Can be proposed as an extra in the assisted prompt before display checks.',
      automatic: 'Has a local model or derived parent path. This does not imply a trained or verified detector.',
      blockedOnly: 'Only a blocked raw prompt exists. Local estimates cannot supply this tag.',
      signal: 'Timbre description calculated by a signal-processing rule, outside model estimates.',
      manual: 'Listener confirmation only until testing on real recordings clears the display restriction.',
      models: 'Detector inputs, including aliases. A tagger can veto other names. Fusion and full-mix decisions have separate recording requirements.',
      umbrellas: 'An estimated child can also imply its parent. Drums inherit only when the tagger did not decide drums.',
      raw: 'Catalog spellings and aliases, with their surviving picker keys.',
      instruments: 'Separate instrument correction selector.',
      recognition: 'Native evidence vocabulary including role and vocal dimensions. Null picker keys have no shared correction identity. These overlapping lists cannot be added.',
    },
    labels, raw, instruments, recognition,
    profile: { character: CHARACTER_LABELS, role: ROLE_LABELS, vocal: VOCAL_LABELS, resemblance: [...new Set(RESEMBLANCE_LABELS)] },
    umbrellas: [umbrella(DRUMS_UMBRELLA, DRUM_KIT_LABELS), umbrella(AMBIENCE_UMBRELLA, AMBIENCE_KIDS)],
    nativeModels: {
      fusion: FUSION_LABELS, fullMix: mix.heads.map(h => h.label),
      tagger: TAGGER_POLICY.tags.map(t => ({ output: t.output, positiveKey: t.dimension + ':' + t.label, tested: t.tested })),
    },
  };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  assert.ok([3, 4].includes(process.argv.length), 'Expected a destination JSON file and optional prompt file');
  const data = inventory();
  writeFileSync(process.argv[2], JSON.stringify(data, null, 2) + '\n');
  if (process.argv[3]) writeFileSync(process.argv[3], ASTRA_CATALOG_PROMPT);
  console.log(data.counts);
}
