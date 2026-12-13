import { describe, expect, it } from 'vitest';
import { isAstraEligible } from './astraEligibility';

describe('Astra clip scope', () => {
  it('uses complete recordings for the primary tagger', () => {
    expect(isAstraEligible(0.025, 'primary', false)).toBe(true);
    expect(isAstraEligible(30, 'primary', false)).toBe(true);
    expect(isAstraEligible(30.001, 'primary', false)).toBe(false);
    expect(isAstraEligible(75, 'review', false)).toBe(true);
  });

  it('can keep the two shorter test groups local', () => {
    expect(isAstraEligible(2.25, 'primary', true)).toBe(false);
    expect(isAstraEligible(9.999, 'primary', true)).toBe(false);
    expect(isAstraEligible(10, 'primary', true)).toBe(true);
    expect(isAstraEligible(2.25, 'review', true)).toBe(true);
  });

  it.each([0, -1, NaN, Infinity])('requires a valid duration (%s)', seconds => {
    expect(isAstraEligible(seconds, 'primary', false)).toBe(false);
    expect(isAstraEligible(seconds, 'review', false)).toBe(false);
  });
});
