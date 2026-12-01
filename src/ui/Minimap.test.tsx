// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MINIMAP_MIN_NODES } from '../config';
import type { DocNode } from '../model/types';
import { useGraphStore } from '../store/graphStore';
import { useUiStore } from '../store/uiStore';
import { positionBuffer, resetPositionBuffer, slotOfId } from '../scene/positionBuffer';
import { cameraPose } from '../scene/cameraPose';
import Minimap from './Minimap';

function makeMockCtx() {
  return {
    setTransform: vi.fn(),
    scale: vi.fn(),
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    closePath: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    drawImage: vi.fn(),
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    globalAlpha: 1,
  } as unknown as CanvasRenderingContext2D;
}

function seedNodes(count: number): DocNode[] {
  const nodes: DocNode[] = [];
  const arr = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const id = `n-${i}`;
    nodes.push({
      id,
      kind: 'document',
      title: `Doc ${i}`,
      fileType: 'txt',
      topics: [],
      entities: [],
      keywords: [],
      wordCount: 10,
      cluster: i % 3,
      degree: 1,
      status: 'ok',
    });
    slotOfId.set(id, i);
    arr[i * 3] = (i - count / 2) * 2;
    arr[i * 3 + 1] = (i % 5) * 3;
    arr[i * 3 + 2] = 0;
  }
  positionBuffer.array = arr;
  positionBuffer.count = count;
  positionBuffer.version = 1;
  return nodes;
}

describe('Minimap idle redraw & dirty checking', () => {
  let mainCtx: CanvasRenderingContext2D;
  let sceneCtx: CanvasRenderingContext2D;
  let getContextSpy: ReturnType<typeof vi.spyOn>;
  let rafQueue: Array<{ id: number; cb: FrameRequestCallback }>;
  let nextRafId: number;
  let hiddenValue: boolean;

  const flushFrame = (now: number) => {
    const pending = rafQueue.splice(0, rafQueue.length);
    for (const entry of pending) entry.cb(now);
  };

  beforeEach(() => {
    resetPositionBuffer();
    useGraphStore.getState().reset();
    useUiStore.setState({
      dims: 2,
      selectedId: null,
      flatEdgeDetail: 'balanced',
      clusterCollapsed: false,
      topicNodesEnabled: true,
      filter: { ...useUiStore.getState().filter, minEdgeWeight: 0 },
    });
    Object.assign(cameraPose, {
      px: 0,
      py: 0,
      pz: 50,
      tx: 0,
      ty: 0,
      tz: 0,
      fov: 50,
      aspect: 1.5,
    });

    mainCtx = makeMockCtx();
    sceneCtx = makeMockCtx();
    let ctxCalls = 0;
    getContextSpy = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockImplementation(() => {
        ctxCalls++;
        return ctxCalls === 1 ? mainCtx : sceneCtx;
      });

    rafQueue = [];
    nextRafId = 1;
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      const id = nextRafId++;
      rafQueue.push({ id, cb });
      return id;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      rafQueue = rafQueue.filter((item) => item.id !== id);
    });

    hiddenValue = false;
    Object.defineProperty(document, 'hidden', {
      configurable: true,
      get: () => hiddenValue,
    });
  });

  afterEach(() => {
    cleanup();
    getContextSpy.mockRestore();
    vi.restoreAllMocks();
    resetPositionBuffer();
    useGraphStore.getState().reset();
  });

  it('draws once on mount and performs zero redraws during idle ticks', () => {
    const nodes = seedNodes(MINIMAP_MIN_NODES);
    useGraphStore.getState().addNodes(nodes);

    render(<Minimap />);
    flushFrame(0);

    expect(sceneCtx.clearRect).toHaveBeenCalledTimes(1);
    expect(mainCtx.drawImage).toHaveBeenCalledTimes(1);

    // Advance well past SCENE_MS (100ms) repeatedly with nothing changed.
    flushFrame(150);
    flushFrame(300);
    flushFrame(600);
    flushFrame(1200);

    expect(sceneCtx.clearRect).toHaveBeenCalledTimes(1);
    expect(mainCtx.drawImage).toHaveBeenCalledTimes(1);
  });

  it('re-composites only the indicator on camera movement without redrawing the graph scene', () => {
    const nodes = seedNodes(MINIMAP_MIN_NODES);
    useGraphStore.getState().addNodes(nodes);

    render(<Minimap />);
    flushFrame(0);
    expect(sceneCtx.clearRect).toHaveBeenCalledTimes(1);
    expect(mainCtx.drawImage).toHaveBeenCalledTimes(1);

    cameraPose.px = 12;
    flushFrame(200);

    expect(sceneCtx.clearRect).toHaveBeenCalledTimes(1);
    expect(mainCtx.drawImage).toHaveBeenCalledTimes(2);
  });

  it('redraws scene on selection change and throttled positionBuffer.version updates', () => {
    const nodes = seedNodes(MINIMAP_MIN_NODES);
    useGraphStore.getState().addNodes(nodes);

    render(<Minimap />);
    flushFrame(0);
    expect(sceneCtx.clearRect).toHaveBeenCalledTimes(1);

    // Selection change redraws immediately.
    useUiStore.setState({ selectedId: 'n-0' });
    flushFrame(16);
    expect(sceneCtx.clearRect).toHaveBeenCalledTimes(2);

    // Position update within SCENE_MS is throttled until 100ms has elapsed.
    positionBuffer.version += 1;
    flushFrame(50);
    expect(sceneCtx.clearRect).toHaveBeenCalledTimes(2);

    flushFrame(120);
    expect(sceneCtx.clearRect).toHaveBeenCalledTimes(3);
  });

  it('pauses work completely while document.hidden is true and resumes on visibilitychange', () => {
    const nodes = seedNodes(MINIMAP_MIN_NODES);
    useGraphStore.getState().addNodes(nodes);

    render(<Minimap />);
    flushFrame(0);
    expect(sceneCtx.clearRect).toHaveBeenCalledTimes(1);

    hiddenValue = true;
    document.dispatchEvent(new Event('visibilitychange'));
    expect(rafQueue).toHaveLength(0);

    // Mutate state while hidden — nothing should draw.
    useUiStore.setState({ selectedId: 'n-1' });
    flushFrame(500);
    expect(sceneCtx.clearRect).toHaveBeenCalledTimes(1);

    // Resume on visibilitychange.
    hiddenValue = false;
    document.dispatchEvent(new Event('visibilitychange'));
    expect(rafQueue.length).toBeGreaterThan(0);
    flushFrame(600);
    expect(sceneCtx.clearRect).toHaveBeenCalledTimes(2);
  });
});
