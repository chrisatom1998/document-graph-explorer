// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import * as THREE from 'three';
import { useGraphStore } from '../store/graphStore';
import { useUiStore } from '../store/uiStore';
import { clusterColor } from './palette';
import ClusterCollapse from './ClusterCollapse';

vi.mock('@react-three/fiber', () => ({
  useFrame: vi.fn(),
}));

vi.mock('./SceneText', () => ({
  default: () => null,
}));

describe('ClusterCollapse super-node instanceColor lifecycle', () => {
  const realCreateElement = document.createElement.bind(document);
  let instancedEls: Array<
    HTMLElement & {
      instanceColor: THREE.InstancedBufferAttribute | null;
      instanceMatrix: THREE.InstancedBufferAttribute;
    }
  > = [];

  beforeEach(() => {
    instancedEls = [];
    vi.spyOn(document, 'createElement').mockImplementation(((tagName: string, options?: ElementCreationOptions) => {
      const el = realCreateElement(tagName, options) as HTMLElement & Record<string, unknown>;
      if (tagName.toLowerCase() === 'instancedmesh') {
        const mesh = new THREE.InstancedMesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial(), 64);
        el.instanceMatrix = mesh.instanceMatrix;
        el.instanceColor = null;
        el.setMatrixAt = THREE.InstancedMesh.prototype.setMatrixAt;
        el.setColorAt = THREE.InstancedMesh.prototype.setColorAt;
        instancedEls.push(el as unknown as (typeof instancedEls)[number]);
      }
      return el;
    }) as typeof document.createElement);

    useGraphStore.setState({
      nodes: [
        {
          id: 'n1',
          kind: 'document',
          title: 'n1',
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
          id: 'n2',
          kind: 'document',
          title: 'n2',
          fileType: 'md',
          topics: [],
          entities: [],
          keywords: [],
          wordCount: 10,
          cluster: 2,
          degree: 1,
          status: 'ok',
        },
      ],
      edges: [],
      clusterNames: {},
      localClusterNames: {},
    });
    useUiStore.setState({ clusterCollapsed: false });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('initializes and populates super-node instanceColor immediately when toggled on, and disposes when toggled off', () => {
    render(<ClusterCollapse />);
    expect(instancedEls).toHaveLength(0);

    act(() => {
      useUiStore.setState({ clusterCollapsed: true });
    });

    // Core super-nodes mesh + halo mesh.
    expect(instancedEls).toHaveLength(2);
    const [coreMesh, haloMesh] = instancedEls;
    expect(coreMesh.instanceColor).not.toBeNull();
    expect(haloMesh.instanceColor).not.toBeNull();

    const c0 = clusterColor(0);
    const c2 = clusterColor(2);
    const coreArr = coreMesh.instanceColor!.array as Float32Array;
    expect(coreArr[0]).toBeCloseTo(c0.r, 4);
    expect(coreArr[1]).toBeCloseTo(c0.g, 4);
    expect(coreArr[2]).toBeCloseTo(c0.b, 4);
    expect(coreArr[3]).toBeCloseTo(c2.r, 4);
    expect(coreArr[4]).toBeCloseTo(c2.g, 4);
    expect(coreArr[5]).toBeCloseTo(c2.b, 4);

    const disposeCore = vi.spyOn(coreMesh.instanceColor!, 'dispose');
    const disposeHalo = vi.spyOn(haloMesh.instanceColor!, 'dispose');

    act(() => {
      useUiStore.setState({ clusterCollapsed: false });
    });

    expect(disposeCore).toHaveBeenCalledTimes(1);
    expect(disposeHalo).toHaveBeenCalledTimes(1);
    expect(coreMesh.instanceColor).toBeNull();
    expect(haloMesh.instanceColor).toBeNull();
  });
});
