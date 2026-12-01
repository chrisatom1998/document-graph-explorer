// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import * as THREE from 'three';

const canvasHarness = vi.hoisted(() => ({
  domElements: [] as HTMLCanvasElement[],
  invalidate: vi.fn(),
  sceneMountCount: 0,
  canvasMountCount: 0,
}));

vi.mock('@react-three/fiber', () => ({
  Canvas: ({
    onCreated,
    children,
  }: {
    onCreated?: (state: { gl: { domElement: HTMLCanvasElement; outputColorSpace: string; toneMapping: number; toneMappingExposure: number }; invalidate: () => void }) => void;
    children?: React.ReactNode;
  }) => {
    React.useEffect(() => {
      canvasHarness.canvasMountCount += 1;
      const domElement = document.createElement('canvas');
      canvasHarness.domElements.push(domElement);
      onCreated?.({
        gl: {
          domElement,
          outputColorSpace: THREE.SRGBColorSpace,
          toneMapping: THREE.ACESFilmicToneMapping,
          toneMappingExposure: 1,
        },
        invalidate: canvasHarness.invalidate,
      });
      // Run once per Canvas mount to mirror R3F's onCreated contract.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return <div data-testid="mock-r3f-canvas">{children}</div>;
  },
  useThree: (selector: (s: unknown) => unknown) =>
    selector({
      gl: { domElement: document.createElement('canvas') },
      advance: vi.fn(),
    }),
}));

vi.mock('@react-three/drei', () => ({
  Environment: () => null,
  Lightformer: () => null,
}));
vi.mock('./CameraRig', () => ({ default: () => null }));
vi.mock('./Starfield', () => ({ default: () => null }));
vi.mock('./AiCore', () => ({ default: () => null }));
vi.mock('./FocusLight', () => ({ default: () => null }));
vi.mock('./Nodes', () => {
  function MockNodes() {
    React.useEffect(() => {
      canvasHarness.sceneMountCount += 1;
    }, []);
    return null;
  }
  return { default: MockNodes };
});
vi.mock('./Edges', () => ({ default: () => null }));
vi.mock('./ClusterBridges', () => ({ default: () => null }));
vi.mock('./EdgePulses', () => ({ default: () => null }));
vi.mock('./Labels', () => ({ default: () => null }));
vi.mock('./Effects', () => ({ default: () => null }));
vi.mock('./AutoQuality', () => ({ default: () => null }));
vi.mock('./ClusterCollapse', () => ({ default: () => null }));
vi.mock('./SelectionHalo', () => ({ default: () => null }));
vi.mock('./PeerPresence', () => ({ default: () => null }));
vi.mock('./PathRouteOverlay', () => ({ default: () => null }));
vi.mock('./FlatClusterLabels', () => ({ default: () => null }));
vi.mock('./offscreenPacing', () => ({
  OffscreenPacer: () => null,
  useSceneOnScreen: () => true,
}));

import NebulaCanvas from './NebulaCanvas';

describe('NebulaCanvas WebGL context loss handling', () => {
  beforeEach(() => {
    canvasHarness.domElements = [];
    canvasHarness.invalidate.mockClear();
    canvasHarness.sceneMountCount = 0;
    canvasHarness.canvasMountCount = 0;
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      getExtension: () => ({ loseContext: vi.fn() }),
    } as unknown as WebGL2RenderingContext);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('prevents default on webglcontextlost, shows recovery UI, and refreshes on webglcontextrestored', () => {
    render(<NebulaCanvas />);
    expect(canvasHarness.domElements).toHaveLength(1);
    expect(canvasHarness.sceneMountCount).toBe(1);

    const canvas = canvasHarness.domElements[0];
    const lostEvent = new Event('webglcontextlost', { cancelable: true });
    act(() => {
      canvas.dispatchEvent(lostEvent);
    });

    expect(lostEvent.defaultPrevented).toBe(true);
    expect(screen.getByRole('alert')).toHaveTextContent('Graphics context lost');
    expect(screen.getByRole('button', { name: 'Reload canvas' })).toBeInTheDocument();
    // Canvas stays mounted so webglcontextrestored can fire.
    expect(screen.getByTestId('mock-r3f-canvas')).toBeInTheDocument();

    act(() => {
      canvas.dispatchEvent(new Event('webglcontextrestored'));
    });

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(canvasHarness.invalidate).toHaveBeenCalledTimes(1);
    expect(canvasHarness.sceneMountCount).toBe(2);
  });

  it('remounts the canvas when clicking Reload canvas and removes listeners on unmount', () => {
    const view = render(<NebulaCanvas />);
    const firstCanvas = canvasHarness.domElements[0];
    const removeFirstSpy = vi.spyOn(firstCanvas, 'removeEventListener');

    act(() => {
      firstCanvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
    });
    expect(screen.getByRole('alert')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Reload canvas' }));

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(canvasHarness.canvasMountCount).toBe(2);
    expect(removeFirstSpy).toHaveBeenCalledWith('webglcontextlost', expect.any(Function));
    expect(removeFirstSpy).toHaveBeenCalledWith('webglcontextrestored', expect.any(Function));

    const secondCanvas = canvasHarness.domElements[1];
    const removeSecondSpy = vi.spyOn(secondCanvas, 'removeEventListener');
    view.unmount();

    expect(removeSecondSpy).toHaveBeenCalledWith('webglcontextlost', expect.any(Function));
    expect(removeSecondSpy).toHaveBeenCalledWith('webglcontextrestored', expect.any(Function));
  });
});
