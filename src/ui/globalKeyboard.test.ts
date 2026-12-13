// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { shouldIgnoreGlobalKey } from './globalKeyboard';

describe('global keyboard routing', () => {
  it('leaves native select navigation to the browser', () => {
    const target = document.createElement('select');
    expect(shouldIgnoreGlobalKey({ key: 'ArrowDown', target })).toBe(true);
    expect(shouldIgnoreGlobalKey({ key: 'Home', target })).toBe(true);
  });

  it('lets Escape leave a typing target and reach the panel-close cascade', () => {
    const input = document.createElement('input');

    expect(shouldIgnoreGlobalKey({ key: 'Escape', target: input })).toBe(false);
    expect(shouldIgnoreGlobalKey({ key: 'a', target: input })).toBe(true);
  });
});
