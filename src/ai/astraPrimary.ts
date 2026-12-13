/** The vocabulary of the blind mixed-recording comparison in scripts/upload-tags/astra.py. */
export const ASTRA_PRIMARY_LABELS: readonly string[] = [
  'accordion', 'guitar', 'animal sound', 'bass guitar', 'bell', 'bird ambience', 'breath', 'clap',
  'cowbell', 'crash cymbal', 'crowd ambience', 'cymbal', 'drums', 'environmental sound', 'finger snap',
  'foley', 'glockenspiel', 'gong', 'harmonica', 'harp', 'hi-hat', 'kick', 'machine ambience',
  'mallet instrument', 'organ', 'percussion', 'piano', 'rain ambience', 'siren', 'snare', 'spoken phrase',
  'strings', 'tabla', 'tambourine', 'trumpet', 'vinyl scratch', 'vocal laugh', 'vocal scream',
  'vocal shout', 'voice', 'water ambience', 'whisper', 'whoosh', 'wind ambience',
];
export const ASTRA_PRIMARY_RATE = 44100;

/** No match is valid. A partial or malformed answer must leave local tags in place. */
export function validAstraPrimary(value: unknown): value is string[] {
  if (!Array.isArray(value) || value.length > ASTRA_PRIMARY_LABELS.length) return false;
  for (const tag of value) if (typeof tag !== 'string' || !ASTRA_PRIMARY_LABELS.includes(tag)) return false;
  return new Set(value).size === value.length;
}
