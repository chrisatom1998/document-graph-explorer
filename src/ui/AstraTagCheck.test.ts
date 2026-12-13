import { describe, expect, it } from 'vitest';
import { ASTRA_CANDIDATES } from './AstraTagCheck';

describe('ASTRA_CANDIDATES', () => {
  it('leaves out hidden tags (group-qualified keys)', () => {
    expect(ASTRA_CANDIDATES).not.toContain('cowbell');
    expect(ASTRA_CANDIDATES).not.toContain('oboe');
    expect(ASTRA_CANDIDATES).not.toContain('wobbling');
    expect(ASTRA_CANDIDATES.length).toBeGreaterThan(50);
    expect(new Set(ASTRA_CANDIDATES).size).toBe(ASTRA_CANDIDATES.length);
  });
});
