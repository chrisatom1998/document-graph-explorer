// node_modules/.bin/vite-node scripts/upload-tags/catalog.test.mjs
import assert from 'node:assert/strict';
import { ASTRA_PRIMARY_LABELS } from '../../src/ai/astraPrimary';
import { ASTRA_CATALOG_LABELS, ASTRA_CATALOG_PROMPT, validAstraCatalog } from '../../src/ai/astraCatalog';
import { ASTRA_CANDIDATES } from '../../src/ai/astraTagRun';
import { sanitizeSoundTagFixes } from '../../src/audio/soundTagFixes';
import { inventory } from './catalog.mjs';

const { counts, labels, raw, recognition, instruments, methods, profile, nativeModels, umbrellas } = inventory();
const choices = new Map(labels.map(row => [row.key, row]));
assert.deepEqual(ASTRA_CATALOG_LABELS, labels.map(row => row.label));
assert.deepEqual(ASTRA_CATALOG_PROMPT.split('\n').filter(row => row.includes(' | ')).map(row => row.split(' | ')[0]),
  ASTRA_CATALOG_LABELS);
assert.ok(validAstraCatalog([]) && validAstraCatalog(ASTRA_CATALOG_LABELS));
assert.ok(!validAstraCatalog(['kick', 'kick']) && !validAstraCatalog(['voice', 'not a tag']));
assert.equal(raw.length, 216);
assert.equal(new Set(raw.map(row => row.key)).size, raw.length);
assert.equal(counts.merged, 44);
assert.equal(choices.size, 172);
assert.equal(new Set(labels.map(row => row.shown)).size, labels.length);
assert.deepEqual(counts.pickerByGroup, { source: 46, production: 96, character: 30 });
for (const row of raw) {
  const target = choices.get(row.pickerKey);
  assert.ok(target, 'Missing target for ' + row.key);
  if (row.key !== row.pickerKey) assert.ok(target.mergedFrom.includes(row.key));
}
assert.equal(choices.get('effect:synth hit').mergedFrom.includes('effect:synth stab'), true);
assert.equal(choices.get('character:plucked').shown, 'one shot');
assert.equal(choices.get('source:horn').shown, 'brass');
assert.equal(choices.get('effect:cymbal').reviewKey, 'source:cymbals');
assert.ok(choices.get('source:drums').models.tagger.some(t => t.tested && t.positiveKey === 'source:drums'));
assert.deepEqual(labels.filter(row => row.models.tagger.some(t => t.tentativeSoloOnOneShots)).map(row => row.key),
  ['effect:rain ambience']);
assert.ok(choices.get('source:violin / fiddle').models.testedFusionHeads.includes('violin'));
assert.ok(choices.get('source:drums').models.fullMix.includes('drums'));
assert.ok(nativeModels.fullMix.includes('bass'));
assert.ok(umbrellas.find(row => row.parent === 'effect:ambience').children.includes('effect:rain ambience'));

assert.ok(methods.hiddenEstimatesShownByDefault);
assert.equal(counts.hidden, 34);
assert.equal(counts.quickFix, 138);
assert.ok(labels.every(row => row.hidden !== row.quickFix));
assert.equal(counts.signal, 9);
assert.equal(counts.manual, 2);
assert.equal(counts.automatic, 158);
assert.equal(counts.automatic + counts.manual + counts.signal + counts.blockedOnly, labels.length);
assert.deepEqual(labels.filter(row => row.blockedOnly).map(row => row.label).sort(), ['dry', 'filtered', 'syncopated']);
assert.ok(choices.get('effect:ambience').automatic);
assert.ok(labels.every(row => !row.signal || (row.dimension === 'character' && row.definition)));
assert.deepEqual(labels.filter(row => row.manual).map(row => row.label).sort(), ['distorted', 'reverse effect']);
const selected = property => labels.filter(row => row[property]).map(row => row.label).sort();
assert.deepEqual(selected('primary'), [...ASTRA_PRIMARY_LABELS].sort());
assert.deepEqual(selected('assisted'), [...ASTRA_CANDIDATES].sort());
assert.equal(choices.get('effect:cowbell').hidden, true);
assert.equal(choices.get('effect:cowbell').primary, true);
assert.equal(choices.get('effect:cowbell').assisted, false);
assert.equal(sanitizeSoundTagFixes(labels.map(({ dimension, label }) => ({
  dimension, label, action: 'remove', at: '2026-12-13T00:00:00Z',
}))).length, labels.length);

assert.equal(instruments.length, 67);
assert.equal(instruments.find(item => item.label === 'accordion').pickerKey, 'source:accordion');
assert.equal(instruments.find(item => item.label === 'harpsichord').pickerKey, null);
assert.equal(recognition.find(item => item.key === 'source:cymbals').pickerKey, 'effect:cymbal');
assert.equal(recognition.find(item => item.key === 'source:hi-hat').pickerKey, 'effect:hi-hat');
assert.equal(recognition.find(item => item.key === 'source:bongo').pickerKey, 'effect:bongo');
assert.equal(recognition.find(item => item.key === 'vocal:choir').pickerKey, null);
assert.ok(profile.vocal.includes('choir') && choices.has('effect:choir'));
console.log('Verified the DJ catalog, merged labels, instrument and profile vocabularies, and both Astra prompts.');
