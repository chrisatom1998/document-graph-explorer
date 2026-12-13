import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CameraPose } from '../store/uiStore';
import { DEFAULT_FILTER, useUiStore } from '../store/uiStore';
import { useGraphStore } from '../store/graphStore';
import type { DocNode } from '../model/types';
import {
  idOfSlot,
  positionBuffer,
  resetPositionBuffer,
  scaleOfSlot,
  slotOfId,
} from '../scene/positionBuffer';

const layoutSetDims = vi.fn();
const settledListeners = new Set<() => void>();
const layoutTest = { postedEpoch: 0, settledEpoch: 0 };

vi.mock('../layout/layoutBridge', () => ({
  layoutSetDims: (...args: unknown[]) => {
    layoutTest.postedEpoch += 1;
    layoutSetDims(...args);
  },
  layoutEpoch: () => layoutTest.postedEpoch,
  layoutSettledEpoch: () => layoutTest.settledEpoch,
  onLayoutSettled: (fn: () => void) => {
    settledListeners.add(fn);
    return () => settledListeners.delete(fn);
  },
}));

function fireSettled(epoch: number): void {
  layoutTest.settledEpoch = epoch;
  for (const listener of [...settledListeners]) listener();
}

import {
  applySharedView,
  clearDeferredRemoteCameras,
  collectPeers,
  FOLLOW_SETTLE_WAIT_MS,
  MAX_PEER_DISPLAY_NAME_LENGTH,
  noteLocalCameraActivity,
  sanitizeSharedFilter,
  useCollabStore,
} from './store';

function seedNode(id: string, slot: number, pos: [number, number, number]): void {
  slotOfId.set(id, slot);
  idOfSlot[slot] = id;
  scaleOfSlot[slot] = 2;
  const needed = (slot + 1) * 3;
  if (positionBuffer.array.length < needed) {
    const next = new Float32Array(needed);
    next.set(positionBuffer.array);
    positionBuffer.array = next;
  }
  positionBuffer.array[slot * 3] = pos[0];
  positionBuffer.array[slot * 3 + 1] = pos[1];
  positionBuffer.array[slot * 3 + 2] = pos[2];
  positionBuffer.count = Math.max(positionBuffer.count, slot + 1);
}

describe('sanitizeSharedFilter', () => {
  it('copies only validated graph filter fields from shared state', () => {
    const remote = JSON.parse(
      '{"__proto__":{"polluted":true},"fileTypes":["md","pdf"],"clusters":[1,2],"minDegree":3,"minEdgeWeight":0.4,"edgeKinds":["semantic"],"modifiedWithinDays":30}',
    ) as unknown;

    expect(sanitizeSharedFilter(remote)).toEqual({
      fileTypes: ['md', 'pdf'],
      clusters: [1, 2],
      minDegree: 3,
      minEdgeWeight: 0.4,
      edgeKinds: ['semantic'],
      modifiedWithinDays: 30,
    });
    expect(Object.prototype).not.toHaveProperty('polluted');
  });

  it('accepts valid audio facets and drops malformed ones', () => {
    expect(sanitizeSharedFilter({ bpmRange: [90, 128], musicKey: 'D minor', style: null })).toEqual({ bpmRange: [90, 128], musicKey: 'D minor', style: null });
    expect(sanitizeSharedFilter({ bpmRange: [140, 90], musicKey: 7, style: '' })).toBeUndefined();
    expect(sanitizeSharedFilter({ sounds: ['voice', 'synth', 'voice'] })).toEqual({ sounds: ['voice', 'synth'] });
    expect(sanitizeSharedFilter({ reliableSounds: true })).toEqual({ reliableSounds: true });
    expect(sanitizeSharedFilter({ reliableSounds: 'yes' })).toBeUndefined();
    expect(sanitizeSharedFilter({ sounds: null })).toEqual({ sounds: null });
    expect(sanitizeSharedFilter({ sounds: ['voice', 3] })).toBeUndefined();
    expect(sanitizeSharedFilter({ sounds: [] })).toBeUndefined();
  });

  it('omits malformed remote values instead of merging them into UI state', () => {
    expect(sanitizeSharedFilter({
      fileTypes: ['exe'],
      clusters: [1, 2.5],
      minDegree: -1,
      minEdgeWeight: 2,
      edgeKinds: ['unknown'],
      modifiedWithinDays: Number.NaN,
    })).toBeUndefined();
  });
});

