import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { moveRow, type Point, type Size } from './mapLayout';
import type { MapView } from './useMapHistory';

interface Drag {
  pointer: number;
  id: string | null; // null pans the whole plane
  start: Point;
  origin: Point;
  row?: { center: number; scroll: number; limit: number };
}

/** Drag in screen pixels, save positions in map coordinates. Pointer movement
 * stays local to the cards until drop, so dragging never re-renders the graph. */
export function useMapDrag(view: MapView, update: (patch: Partial<MapView>) => void,
  size: Size, cards: Map<string, Point>, pan: boolean, list: boolean) {
  const gesture = useRef<Drag | null>(null);
  const moved = useRef(false);
  const [preview, setPreview] = useState<{ id: string | null; point: Point } | null>(null);
  const scrollFrame = useRef(0);
  useEffect(() => () => cancelAnimationFrame(scrollFrame.current), []);

  function move(id: string, point: Point) {
    const positions = new Map(view.positions);
    positions.set(id, point);
    update({ positions });
  }

  function reorder(id: string, index: number) {
    update({ order: moveRow(view.order, [...cards.keys()].slice(1), id, index) });
  }

  function relative(origin: Point, dx: number, dy: number): Point {
    return {
      x: (origin.x + dx / view.scale) / size.width,
      y: (origin.y + dy / view.scale) / size.height,
    };
  }

  function down(e: PointerEvent<HTMLElement>) {
    if (!e.isPrimary || e.button !== 0 || gesture.current) return;
    moved.current = false;
    const target = e.target as Element;
    if (target.closest('button:not(.st-title), .st-link-hit')) return;
    const card = target.closest<HTMLElement>('[data-map-id]');
    // Leave normal touch scrolling available anywhere outside the artwork.
    if (list && (!target.closest('.st-grip') || !card || card.dataset.mapId === view.center)) return;
    const id = pan && !list ? null : card?.dataset.mapId ?? null;
    const origin = id ? cards.get(id) : view.offset;
    if (!origin) return;
    // Artwork and the background are not naturally focusable. Keep Escape
    // inside the map so it cancels this drag instead of clearing selection.
    if (!target.closest('.st-title')) {
      e.preventDefault();
      (card?.querySelector<HTMLButtonElement>('.st-title') ?? e.currentTarget).focus({ preventScroll: true });
    }
    const row = list ? card?.parentElement : null;
    gesture.current = {
      pointer: e.pointerId, id, start: { x: e.clientX, y: e.clientY }, origin,
      row: row ? {
        center: row.offsetTop + row.offsetHeight / 2,
        scroll: e.currentTarget.scrollTop,
        limit: e.currentTarget.scrollHeight - e.currentTarget.clientHeight,
      } : undefined,
    };
    // Capture on the title itself so tapping without a drag is still a click.
    (target.closest('.st-title') ?? card ?? e.currentTarget).setPointerCapture(e.pointerId);
  }

  // Use the middle of the card, regardless of where the cover was grabbed.
  // Near either end of the list, scroll so off-screen rows are reachable.
  function trackRow(plane: HTMLElement, id: string, row: NonNullable<Drag['row']>, dy: number, y: number, finish: boolean) {
    const shift = () => dy + plane.scrollTop - row.scroll;
    if (finish) {
      const center = row.center + shift();
      const rows = [...plane.querySelectorAll<HTMLElement>('.st-branch')];
      const index = rows.findIndex(el => center < el.offsetTop + el.offsetHeight);
      reorder(id, index === -1 ? rows.length - 1 : index);
      return;
    }
    const bounds = plane.getBoundingClientRect();
    const step = y < bounds.top + 36 ? -6 : y > bounds.bottom - 36 ? 6 : 0;
    function slide() {
      const before = plane.scrollTop;
      plane.scrollTop = Math.max(0, Math.min(row.limit, before + step));
      setPreview({ id, point: { x: 0, y: shift() } });
      if (plane.scrollTop !== before) scrollFrame.current = requestAnimationFrame(slide);
    }
    slide();
  }

  function track(e: PointerEvent<HTMLElement>, finish: boolean) {
    const drag = gesture.current;
    if (!drag || e.pointerId !== drag.pointer) return;
    cancelAnimationFrame(scrollFrame.current);
    const { id, start, origin } = drag;
    const dx = e.clientX - start.x, dy = e.clientY - start.y;
    if (finish) {
      gesture.current = null;
      setPreview(null);
    }
    if (!moved.current && Math.hypot(dx, dy) < 5) return;
    moved.current = true;
    if (id && drag.row) return trackRow(e.currentTarget, id, drag.row, dy, e.clientY, finish);
    const point = id ? relative(origin, dx, dy) : { x: origin.x + dx, y: origin.y + dy };
    if (!finish) return setPreview({ id, point });
    if (!id) return update({ offset: point });
    move(id, point);
  }

  function cancel(e?: PointerEvent<HTMLElement>) {
    if (!gesture.current || (e && e.pointerId !== gesture.current.pointer)) return;
    cancelAnimationFrame(scrollFrame.current);
    gesture.current = null;
    moved.current = true;
    setPreview(null);
  }

  function onKeyDown(e: KeyboardEvent<HTMLElement>) {
    if (e.key === 'Escape' && gesture.current) {
      e.stopPropagation();
      cancel();
      return;
    }
    const id = (e.target as Element).closest<HTMLElement>('.st-title')?.closest<HTMLElement>('[data-map-id]')?.dataset.mapId;
    if (!id || e.ctrlKey || e.metaKey || e.altKey) return;
    const origin = cards.get(id);
    const step = e.shiftKey ? 36 : 12;
    const dx = e.key === 'ArrowRight' ? step : e.key === 'ArrowLeft' ? -step : 0;
    const dy = e.key === 'ArrowDown' ? step : e.key === 'ArrowUp' ? -step : 0;
    if (!origin || (!dx && !dy)) return;
    e.preventDefault();
    e.stopPropagation();
    if (list) {
      if (dy && id !== view.center) reorder(id, [...cards.keys()].indexOf(id) - 1 + Math.sign(dy));
    } else move(id, relative(origin, dx, dy));
  }

  return {
    preview,
    events: {
      onPointerDown: down,
      onPointerMove: (e: PointerEvent<HTMLElement>) => track(e, false),
      onPointerUp: (e: PointerEvent<HTMLElement>) => track(e, true),
      onPointerCancel: cancel, onLostPointerCapture: cancel, onKeyDown,
      onClickCapture: (e: React.MouseEvent<HTMLElement>) => {
        if (moved.current && e.detail) { e.preventDefault(); e.stopPropagation(); }
      },
    },
  };
}
