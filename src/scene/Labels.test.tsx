// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import * as THREE from 'three';
import { ObservatoryContext } from '../design/designMode';
import { useGraphStore } from '../store/graphStore';
import { DEFAULT_FILTER, useUiStore } from '../store/uiStore';
import { idOfSlot, positionBuffer, resetPositionBuffer, slotOfId } from './positionBuffer';
import type { SceneLabel } from './systemLabel';
import Labels from './Labels';

const textPool: SceneLabel[] = [];
let tick: (state: { camera: THREE.Camera }, delta: number) => void;
vi.mock('@react-three/fiber', () => ({
  useFrame: (callback: typeof tick) => { tick = callback; },
  useThree: (select: (state: unknown) => unknown) => select({ size: { width: 1200, height: 800 } }),
}));
vi.mock('./Nodes', async () => ({ slotMeta: (await import('./positionBuffer')).slotMeta }));
vi.mock('./SceneText', async () => {
  const React = await import('react');
  return {
    default: React.forwardRef((_props, ref) => {
      React.useImperativeHandle(ref, () => {
        const label = Object.assign(new THREE.Mesh(), { visible: false, text: '', sync: vi.fn() });
        textPool.push(label);
        return label;
      }, []);
      return null;
    }),
  };
});

afterEach(() => {
  cleanup();
  textPool.length = 0;
  resetPositionBuffer();
  useGraphStore.getState().reset();
  useUiStore.setState({ selectedId: null, filter: DEFAULT_FILTER, dims: 3 });
});

function showLibrary(count: number, dims: 2 | 3 = 3) {
  const nodes = Array.from({ length: count }, (_, i) => {
    const id = `Clip-${i}`;
    slotOfId.set(id, i);
    idOfSlot[i] = id;
    return {
      id, title: id, kind: 'document' as const, fileType: 'audio' as const, status: 'ok' as const,
      topics: [], entities: [], keywords: [], wordCount: 0, cluster: i % 2, degree: i < 2 ? 1 : 0,
    };
  });
  useGraphStore.setState({
    nodes,
    edges: [{ id: 'link', source: 'Clip-0', target: 'Clip-1', weight: 1, kind: 'similar', evidence: [] }],
  });
  useUiStore.setState({ dims, selectedId: 'Clip-0', hoveredId: null, searchResults: null, filter: DEFAULT_FILTER });
  positionBuffer.count = count;
  positionBuffer.array = new Float32Array(nodes.flatMap((_, i) => [(i % 4 - 1.5) * 25, (1 - Math.floor(i / 4)) * 20, 0]));
  const camera = new THREE.PerspectiveCamera(55, 1.5, 0.1, 4000);
  camera.position.z = 100;
  camera.updateMatrixWorld();
  render(<svg><ObservatoryContext.Provider value><Labels /></ObservatoryContext.Provider></svg>);
  return () => {
    tick({ camera }, 0.15);
    return new Map(textPool.filter(t => t.visible).map(t => [t.text, t.fillOpacity!]));
  };
}

describe('Studio 3D names in a small library', () => {
  it('labels disconnected clips more quietly and omits clips outside the active filter', () => {
    const draw = showLibrary(8);
    const labels = draw();
    expect(labels.size).toBe(8);
    expect(labels.get('Clip-0')).toBe(1);
    expect(labels.get('Clip-2')).toBeGreaterThan(0.5);
    expect(labels.get('Clip-2')).toBeLessThan(labels.get('Clip-1')!);
    useUiStore.getState().setFilter({ clusters: [0] });
    expect(new Set(draw().keys())).toEqual(new Set(['Clip-0', 'Clip-2', 'Clip-4', 'Clip-6']));
  });

  it('gives the connected title priority over a nearer overlapping clip', () => {
    const draw = showLibrary(12);
    expect(draw().size).toBe(12);
    // Same screen position as clip 1 but halfway to the camera.
    positionBuffer.array.set([-6.25, 10, 50], 2 * 3);
    const labels = draw();
    expect(labels.has('Clip-1')).toBe(true);
    expect(labels.has('Clip-2')).toBe(false);
  });

  it.each([[13, 3], [8, 2]] as const)('keeps the usual focused labels for %i clips in %iD', (count, dims) => {
    expect(new Set(showLibrary(count, dims)().keys())).toEqual(new Set(['Clip-0', 'Clip-1']));
  });
});
