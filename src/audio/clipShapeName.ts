import type { DocNode } from '../model/types';

const clean = (name: string) => name.replace(/[_()[\]{}-]+/g, ' ').replace(/\s+/g, ' ').trim();
const ONE_SHOT_WORD = /\b(?:one ?shots?|1 ?shots?)\b/i;
const LOOP_WORD = /\bloops?\b/i;

/** Shorter than this is a single hit, word or note: no tempo can be read from it, and it is never a loop unless its
 * name says loop and it lasts whole bars at that tempo (live bug hunt: a 1.5 s 808 cowbell and a 1.7 s spoken
 * "hello" showed as 83 and 142 BPM loops; 0.3–1.7 s hits got 92–157 BPM). */
export const ONE_SHOT_MAX_SECONDS = 2;
/** Longer than this is a song or a recording, not a loop (the same line name tags use for songs). A 1:45 full track
 * showed as a Loop in the bug hunt. 32 bars at 120 BPM is 64 s; long sample loops are 8–16 bars. */
export const LOOP_MAX_SECONDS = 60;

/** "loop" or "one-shot" from the file name, then the nearest folder that says. */
export function namedShape(node: Pick<DocNode, 'path' | 'title'>): 'loop' | 'one-shot' | undefined {
  const parts = (node.path || node.title).replaceAll('\\', '/').split('/').filter(Boolean);
  const file = (parts.pop() ?? '').replace(/\.[a-z0-9]{1,8}$/i, '');
  for (const name of [file, ...parts.reverse()]) {
    const text = clean(name);
    if (ONE_SHOT_WORD.test(text)) return 'one-shot';
    if (LOOP_WORD.test(text)) return 'loop';
  }
  return undefined;
}
