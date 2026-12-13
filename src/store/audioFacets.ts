import type { GraphFilter } from './uiStore';

type AudioFacets = Partial<Pick<GraphFilter, 'bpmRange' | 'musicKey' | 'style' | 'sounds' | 'reliableSounds' | 'clipShape' | 'stem'>>;

// Allow all picker labels, native instruments and earlier spellings in one view.
// Keep the bound independent of the catalog so restoring a view stays lightweight.
const MAX_SOUND_PICKS = 512;

/**
 * Validates the audio facets from an untrusted source (saved views, collab
 * snapshots). Only keys that are present and valid are returned, so callers
 * can tell "absent" from "explicitly cleared" (null).
 */
export function sanitizeAudioFacets(source: Record<string, unknown>): AudioFacets {
  const out: AudioFacets = {};
  if (Object.hasOwn(source, 'bpmRange')) {
    const r = source.bpmRange;
    if (r === null) out.bpmRange = null;
    else if (Array.isArray(r) && r.length === 2 && r.every(v => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1000) && r[0] <= r[1]) out.bpmRange = [r[0], r[1]];
  }
  for (const key of ['musicKey', 'style'] as const) {
    if (!Object.hasOwn(source, key)) continue;
    const v = source[key];
    if (v === null) out[key] = null;
    else if (typeof v === 'string' && v.length > 0 && v.length <= 64) out[key] = v;
  }
  if (Object.hasOwn(source, 'reliableSounds') && typeof source.reliableSounds === 'boolean') out.reliableSounds = source.reliableSounds;
  if (Object.hasOwn(source, 'sounds')) {
    const v = source.sounds;
    if (v === null) out.sounds = null;
    else if (Array.isArray(v) && v.length > 0 && v.length <= MAX_SOUND_PICKS
      && v.every(x => typeof x === 'string' && x.length > 0 && x.length <= 64)) out.sounds = [...new Set(v as string[])];
  }
  if (Object.hasOwn(source, 'clipShape')) {
    const v = source.clipShape;
    if (v === null) out.clipShape = null;
    else if (v === 'loop' || v === 'one-shot') out.clipShape = v;
  }
  if (Object.hasOwn(source, 'stem')) {
    const v = source.stem;
    if (v === null) out.stem = null;
    else if (v === 'drums' || v === 'bass' || v === 'vocals' || v === 'melody') out.stem = v;
  }
  return out;
}
