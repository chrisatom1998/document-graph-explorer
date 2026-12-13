// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DenseGraphPacer, isSceneOnScreen, useSceneOnScreen } from './offscreenPacing';

const invalidate = vi.fn();
type Frame = (input: { gl: { getContext: () => unknown } }) => void;
let draw: Frame;
vi.mock('@react-three/fiber', () => ({
  useThree: (select: (state: { invalidate: () => void }) => unknown) => select({ invalidate }),
  useFrame: (callback: Frame) => { draw = callback; },
}));

describe('large graph frame pacing', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    invalidate.mockReset();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('waits for the previous frame, resumes drawing, and cancels pending work on unmount', () => {
    const context = {
      fenceSync: vi.fn(() => ({})), deleteSync: vi.fn(), flush: vi.fn(),
      TIMEOUT_EXPIRED: 1, clientWaitSync: vi.fn().mockReturnValueOnce(1).mockReturnValue(2),
    };
    const gl = { getContext: () => context };
    const { unmount } = render(<DenseGraphPacer />);
    expect(invalidate).toHaveBeenCalledTimes(1);
    draw({ gl });
    vi.advanceTimersByTime(0);
    expect(invalidate).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(32);
    expect(invalidate).toHaveBeenCalledTimes(2);
    expect(context.deleteSync).toHaveBeenCalledTimes(1);
    draw({ gl });
    unmount();
    vi.runAllTimers();
    expect(context.deleteSync).toHaveBeenCalledTimes(2);
    expect(invalidate).toHaveBeenCalledTimes(2);
  });

  it('continues drawing if the browser cannot create a GPU fence', () => {
    render(<DenseGraphPacer />);
    draw({ gl: { getContext: () => ({ fenceSync: () => null }) } });
    expect(invalidate).toHaveBeenCalledTimes(2);
  });
});

let report: (visible: boolean) => void = () => undefined;
const disconnect = vi.fn();

function Probe({ onValue }: { onValue: (visible: boolean) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  onValue(useSceneOnScreen(ref));
  return <div ref={ref} />;
}

describe('useSceneOnScreen', () => {
  beforeEach(() => {
    disconnect.mockClear();
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: (entries: Array<{ isIntersecting: boolean }>) => void) {
        report = visible => callback([{ isIntersecting: visible }]);
      }
      observe() { /* the test drives the callback */ }
      disconnect = disconnect;
    });
  });

  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it('follows the canvas in and out of view and resets on unmount', () => {
    const values: boolean[] = [];
    const { unmount } = render(<Probe onValue={v => values.push(v)} />);
    expect(values.at(-1)).toBe(true);
    expect(isSceneOnScreen()).toBe(true);

    act(() => report(false));
    expect(values.at(-1)).toBe(false);
    expect(isSceneOnScreen()).toBe(false);

    act(() => report(true));
    expect(values.at(-1)).toBe(true);

    act(() => report(false));
    unmount();
    expect(disconnect).toHaveBeenCalled();
    expect(isSceneOnScreen()).toBe(true);
  });

  it('counts as in view where IntersectionObserver is missing', () => {
    vi.stubGlobal('IntersectionObserver', undefined);
    const values: boolean[] = [];
    render(<Probe onValue={v => values.push(v)} />);
    expect(values.at(-1)).toBe(true);
    expect(isSceneOnScreen()).toBe(true);
  });
});