describe('applySharedView', () => {
  const delivered: CameraPose[] = [];
  let realSendCameraPose: (pose: CameraPose) => void;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      return setTimeout(() => cb(performance.now()), 0) as unknown as number;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => {
      clearTimeout(id);
    });
    layoutSetDims.mockClear();
    settledListeners.clear();
    layoutTest.postedEpoch = 0;
    layoutTest.settledEpoch = 0;
    delivered.length = 0;
    resetPositionBuffer();
    useGraphStore.getState().reset();
    clearDeferredRemoteCameras();
    realSendCameraPose = useUiStore.getState().sendCameraPose;
    useUiStore.setState({
      dims: 3,
      selectedId: null,
      topicNodesEnabled: false,
      clusterCollapsed: false,
      filter: { ...DEFAULT_FILTER },
      cameraCommand: null,
      sendCameraPose: (pose) => {
        delivered.push(pose);
      },
    });
    useCollabStore.setState({
      session: {
        doc: {
          destroy() {},
          transact(fn: () => void) {
            fn();
          },
        },
        view: {
          toJSON: () => ({}),
          set: vi.fn(),
          delete: vi.fn(),
        },
      } as never,
      followMode: true,
      lastRemoteView: null,
    });
  });

  afterEach(() => {
    clearDeferredRemoteCameras();
    useUiStore.setState({ sendCameraPose: realSendCameraPose });
    useCollabStore.setState({ session: null, followMode: false, lastRemoteView: null });
    resetPositionBuffer();
    useGraphStore.getState().reset();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('does not call layoutSetDims when remote dims match the local value', async () => {
    await applySharedView({
      dims: 3,
      selectedId: null,
      topicNodesEnabled: false,
      clusterCollapsed: false,
      filter: { ...DEFAULT_FILTER },
      camera: { px: 0, py: 0, pz: 40, tx: 0, ty: 0, tz: 0 },
    });
    expect(layoutSetDims).not.toHaveBeenCalled();
  });

  it('calls layoutSetDims once when dims change and waits for layout settle before posing', async () => {
    await applySharedView({
      dims: 2,
      camera: { px: 1, py: 2, pz: 3, tx: 4, ty: 5, tz: 6 },
    });
    expect(layoutSetDims).toHaveBeenCalledTimes(1);
    expect(layoutSetDims).toHaveBeenCalledWith(2);
    expect(useUiStore.getState().dims).toBe(2);
    expect(delivered).toHaveLength(0);

    fireSettled(layoutTest.postedEpoch);
    expect(delivered).toEqual([
      { px: 1, py: 2, pz: 3, tx: 4, ty: 5, tz: 6 },
    ]);
  });

  it('ignores a stale settle that predates the dims change', async () => {
    await applySharedView({
      dims: 2,
      camera: { px: 1, py: 2, pz: 3, tx: 4, ty: 5, tz: 6 },
    });
    expect(delivered).toHaveLength(0);

    fireSettled(0);
    expect(delivered).toHaveLength(0);

    fireSettled(layoutTest.postedEpoch);
    expect(delivered).toEqual([
      { px: 1, py: 2, pz: 3, tx: 4, ty: 5, tz: 6 },
    ]);
  });

  it('waits for the later dims settle when dims toggle again before cooling', async () => {
    await applySharedView({
      dims: 2,
      camera: { px: 1, py: 2, pz: 3, tx: 4, ty: 5, tz: 6 },
    });
    await applySharedView({
      dims: 3,
      camera: { px: 7, py: 8, pz: 9, tx: 10, ty: 11, tz: 12 },
    });
    expect(layoutSetDims).toHaveBeenNthCalledWith(1, 2);
    expect(layoutSetDims).toHaveBeenNthCalledWith(2, 3);
    expect(delivered).toHaveLength(0);

    fireSettled(1);
    expect(delivered).toHaveLength(0);

    fireSettled(2);
    expect(delivered).toEqual([
      { px: 7, py: 8, pz: 9, tx: 10, ty: 11, tz: 12 },
    ]);
  });

  it('does not apply a queued rAF pose while waiting for a dims settle', async () => {
    await applySharedView({
      dims: 3,
      camera: { px: 0, py: 0, pz: 40, tx: 0, ty: 0, tz: 0 },
    });
    await applySharedView({
      dims: 2,
      camera: { px: 1, py: 2, pz: 3, tx: 4, ty: 5, tz: 6 },
    });
    expect(delivered).toHaveLength(0);

    vi.advanceTimersByTime(0);
    expect(delivered).toHaveLength(0);

    fireSettled(layoutTest.postedEpoch);
    expect(delivered).toEqual([
      { px: 1, py: 2, pz: 3, tx: 4, ty: 5, tz: 6 },
    ]);
  });

  it('remaps the remote pose into the local selected-node frame', async () => {
    seedNode('doc', 0, [100, 50, -20]);
    useUiStore.setState({ selectedId: 'doc' });

    await applySharedView({
      dims: 3,
      selectedId: 'doc',
      camera: { px: 10, py: 0, pz: 40, tx: 10, ty: 0, tz: 0 },
      cameraAnchor: { id: 'doc', x: 10, y: 0, z: 0, radius: 2, count: 1 },
    });

    vi.runOnlyPendingTimers();
    expect(delivered).toEqual([
      {
        px: 100,
        py: 50,
        pz: 20,
        tx: 100,
        ty: 50,
        tz: -20,
      },
    ]);
  });

  it('does not remap a selected-id remote pose onto a local centroid when the id is missing', async () => {
    seedNode('a', 0, [0, 0, 0]);
    seedNode('b', 1, [100, 0, 0]);

    await applySharedView({
      dims: 3,
      selectedId: 'missing',
      camera: { px: 0, py: 0, pz: 20, tx: 0, ty: 0, tz: 0 },
      cameraAnchor: { id: 'missing', x: 0, y: 0, z: 0, radius: 1, count: 1 },
    });

    vi.runOnlyPendingTimers();
    expect(delivered).toEqual([
      { px: 0, py: 0, pz: 20, tx: 0, ty: 0, tz: 0 },
    ]);
  });

  it('delivers the settle-wait pose after timeout if layout never settles', async () => {
    await applySharedView({
      dims: 2,
      camera: { px: 1, py: 2, pz: 3, tx: 4, ty: 5, tz: 6 },
    });
    expect(delivered).toHaveLength(0);
    vi.advanceTimersByTime(FOLLOW_SETTLE_WAIT_MS);
    expect(delivered).toEqual([
      { px: 1, py: 2, pz: 3, tx: 4, ty: 5, tz: 6 },
    ]);
  });

  it('remaps again on the real layout settle after the settle-wait timeout', async () => {
    seedNode('doc', 0, [0, 0, 0]);
    await applySharedView({
      dims: 2,
      selectedId: 'doc',
      camera: { px: 10, py: 0, pz: 40, tx: 10, ty: 0, tz: 0 },
      cameraAnchor: { id: 'doc', x: 10, y: 0, z: 0, radius: 2, count: 1 },
    });
    vi.advanceTimersByTime(FOLLOW_SETTLE_WAIT_MS);
    expect(delivered).toEqual([
      { px: 0, py: 0, pz: 40, tx: 0, ty: 0, tz: 0 },
    ]);

    seedNode('doc', 0, [100, 50, -20]);
    fireSettled(layoutTest.postedEpoch);
    expect(delivered.at(-1)).toEqual({
      px: 100,
      py: 50,
      pz: 20,
      tx: 100,
      ty: 50,
      tz: -20,
    });
  });

  it('still waits for layout settle before applying a later pose after timeout', async () => {
    await applySharedView({
      dims: 2,
      camera: { px: 1, py: 2, pz: 3, tx: 4, ty: 5, tz: 6 },
    });
    vi.advanceTimersByTime(FOLLOW_SETTLE_WAIT_MS);
    expect(delivered).toHaveLength(1);

    await applySharedView({
      dims: 2,
      camera: { px: 7, py: 8, pz: 9, tx: 10, ty: 11, tz: 12 },
    });
    vi.advanceTimersByTime(0);
    expect(delivered).toHaveLength(1);

    fireSettled(layoutTest.postedEpoch);
    expect(delivered).toEqual([
      { px: 1, py: 2, pz: 3, tx: 4, ty: 5, tz: 6 },
      { px: 7, py: 8, pz: 9, tx: 10, ty: 11, tz: 12 },
    ]);
  });

  it('does not apply presenter view after follow mode is turned off', async () => {
    await applySharedView({
      dims: 3,
      topicNodesEnabled: true,
      camera: { px: 0, py: 0, pz: 40, tx: 0, ty: 0, tz: 0 },
    });
    vi.runOnlyPendingTimers();
    expect(useUiStore.getState().topicNodesEnabled).toBe(true);
    expect(delivered).toHaveLength(1);

    useCollabStore.getState().setFollowMode(false);
    await applySharedView({
      dims: 2,
      topicNodesEnabled: false,
      filter: { ...DEFAULT_FILTER, minDegree: 4 },
      camera: { px: 1, py: 2, pz: 3, tx: 4, ty: 5, tz: 6 },
    });
    vi.runOnlyPendingTimers();

    expect(useUiStore.getState().dims).toBe(3);
    expect(useUiStore.getState().topicNodesEnabled).toBe(true);
    expect(useUiStore.getState().filter.minDegree).toBe(DEFAULT_FILTER.minDegree);
    expect(layoutSetDims).not.toHaveBeenCalled();
    expect(delivered).toHaveLength(1);
  });

  it('cancels a delayed join pose after deliberate local camera activity', async () => {
    useCollabStore.setState({ followMode: false });
    await applySharedView({
      dims: 2,
      camera: { px: 1, py: 2, pz: 3, tx: 4, ty: 5, tz: 6 },
    });

    noteLocalCameraActivity();
    fireSettled(layoutTest.postedEpoch);
    expect(delivered).toHaveLength(0);
  });

  it('skips a deferred follow pose after follow mode is turned off', async () => {
    await applySharedView({
      dims: 3,
      camera: { px: 0, py: 0, pz: 40, tx: 0, ty: 0, tz: 0 },
    });
    useCollabStore.getState().setFollowMode(false);
    vi.runOnlyPendingTimers();
    expect(delivered).toHaveLength(0);
  });

  it('applies follow selection and camera onto a local node matched by title/hash', async () => {
    const local: DocNode = {
      id: 'local-sla',
      title: 'Enterprise Service Level Agreement',
      path: 'demo/sla-agreement-enterprise.pdf',
      fileType: 'pdf',
      kind: 'document',
      cluster: 0,
      degree: 1,
      status: 'ok',
      keywords: [],
      topics: [],
      entities: [],
      summary: '',
      wordCount: 10,
    };
    useGraphStore.getState().addNodes([local]);
    seedNode('local-sla', 0, [100, 50, -20]);

    await applySharedView({
      dims: 3,
      selectedId: 'host-sla',
      selectedPath: 'demo/sla-agreement-enterprise.pdf',
      selectedTitle: 'Enterprise Service Level Agreement',
      camera: { px: 10, py: 0, pz: 40, tx: 10, ty: 0, tz: 0 },
      cameraAnchor: {
        id: 'host-sla',
        path: 'demo/sla-agreement-enterprise.pdf',
        title: 'Enterprise Service Level Agreement',
        x: 10,
        y: 0,
        z: 0,
        radius: 2,
        count: 1,
      },
    });

    expect(useUiStore.getState().selectedId).toBe('local-sla');
    vi.runOnlyPendingTimers();
    expect(delivered).toEqual([
      {
        px: 100,
        py: 50,
        pz: 20,
        tx: 100,
        ty: 50,
        tz: -20,
      },
    ]);
  });

  it('delivers the settle-wait pose after timeout if layout never settles', async () => {
    await applySharedView({
      dims: 2,
      camera: { px: 1, py: 2, pz: 3, tx: 4, ty: 5, tz: 6 },
    });
    expect(delivered).toHaveLength(0);
    vi.advanceTimersByTime(FOLLOW_SETTLE_WAIT_MS);
    expect(delivered).toEqual([
      { px: 1, py: 2, pz: 3, tx: 4, ty: 5, tz: 6 },
    ]);
  });
});

describe('collectPeers', () => {
  it('excludes the local awareness client from the peer list', () => {
    const states = new Map<number, { displayName: string }>([
      [7, { displayName: 'You' }],
      [9, { displayName: 'Peer' }],
    ]);
    const session = {
      provider: {
        awareness: {
          clientID: 7,
          getStates: () => states,
        },
      },
    };
    expect(collectPeers(session as never)).toEqual({
      '9': { id: '9', displayName: 'Peer', cursor: null, selectedId: null, camera: null },
    });
  });

  it('caps oversized remote peer displayName and falls back on blank names', () => {
    const states = new Map<number, { displayName?: unknown }>([
      [1, { displayName: 'You' }],
      [2, { displayName: 'A'.repeat(500) }],
      [3, { displayName: '   ' }],
      [4, { displayName: 12345 }],
    ]);
    const session = {
      provider: {
        awareness: {
          clientID: 1,
          getStates: () => states,
        },
      },
    };
    const peers = collectPeers(session as never);
    expect(peers['2'].displayName).toBe('A'.repeat(MAX_PEER_DISPLAY_NAME_LENGTH));
    expect(peers['3'].displayName).toBe('Peer');
    expect(peers['4'].displayName).toBe('Peer');
  });
});
