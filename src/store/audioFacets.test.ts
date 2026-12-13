import { expect, it } from 'vitest';
import { DJ_PICKER_LABELS } from '../audio/djTags';
import { INSTRUMENT_LABELS } from '../audio/instrumentLabels';
import { sanitizeAudioFacets } from './audioFacets';

it('restores all sound picks in a saved or shared view, including native instruments and old names', () => {
  const sounds = [...Object.values(DJ_PICKER_LABELS).flat(), ...INSTRUMENT_LABELS, 'closed hi-hat'];
  const picks = [...new Set(sounds)];
  expect(picks.length).toBeGreaterThan(64);
  const restored = sanitizeAudioFacets({ sounds, reliableSounds: true });
  expect(restored).toEqual({ sounds: picks, reliableSounds: true });
  expect(sanitizeAudioFacets(restored)).toEqual(restored);
});

it('still rejects excessive sound lists and invalid labels without losing unrelated facets', () => {
  for (const sounds of [Array(513).fill('kick'), ['voice', 'a'.repeat(65)], ['voice', 3]]) {
    expect(sanitizeAudioFacets({ sounds, reliableSounds: true })).toEqual({ reliableSounds: true });
  }
});
