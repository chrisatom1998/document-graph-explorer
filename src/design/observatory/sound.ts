import type { DocNode } from '../../model/types';
import { matchesKeyName, resolveTempoKey } from '../../audio/resolvedTempoKey';
import { clipFacts, clipTags } from '../music/library';

function normalize(text: string) {
  return text.toLowerCase().replaceAll('♯', '#').replaceAll('♭', 'b');
}

export function describe(node: DocNode, reliableOnly = false) {
  const facts = clipFacts(node);
  const tags = clipTags(node, reliableOnly).filter(t => !['Shape', 'Key', 'Tempo'].includes(t.group));
  const instrument = tags.find(t => t.group === 'Sound')?.label ?? tags[0]?.label ?? facts.kind;
  const detail = [facts.shape, instrument].filter(Boolean).join(' · ');
  const bpm = facts.bpm ? `${facts.bpm} BPM` : '—';
  const text = normalize([node.title, node.path, facts.key, bpm, detail, ...tags.map(t => t.label)].filter(Boolean).join(' '));
  return { node, ...facts, tags, instrument, detail, tempo: bpm, text };
}

/** Parse each query once. A key like "C minor" must match the sample's
 * resolved key, even when the path happens to contain the same letters. */
export function soundMatcher(query: string) {
  const keys: string[] = [];
  const rest = normalize(query).replace(/\b([a-g][#b]?)\s*(major|minor|maj|min|m)\b/g, (_, tonic, mode: string) => {
    keys.push(tonic + (mode.startsWith('maj') ? ' major' : ' minor'));
    return ' ';
  });
  const terms = rest.replace(/(\d)bpm/g, '$1 bpm').split(/[\s,·]+/)
    .filter(term => term && !['around', 'at', 'in', 'and', 'with', 'bpm'].includes(term));
  return ({ node, text }: ReturnType<typeof describe>) =>
    keys.every(label => node.fileType === 'audio' && matchesKeyName(resolveTempoKey(node).key, label)) &&
    terms.every(t => text.includes(t) || (t.length > 3 && t.endsWith('s') && text.includes(t.slice(0, -1))));
}

export function artIndex(node: DocNode) {
  const sound = [node.title, ...(node.audio?.confirmedInstruments ?? [])].join(' ');
  if (/hat|snare|pluck|harp/i.test(sound)) return 4;
  if (/drum|kick|percussion/i.test(sound)) return 1;
  if (/bass|sub/i.test(sound)) return 2;
  if (/pad|blue|vocal|voice/i.test(sound)) return 3;
  if (/shaker|key|piano/i.test(sound)) return 0;
  if (/synth|lead/i.test(sound)) return 5;
  return [...node.id].reduce((hash, c) => (hash * 31 + c.charCodeAt(0)) >>> 0, 0) % 6;
}
