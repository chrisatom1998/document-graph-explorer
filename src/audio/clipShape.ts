import type { DocNode } from '../model/types';
import { lastsWholeBars, resolveTempoKey } from './resolvedTempoKey';
import { SHORT_CLIP_MAX_SECONDS } from './shortClipModel';
import { LOOP_MAX_SECONDS, ONE_SHOT_MAX_SECONDS, namedShape } from './clipShapeName';

export type ClipShape = 'loop' | 'one-shot';
export const CLIP_SHAPES: readonly ClipShape[] = ['loop', 'one-shot'];
type ShapeNode = Pick<DocNode, 'path' | 'title' | 'audio' | 'fileType'>;

export { lastsWholeBars };

const cache = new WeakMap<ShapeNode, ClipShape | null>();

/** Loop or one-shot, the first split in sample libraries.
 * - Before analysis (no length yet), the file or folder name decides.
 * - Longer than LOOP_MAX_SECONDS (60 s) is a song or recording: neither, whatever the name says.
 * - Shorter than ONE_SHOT_MAX_SECONDS (2 s) is a one-shot, unless the name says loop and it lasts whole bars at a
 *   tempo the audio backs (resolveTempoKey only keeps a tempo on such a short clip in that case).
 * - In between, the name decides; otherwise a clip that lasts whole bars at a steady tempo is a loop, and a short
 *   clip (up to 2.25 s) that does not is a one-shot. Anything else stays unknown rather than guessed. */
export function clipShape(node: ShapeNode): ClipShape | undefined {
  if (node.fileType !== 'audio') return undefined;
  const hit = cache.get(node);
  if (hit !== undefined) return hit ?? undefined;
  const named = namedShape(node);
  const seconds = node.audio?.durationSeconds ?? 0;
  let shape: ClipShape | undefined;
  // The name needs no analysis, so it also covers clips still being analysed or whose analysis failed. A quick
  // preview can carry a duration of 0 before the length is known; that is not a short clip.
  if (!node.audio || !Number.isFinite(seconds) || seconds <= 0) shape = named;
  else if (seconds > LOOP_MAX_SECONDS) shape = undefined;
  else {
    const { tempo } = resolveTempoKey(node);
    const steady = tempo && tempo.confidence >= 0.5 ? [tempo.bpm, ...(tempo.alternatives ?? [])] : [];
    const wholeBars = steady.some(bpm => lastsWholeBars(seconds, bpm));
    if (seconds < ONE_SHOT_MAX_SECONDS) shape = named === 'loop' && wholeBars ? 'loop' : 'one-shot';
    else if (named) shape = named;
    else if (wholeBars) shape = 'loop';
    else if (seconds <= SHORT_CLIP_MAX_SECONDS) shape = 'one-shot';
  }
  cache.set(node, shape ?? null);
  return shape;
}
