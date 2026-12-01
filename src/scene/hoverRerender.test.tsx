// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import React from 'react';
import * as THREE from 'three';
import { useGraphStore } from '../store/graphStore';
import { useUiStore } from '../store/uiStore';
import { useSettingsStore } from '../store/settingsStore';
import { positionBuffer, slotOfId } from './positionBuffer';
import { clusterColor } from './palette';

const harness = vi.hoisted(() => ({
  composerRenders: 0,
  useFrameCalls: 0,
  frameCallback: null as ((state: unknown, delta: number) => void) | null,
}));

vi.mock('@react-three/fiber', () => ({
  useThree: (selector: (s: unknown) => unknown) =>
    selector({ gl: { capabilities: { maxSamples: 4 } } }),
  useFrame: (cb: typeof harness.frameCallback) => {
    harness.useFrameCalls += 1;
    harness.frameCallback = cb;
  },
}));

vi.mock('@react-three/postprocessing', () => ({
  EffectComposer: ({ children }: { children?: React.ReactNode }) => {
    harness.composerRenders += 1;
    return <>{children}</>;
  },
  Bloom: () => null,
  Vignette: () => null,
  SMAA: () => null,
}));

vi.mock('../layout/layoutBridge', () => ({
  onLayoutSettled: () => () => {},
}));

import Effects from './Effects';
import FocusLight from './FocusLight';

describe('Effects and FocusLight hover render discipline', () => {
  const realCreateElement = document.createElement.bind(document);
  let lightEl: (HTMLElement & {
    color: THREE.Color;
    position: THREE.Vector3;
    intensity: number;
  }) | null = null;

  beforeEach(() => {
    harness.composerRenders = 0;
    harness.useFrameCalls = 0;
    harness.frameCallback = null;
    lightEl = null;

    vi.spyOn(document, 'createElement').mockImplementation(((tagName: string, options?: ElementCreationOptions) => {
      const el = realCreateElement(tagName, options) as HTMLElement & Record<string, unknown>;
      if (tagName.toLowerCase() === 'pointlight') {
        el.color = new THREE.Color();
        el.position = new THREE.Vector3();
        el.intensity = 0;
        lightEl = el as unknown as typeof lightEl;
      }
      return el;
    }) as typeof document.createElement);

    slotOfId.clear();
    slotOfId.set('a', 0);
    slotOfId.set('b', 1);
    positionBuffer.count = 2;
    positionBuffer.array = new Float32Array([10, 20, 30, -15, 5, 0]);

    useGraphStore.setState({
      nodes: [
        {
          id: 'a',
          kind: 'document',
          title: 'a',
          fileType: 'md',
          topics: [],
          entities: [],
          keywords: [],
          wordCount: 10,
          cluster: 0,
          degree: 1,
          status: 'ok',
        },
        {
          id: 'b',
          kind: 'document',
          title: 'b',
          fileType: 'md',
          topics: [],
          entities: [],
          keywords: [],
          wordCount: 10,
          cluster: 3,
          degree: 1,
          status: 'ok',
        },
      ],
    });
    useUiStore.setState({ hoveredId: null, selectedId: null, dims: 3, qualityTier: 0 });
    useSettingsStore.setState({ graphClarity: 'high' });
  });

  afterEach(() => {
    cleanup();
    slotOfId.clear();
    vi.restoreAllMocks();
  });

  it('does not re-render EffectComposer when hover transitions between nodes or while selected', () => {
    render(<Effects />);
    expect(harness.composerRenders).toBe(1);

    // Entering focus flips Boolean(hoveredId || selectedId) false -> true once.
    act(() => useUiStore.setState({ hoveredId: 'a' }));
    expect(harness.composerRenders).toBe(2);

    // Hover-to-hover transitions keep focus true and must NOT reconcile EffectComposer.
    act(() => useUiStore.setState({ hoveredId: 'b' }));
    act(() => useUiStore.setState({ selectedId: 'a', hoveredId: null }));
    act(() => useUiStore.setState({ hoveredId: 'b' }));
    expect(harness.composerRenders).toBe(2);

    // Leaving focus flips true -> false once.
    act(() => useUiStore.setState({ hoveredId: null, selectedId: null }));
    expect(harness.composerRenders).toBe(3);
  });

  it('drives FocusLight imperatively in useFrame without re-rendering on hover/selection changes', () => {
    render(<FocusLight />);
    expect(harness.useFrameCalls).toBe(1);
    expect(lightEl).not.toBeNull();

    // Changing hover/selection must not trigger React renders in FocusLight.
    act(() => useUiStore.setState({ hoveredId: 'a' }));
    act(() => useUiStore.setState({ hoveredId: 'b' }));
    act(() => useUiStore.setState({ selectedId: 'a', hoveredId: null }));
    expect(harness.useFrameCalls).toBe(1);

    // useFrame reads uiStore.getState() and updates color, position, and intensity.
    act(() => useUiStore.setState({ hoveredId: 'b' }));
    harness.frameCallback?.({}, 1 / 60);

    const expected = clusterColor(3).clone().lerp(new THREE.Color('white'), 0.2);
    expect(lightEl!.color.r).toBeCloseTo(expected.r, 4);
    expect(lightEl!.color.g).toBeCloseTo(expected.g, 4);
    expect(lightEl!.color.b).toBeCloseTo(expected.b, 4);
    expect(lightEl!.intensity).toBeGreaterThan(0);
    expect(lightEl!.position.x).toBeLessThan(0);
  });
});
