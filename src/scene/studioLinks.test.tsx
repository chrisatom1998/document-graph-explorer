// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { ObservatoryContext } from '../design/designMode';
import type { Edge } from '../model/types';
import { useGraphStore } from '../store/graphStore';
import { DEFAULT_FILTER, useUiStore } from '../store/uiStore';
import { EDGE_SEGMENTS } from './edgeCurve';
import Edges from './Edges';
import { positionBuffer, slotOfId } from './positionBuffer';
import { drawRibbonBody, studioLinkBatch, studioRibbon } from './studioLinks';

const frame = vi.hoisted(() => ({ tick: () => {} }));
vi.mock('@react-three/fiber', () => ({
  useFrame: (cb: () => void) => { frame.tick = cb; },
  useThree: (select: (s: unknown) => unknown) => select({
    size: { width: 800, height: 600 }, raycaster: { params: { Line: {} } },
  }),
}));
vi.mock('../util/motion', () => ({ prefersReducedMotion: () => true }));

function link(source: string, target: string, kind: Edge['kind'] = 'reference'): Edge {
  return { id: source + target, source, target, kind, weight: 1, evidence: [] };
}

describe('3D Studio links', () => {
  beforeEach(() => {
    for (const [i, id] of ['a', 'b', 'c', 'd'].entries()) slotOfId.set(id, i);
    positionBuffer.count = 4;
    positionBuffer.array = new Float32Array([1, 1, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    useGraphStore.setState({ edges: [link('a', 'b'), link('c', 'd', 'semantic')] });
    useUiStore.setState({
      dims: 3, qualityTier: 0, hoveredId: null, selectedId: null, filter: { ...DEFAULT_FILTER },
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    slotOfId.clear();
  });

  it('draws only the central quad of the installed Three.js ribbon and preserves the base shader', () => {
    const geometry = new LineSegmentsGeometry();
    drawRibbonBody(geometry);
    const { start, count } = geometry.drawRange;
    const indices = geometry.index!.array.slice(start, start + count);
    expect(indices).toHaveLength(6);
    expect([...indices].map(i => geometry.attributes.uv.getY(i))).toEqual([1, -1, 1, -1, -1, 1]);
    const classic = new LineMaterial({ vertexColors: true, linewidth: 1.4, opacity: 0.25 });
    const studio = studioRibbon(classic);
    expect(studio.vertexShader).toContain('smoothstep(0.4, 0.8, intensity)');
    expect(studio.vertexColors).toBe(true);
    expect(classic.vertexShader).toContain('offset *= linewidth;');
    expect(classic.opacity).toBe(0.25);
    expect(classic.linewidth).toBe(1.4);
    geometry.dispose();
    classic.dispose();
    studio.dispose();
  });

  it('moves the mint endpoint on hover and leaves filtered links dark without rebuilding the batch', () => {
    const buffers = vi.spyOn(LineSegmentsGeometry.prototype, 'setColors');
    render(<ObservatoryContext.Provider value><Edges /></ObservatoryContext.Provider>);
    frame.tick();
    const colors = buffers.mock.calls[0][0] as Float32Array;
    const stride = EDGE_SEGMENTS * 6;
    const end = stride - 3;
    expect(colors[2]).toBeGreaterThan(colors[0]);
    expect(colors[1]).toBeLessThan(colors[stride + 1]);
    const idleBlue = colors[stride + 2];

    act(() => useUiStore.setState({ selectedId: 'b' }));
    frame.tick();
    expect(colors[end + 1]).toBeGreaterThan(0.8);
    expect(colors[1]).toBeLessThan(colors[end + 1]);
    expect(colors[stride + 2]).toBeGreaterThan(0);
    expect(colors[stride + 2]).toBeLessThan(idleBlue);
    act(() => useUiStore.setState({ hoveredId: 'a' }));
    frame.tick();
    expect(colors[1]).toBeGreaterThan(colors[end + 1]);

    act(() => useUiStore.setState({ filter: { ...DEFAULT_FILTER, edgeKinds: ['semantic'] } }));
    frame.tick();
    expect(colors.subarray(0, stride).every(c => c === 0)).toBe(true);
    expect(buffers).toHaveBeenCalledTimes(1);
  });

  it('keeps warm classic references and identical 2D colors in both workspaces', () => {
    const buffers = vi.spyOn(LineSegmentsGeometry.prototype, 'setColors');
    const view = render(<ObservatoryContext.Provider value={false}><Edges /></ObservatoryContext.Provider>);
    frame.tick();
    const classic = buffers.mock.calls[0][0] as Float32Array;
    expect(classic[0]).toBeGreaterThan(classic[2]);
    act(() => useUiStore.setState({ dims: 2 }));
    frame.tick();
    const flat = (buffers.mock.calls.at(-1)![0] as Float32Array).slice();
    view.rerender(<ObservatoryContext.Provider value><Edges /></ObservatoryContext.Provider>);
    frame.tick();
    expect(buffers.mock.calls.at(-1)![0]).toEqual(flat);
  });

  it('preserves the fixed budget, strongest incident links and original order across dense graph hover', () => {
    const ranked = Array.from({ length: 4097 }, (_, i) => link(String(i), String(i + 1)));
    const batch = studioLinkBatch(ranked, 1200);
    const slots = batch.links;
    expect(batch.focus('4096')).toBe(true);
    expect(batch.links).toBe(slots);
    expect(slots).toHaveLength(1200);
    expect(slots).toContain(ranked[4095]);
    expect(slots).toContain(ranked[4096]);
    expect(batch.focus('4096')).toBe(false);
    expect(batch.focus('1200')).toBe(true);
    expect(slots).toContain(ranked[1199]);
    expect(slots).toContain(ranked[1200]);
    expect(new Set(slots).size).toBe(1200);
    expect(batch.focus(null)).toBe(true);
    expect(slots).toEqual(ranked.slice(0, 1200));
  });

  it('updates the curve as well as its color when a weaker link replaces a background link', () => {
    const background = Array.from({ length: 1801 }, (_, i) => link('a', 'node-' + i));
    const weak = { ...link('c', 'd', 'semantic'), weight: 0.1 };
    useGraphStore.setState({ edges: [...background, weak] });
    const positions = vi.spyOn(LineSegmentsGeometry.prototype, 'setPositions');
    const colors = vi.spyOn(LineSegmentsGeometry.prototype, 'setColors');
    render(<ObservatoryContext.Provider value><Edges /></ObservatoryContext.Provider>);
    frame.tick();
    const buffer = positions.mock.calls[0][0] as Float32Array;
    const slot = buffer.length - EDGE_SEGMENTS * 6;
    expect(buffer[slot]).toBe(0);
    act(() => useUiStore.setState({ hoveredId: 'c' }));
    frame.tick();
    expect(positions).toHaveBeenCalledTimes(1);
    expect(buffer[slot]).toBe(5);
    expect(colors.mock.calls[0][0][slot + 1]).toBeGreaterThan(0.8);

    // Only the weak edge matches. The other 1,801 links must not fill
    // the display budget before the kind filter has been applied.
    act(() => useUiStore.setState({
      hoveredId: null, filter: { ...DEFAULT_FILTER, edgeKinds: ['semantic'] },
    }));
    frame.tick();
    expect(positions.mock.calls.at(-1)![0]).toHaveLength(EDGE_SEGMENTS * 6);
    expect(positions.mock.calls.at(-1)![0][0]).toBe(5);
  });
});
