// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import * as THREE from 'three';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { useGraphStore } from '../store/graphStore';
import { useUiStore } from '../store/uiStore';
import { positionBuffer, slotOfId } from './positionBuffer';
import * as pathRoute from './pathRoute';
import PathRoute from './PathRouteOverlay';

const frameState = vi.hoisted(() => ({
  callback: null as ((state: { camera: THREE.Camera; clock: { elapsedTime: number }; size: { width: number; height: number } }) => void) | null,
}));

vi.mock('@react-three/fiber', () => ({
  useFrame: (cb: typeof frameState.callback) => {
    frameState.callback = cb;
  },
}));

describe('PathRouteOverlay GPU lifecycle and pulse coloring', () => {
  const realCreateElement = document.createElement.bind(document);
  let lastPulseEl: (HTMLElement & {
    instanceColor: THREE.InstancedBufferAttribute | null;
    instanceMatrix: THREE.InstancedBufferAttribute;
    count: number;
  }) | null = null;

  beforeEach(() => {
    frameState.callback = null;
    lastPulseEl = null;

    vi.spyOn(document, 'createElement').mockImplementation(((tagName: string, options?: ElementCreationOptions) => {
      const el = realCreateElement(tagName, options) as HTMLElement & Record<string, unknown>;
      const tag = tagName.toLowerCase();
      if (tag === 'instancedmesh') {
        const mesh = new THREE.InstancedMesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial(), 96);
        el.instanceMatrix = mesh.instanceMatrix;
        el.instanceColor = null;
        el.count = 0;
        el.setMatrixAt = THREE.InstancedMesh.prototype.setMatrixAt;
        el.setColorAt = THREE.InstancedMesh.prototype.setColorAt;
        lastPulseEl = el as unknown as typeof lastPulseEl;
      } else if (tag === 'group') {
        el.add = vi.fn((child: { parent?: unknown }) => {
          child.parent = el;
        });
      } else if (tag === 'linesegments') {
        el.geometry = new THREE.BufferGeometry();
        el.visible = true;
      } else if (tag === 'mesh') {
        el.position = new THREE.Vector3();
        el.quaternion = new THREE.Quaternion();
        el.scale = new THREE.Vector3();
        el.material = { uniforms: { uIntensity: { value: 1 } } };
        el.visible = true;
      }
      return el;
    }) as typeof document.createElement);

    slotOfId.clear();
    slotOfId.set('a', 0);
    slotOfId.set('b', 1);
    slotOfId.set('c', 2);
    positionBuffer.count = 3;
    positionBuffer.array = new Float32Array([0, 0, 0, 10, 0, 0, 20, 5, 0]);

    useGraphStore.setState({
      edges: [
        { id: 'a-b', source: 'a', target: 'b', kind: 'semantic', weight: 0.8, evidence: [] },
        { id: 'b-c', source: 'b', target: 'c', kind: 'semantic', weight: 0.8, evidence: [] },
      ],
    });
    useUiStore.setState({
      highlightOwner: null,
      searchResults: null,
      qualityTier: 0,
      dims: 3,
    });
  });

  afterEach(() => {
    cleanup();
    slotOfId.clear();
    vi.restoreAllMocks();
  });

  const tick = (elapsedTime: number) => {
    const camera = new THREE.PerspectiveCamera();
    frameState.callback?.({ camera, clock: { elapsedTime }, size: { width: 800, height: 600 } });
  };

  it('initializes pulse instanceColor when a path activates after mount, streams fat geometry in-place, caches pathHopSet, and disposes resources', () => {
    const setPositionsSpy = vi.spyOn(LineSegmentsGeometry.prototype, 'setPositions');
    const setColorsSpy = vi.spyOn(LineSegmentsGeometry.prototype, 'setColors');
    const disposeLineGeomSpy = vi.spyOn(LineSegmentsGeometry.prototype, 'dispose');
    const disposePlaneSpy = vi.spyOn(THREE.PlaneGeometry.prototype, 'dispose');
    const pathHopSetSpy = vi.spyOn(pathRoute, 'pathHopSet');

    // Mount while no path is active (pathIds === null).
    const view = render(<PathRoute />);
    expect(lastPulseEl).toBeNull();

    // Activate a path: pulseRef should now mount AND receive instanceColor immediately.
    act(() => {
      useUiStore.setState({ highlightOwner: 'path', searchResults: ['a', 'b'] });
    });
    expect(lastPulseEl).not.toBeNull();
    expect(lastPulseEl!.instanceColor).not.toBeNull();
    const pulseColorDisposeSpy = vi.spyOn(lastPulseEl!.instanceColor!, 'dispose');

    // First frame builds LineSegmentsGeometry once and colors pulses.
    tick(0.1);
    expect(setPositionsSpy).toHaveBeenCalledTimes(1);
    expect(setColorsSpy).toHaveBeenCalledTimes(1);
    expect(pathHopSetSpy).toHaveBeenCalledTimes(1);
    expect(lastPulseEl!.count).toBe(2);

    // Subsequent frames with the same path must NOT call setPositions/setColors or re-allocate pathHopSet.
    tick(0.2);
    tick(0.3);
    tick(0.4);
    expect(setPositionsSpy).toHaveBeenCalledTimes(1);
    expect(setColorsSpy).toHaveBeenCalledTimes(1);
    expect(pathHopSetSpy).toHaveBeenCalledTimes(1);

    // Switching to a different path rebuilds LineSegmentsGeometry and disposes the previous one.
    act(() => {
      useUiStore.setState({ highlightOwner: 'path', searchResults: ['a', 'b', 'c'] });
    });
    tick(0.5);
    expect(disposeLineGeomSpy).toHaveBeenCalledTimes(1);
    expect(setPositionsSpy).toHaveBeenCalledTimes(2);
    expect(setColorsSpy).toHaveBeenCalledTimes(2);
    expect(pathHopSetSpy).toHaveBeenCalledTimes(2);

    // Clearing the path disposes both pulse instanceColor and the active fat geometry.
    act(() => {
      useUiStore.setState({ highlightOwner: null, searchResults: null });
    });
    expect(pulseColorDisposeSpy).toHaveBeenCalledTimes(1);
    expect(disposeLineGeomSpy).toHaveBeenCalledTimes(2);

    // Unmounting disposes the ring PlaneGeometry.
    view.unmount();
    expect(disposePlaneSpy).toHaveBeenCalledTimes(1);
  });
});
