import type { Edge, EdgeKind } from '../../model/types';

export interface Point { x: number; y: number }
export interface Size { width: number; height: number }
export type Card = Point & Size;

export const MAX_BRANCHES = 6;

/** The primary reason is the strongest visible link. Break ties consistently,
 * preferring a possible version to a simple name match. */
export function rankedLinks(edges: Edge[]) {
  const byKind = new Map<EdgeKind, Edge>();
  for (const edge of edges) {
    const old = byKind.get(edge.kind);
    if (!old || edge.weight > old.weight || (edge.weight === old.weight && edge.id < old.id)) byKind.set(edge.kind, edge);
  }
  return [...byKind.values()].sort((a, b) => b.weight - a.weight ||
    Number(b.kind === 'version') - Number(a.kind === 'version') || a.kind.localeCompare(b.kind));
}

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(v, max));

/** Normalized positions keep an arrangement usable when the viewport changes. */
function slot(i: number, count: number): Point {
  if (i < 0) return { x: count === 1 ? .63 : .5, y: count ? .5 : .42 };
  if (count === 1) return { x: .23, y: .5 };
  const right = i % 2 !== 0;
  const rows = Math.floor((count + (right ? 0 : 1)) / 2);
  const y = rows === 1 ? (count === 2 ? (right ? .65 : .35) : .5)
    : rows === 2 ? [.26, .74][Math.floor(i / 2)] : [.17, .83, .5][Math.floor(i / 2)];
  const left = i >= 4 ? .13 : .16;
  return { x: right ? 1 - left : left, y };
}

export function placeCard(size: Size, index: number, count: number, position?: Point): Card {
  const main = index < 0;
  const width = main ? clamp(size.width * .34, 236, 462) : clamp(size.width * .225, 182, 278);
  // Give three rows room on short landscape screens.
  const rows = Math.max(1, Math.ceil(count / 2));
  const height = main ? 136 : clamp((size.height - 8) / rows - 8, 64, 106);
  const { x, y } = position ?? slot(index, count);
  return {
    width, height,
    x: clamp((!position && !main && size.width < 920 && count > 1
      ? (index % 2 === 0 ? .15 : .85) : x) * size.width, width / 2 + 8, size.width - width / 2 - 8),
    y: clamp(y * size.height, height / 2 + 8, size.height - height / 2 - 8),
  };
}

/** Connect the facing sides of two cards. A vertical drag can change which
 * side the cable leaves, without drawing a line over the title or controls. */
export function cable(a: Card, b: Card) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const gapX = Math.abs(dx) - (a.width + b.width) / 2;
  const gapY = Math.abs(dy) - (a.height + b.height) / 2;
  const horizontal = gapX >= 36 || gapX >= gapY;
  const start = horizontal
    ? { x: a.x + Math.sign(dx) * a.width / 2, y: a.y + clamp(dy * .24, -42, 42) }
    : { x: a.x + clamp(dx * .36, -80, 80), y: a.y + Math.sign(dy) * a.height / 2 };
  const end = horizontal
    ? { x: b.x - Math.sign(dx) * b.width / 2, y: b.y }
    : { x: b.x, y: b.y - Math.sign(dy) * b.height / 2 };
  const x = (start.x + end.x) / 2, y = (start.y + end.y) / 2;
  const bend = horizontal ? `${x} ${start.y} ${x} ${end.y}` : `${start.x} ${y} ${end.x} ${y}`;
  return { start, end, d: `M ${start.x} ${start.y} C ${bend} ${end.x} ${end.y}` };
}

/** Reorder the visible rows without dropping hidden rows when a filter is on. */
export function moveRow(saved: string[], visible: string[], id: string, index: number): string[] {
  const rows = visible.filter(key => key !== id);
  rows.splice(Math.max(0, index), 0, id);
  const all = new Set([...saved, ...visible]);
  let i = 0;
  return [...all].map(key => visible.includes(key) ? rows[i++] : key);
}
