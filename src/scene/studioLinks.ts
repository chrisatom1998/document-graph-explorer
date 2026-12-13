import { Color } from 'three';
import type { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import type { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import type { Edge, EdgeKind } from '../model/types';

// Shared by the 3D Studio lines and their travelling lights. In particular,
// dim reference links stay violet against the indigo background.
export const STUDIO_LINK_TINTS: Record<EdgeKind, Color> = {
  title: new Color('#78e4ff'),
  tempo: new Color('#8b9cff'),
  key: new Color('#c080ff'),
  instrument: new Color('#4ddcbd'),
  sound: new Color('#aabaff'),
  similar: new Color('#e4aaff'),
  version: new Color('#95ffe3'),
  genre: new Color('#b69adc'),
  reference: new Color('#af8aff'),
  semantic: new Color('#72baff'),
  keyword: new Color('#727aff'),
  entity: new Color('#da87ff'),
  topic: new Color('#62f2d1'),
};

export const STUDIO_LINK_ORIGIN = new Color('#abffea');
export const STUDIO_LINK_LIGHT = new Color('#e4e0ff');

// LineSegmentsGeometry indexes three quads: end cap, body, end cap.
// Each additive cap would double-light the next segment and leave a row
// of dots that shimmers while orbiting. Only draw the central quad.
export function drawRibbonBody(geometry: LineSegmentsGeometry): void {
  geometry.setDrawRange(6, 6);
}

/** Reuse the existing depth fade. In the Studio, 0.38 is the brightest
 * ordinary link and focus starts above 0.8. Widen only that brighter band
 * in the same draw call, including the gradual reveal during import. */
export function studioRibbon(base: LineMaterial): LineMaterial {
  const ribbon = base.clone();
  ribbon.linewidth = 1.32;
  ribbon.opacity = 0.62;
  ribbon.fog = false; // a filtered, zero-color link must add no background fog
  ribbon.onBeforeCompile = base.onBeforeCompile;
  ribbon.vertexShader = ribbon.vertexShader.replace(
    'offset *= linewidth;',
    `float intensity = max(vColor.r, max(vColor.g, vColor.b));
     offset *= linewidth * (1.0 + 0.68 * smoothstep(0.4, 0.8, intensity));`,
  );
  return ribbon;
}

/**
 * Dense graphs have a fixed number of GPU slots. Index only the overflow
 * once, then trade the weakest background links for the inspected node's
 * missing links. The store and GPU buffers keep their original identities.
 */
export function studioLinkBatch(ranked: Edge[], cap: number) {
  const links = ranked.slice(0, cap);
  const overflow = new Map<string, Edge[]>();
  function index(id: string, edge: Edge) {
    const bucket = overflow.get(id);
    if (bucket) bucket.push(edge);
    else overflow.set(id, [edge]);
  }
  for (let i = cap; i < ranked.length; i++) {
    const edge = ranked[i];
    index(edge.source, edge);
    if (edge.target !== edge.source) index(edge.target, edge);
  }

  const replaced: number[] = [];
  let previous: string | null = null;
  function focus(id: string | null): boolean {
    if (id === previous) return false;
    previous = id;
    const restored = replaced.length > 0;
    for (const i of replaced) links[i] = ranked[i];
    replaced.length = 0;
    const extras = id && overflow.get(id);
    if (!extras) return restored;
    let slot = links.length - 1;
    for (const edge of extras) {
      while (slot >= 0 && (links[slot].source === id || links[slot].target === id)) slot--;
      if (slot < 0) break;
      replaced.push(slot);
      links[slot--] = edge;
    }
    return restored || replaced.length > 0;
  }
  return { links, focus };
}
