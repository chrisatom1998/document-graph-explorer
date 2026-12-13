import { Color } from 'three';
import { clusterColor } from './palette';

// Alternate cool and warm hues so adjacent communities remain distinct on
// the indigo canvas. Keep the same swatches in the legend, filters and map.
const swatches = [
  '#a77aff', '#48edc4', '#59acff', '#ffb362', '#f077ce', '#8ce4ff',
  '#827eff', '#cced87', '#ff8698', '#48c5bb', '#dca8ff', '#ffda8a',
].map(hex => new Color(hex));
const ice = new Color('#c4c9ff');
const extended = new Map<number, Color>();

/** Shared, read-only linear colors for 3D rendering. */
export function studioClusterColor(cluster: number): Color {
  if (cluster < 0) return ice;
  if (cluster < swatches.length) return swatches[cluster];
  // Large collections retain the original golden-angle separation rather
  // than recycling the first twelve colors.
  let color = extended.get(cluster);
  if (!color) {
    color = clusterColor(cluster).clone().lerp(ice, 0.14);
    extended.set(cluster, color);
  }
  return color;
}

export function studioHexFor(cluster: number): string {
  return '#' + studioClusterColor(cluster).getHexString();
}
