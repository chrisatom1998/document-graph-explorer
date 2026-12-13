import { expect, it } from 'vitest';
import type { Edge } from '../../model/types';
import { cable, MAX_BRANCHES, moveRow, placeCard, rankedLinks } from './mapLayout';

it('assigns one color per connection using the strongest visible kind, independent of input order', () => {
  const edge = (id: string, kind: Edge['kind'], weight: number): Edge =>
    ({ id, kind, weight, source: 'a', target: 'b', evidence: [] });
  const edges = [edge('tempo-1', 'tempo', .3), edge('title', 'title', .9), edge('tempo-2', 'tempo', .7),
    edge('version', 'version', .9), edge('tempo-3', 'tempo', .7)];
  const expected = ['version', 'title', 'tempo-2'];
  expect(rankedLinks(edges).map(e => e.id)).toEqual(expected);
  expect(rankedLinks(edges.reverse()).map(e => e.id)).toEqual(expected);
});

it('keeps the initial cards on the map without overlaps, even in compact landscape', () => {
  for (const size of [{ width: 679, height: 224 }, { width: 918, height: 345 }, { width: 1198, height: 515 }]) {
    for (let count = 0; count <= MAX_BRANCHES; count++) {
      const cards = Array.from({ length: count + 1 }, (_, i) => placeCard(size, i - 1, count));
      cards.forEach((card, i) => {
        expect(Math.min(card.x, size.width - card.x)).toBeGreaterThanOrEqual(card.width / 2);
        expect(Math.min(card.y, size.height - card.y)).toBeGreaterThanOrEqual(card.height / 2);
        for (const other of cards.slice(0, i)) {
          const dx = Math.abs(card.x - other.x) - (card.width + other.width) / 2;
          const dy = Math.abs(card.y - other.y) - (card.height + other.height) / 2;
          expect(Math.max(dx, dy)).toBeGreaterThan(0);
        }
      });
    }
  }
});

it('keeps dragged cards reachable after resizing and attaches the lines to the facing sides', () => {
  const size = { width: 1200, height: 640 };
  const hub = placeCard(size, -1, 2);
  const right = placeCard(size, 0, 2, { x: 2, y: .5 });
  const above = placeCard(size, 1, 2, { x: .5, y: -.7 });
  expect(right.x + right.width / 2).toBeLessThan(size.width);
  expect(above.y - above.height / 2).toBeGreaterThan(0);
  expect(cable(hub, right).start.x).toBe(hub.x + hub.width / 2);
  expect(cable(hub, right).end.x).toBe(right.x - right.width / 2);
  expect(cable(hub, above).start.y).toBe(hub.y - hub.height / 2);
  expect(cable(hub, above).end.y).toBe(above.y + above.height / 2);
  expect(placeCard({ ...size, width: 800 }, 0, 2, { x: .4, y: .7 }).x).toBe(320);
});

it('can move a mobile card repeatedly without losing the position of hidden sounds', () => {
  const first = moveRow([], ['a', 'b', 'c', 'd'], 'a', 1);
  expect(first).toEqual(['b', 'a', 'c', 'd']);
  const second = moveRow(first, ['b', 'a', 'c', 'd'], 'a', 2);
  expect(second).toEqual(['b', 'c', 'a', 'd']);
  expect(moveRow(second, ['b', 'a', 'd'], 'd', 0)).toEqual(['d', 'c', 'b', 'a']);
});
