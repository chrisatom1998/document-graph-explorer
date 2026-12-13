import type { DocNode } from '../model/types';
import { DJ_CATALOG } from './djTags';
import { nodeSoundTagsWithOrigin } from './soundFilterTags';

/** The four parts DJ stem players (Rekordbox, Serato) and mix sessions split a track into. */
export type StemRole = 'drums' | 'bass' | 'vocals' | 'melody';
export const STEM_ROLES: readonly StemRole[] = ['drums', 'bass', 'vocals', 'melody'];

const DRUMS = ['drums', 'percussion', 'hand percussion', 'tabla', 'djembe', 'cajon', 'triangle', 'gong',
  'bass drum', 'cymbal', 'cymbals', 'drum', 'drum kit', 'drum machine', 'hi-hat', 'jingle bell', 'maraca', 'rattle (instrument)',
  'snare drum', 'tambourine', 'timpani', 'wood block'];
// acid synth carries the merged acid bass label, and a 303 line usually sits in the bass part.
const BASS = ['bass', 'bass guitar', 'double bass', 'synth bass', 'bass hit', 'acid synth'];
const VOCALS = ['voice', 'breath', 'vocal breath'];
const MELODY = ['synthesizer', 'guitar', 'piano', 'electric piano', 'acoustic guitar', 'electric guitar', 'strings',
  'violin / fiddle', 'violin', 'cello', 'viola', 'trumpet', 'saxophone', 'flute', 'clarinet', 'organ', 'bell', 'mallet instrument',
  'harp', 'trombone', 'horn', 'tuba', 'oboe', 'bassoon', 'harmonica', 'accordion', 'banjo', 'ukulele', 'sitar', 'mandolin',
  'steel guitar', 'xylophone', 'marimba', 'vibraphone', 'steel drum', 'glockenspiel', 'kalimba', 'whistle', 'tuned percussion',
  'jaw harp', 'atmospheric pad', 'bagpipes', 'bowed string instrument', 'brass instrument', 'chime', 'didgeridoo',
  'electronic organ', 'french horn', 'hammond organ', 'harpsichord', 'keyboard (musical)', 'mallet percussion',
  'mallet_percussion', 'marimba / xylophone', 'plucked string instrument', 'shofar', 'steel guitar / slide guitar', 'steelpan', 'string section',
  'theremin', 'tubular bells', 'wind instrument / woodwind instrument', 'zither'];

/** Sound label to stem. Whole tag families map by family (every drum hit and pattern is drums, every bass tag is bass,
 * every vocal or voice-sourced tag is vocals, every synth tag but synth bass and acid synth is melody); effects, textures, ambiences and character
 * words belong to no stem. */
const ROLE = new Map<string, StemRole>();
for (const c of DJ_CATALOG) {
  const role: StemRole | undefined = c.family === 'drum-hit' || c.family === 'drum-pattern' ? 'drums'
    : c.family === 'bass' ? 'bass' : c.family === 'vocal' || c.source === 'voice' ? 'vocals'
    : c.family === 'synth' ? 'melody' : undefined;
  if (role) ROLE.set(c.label, role);
}
for (const [labels, role] of [[DRUMS, 'drums'], [BASS, 'bass'], [VOCALS, 'vocals'], [MELODY, 'melody']] as const) {
  for (const label of labels) ROLE.set(label, role);
}

export const stemRoleOf = (label: string): StemRole | undefined => ROLE.get(label);

const cache = new WeakMap<ReturnType<typeof nodeSoundTagsWithOrigin>, { roles: StemRole[]; fromName: boolean }>();

/** The stems the clip covers, in stem order, and whether they came from the name. A full mix can cover all four; a
 * riser covers none. What the audio models found (or you confirmed) decides the Part. File-name tags are hints: they
 * only give a Part when the audio found none, and are then marked as coming from the name. They can never add to or
 * flip an audio Part — the live bug hunt's spoken "hello" renamed "..._kick_drum_808_hihat..." went Vocals -> Drums. */
export function nodeStemRolesWithOrigin(node: DocNode, reliableOnly = false): { roles: StemRole[]; fromName: boolean } {
  const tags = nodeSoundTagsWithOrigin(node, reliableOnly);
  const hit = cache.get(tags);
  if (hit) return hit;
  const ordered = (labels: string[]) => { const found = new Set(labels.map(stemRoleOf)); return STEM_ROLES.filter(role => found.has(role)); };
  const heard = ordered(tags.filter(s => !s.fromName).map(s => s.label));
  const result = heard.length ? { roles: heard, fromName: false } : { roles: ordered(tags.map(s => s.label)), fromName: true };
  if (!result.roles.length) result.fromName = false;
  cache.set(tags, result);
  return result;
}

/** The stems a clip covers, in stem order (see nodeStemRolesWithOrigin). */
export function nodeStemRoles(node: DocNode, reliableOnly = false): StemRole[] {
  return nodeStemRolesWithOrigin(node, reliableOnly).roles;
}
