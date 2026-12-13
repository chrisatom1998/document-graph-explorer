import type { DocNode } from '../../model/types';
import { clipFacts, clipTags } from '../music/library';

export function describe(node: DocNode) {
  const facts = clipFacts(node);
  const tags = clipTags(node).filter(t => !['Shape', 'Key', 'Tempo'].includes(t.group));
  const instrument = tags.find(t => t.group === 'Sound')?.label ?? tags[0]?.label ?? facts.kind;
  const detail = [facts.shape, instrument].filter(Boolean).join(' · ');
  const bpm = facts.bpm ? `${facts.bpm} BPM` : '—';
  const text = [node.title, node.path, facts.key, bpm, detail, ...tags.map(t => t.label)].filter(Boolean).join(' ').toLowerCase();
  return { ...facts, tags, instrument, detail, tempo: bpm, text };
}

export function matchSound(text: string, query: string) {
  const terms = query.toLowerCase().replace(/(\d)bpm/g, '$1 bpm').split(/[\s,·]+/)
    .filter(term => term && !['around', 'at', 'in', 'and', 'with', 'bpm'].includes(term));
  return terms.every(t => text.includes(t) || (t.length > 3 && t.endsWith('s') && text.includes(t.slice(0, -1))));
}

export function artIndex(node: DocNode) {
  if (/bass|sub/i.test(node.title)) return 2;
  if (/hat|snare/i.test(node.title)) return 4;
  if (/drum|kick|percussion/i.test(node.title)) return 1;
  if (/shaker|pluck/i.test(node.title)) return 0;
  if (/pad|blue|vocal/i.test(node.title)) return 3;
  if (/key|piano/i.test(node.title)) return 0;
  return [...node.id.slice(0, 12)].reduce((a, b) => a + b.charCodeAt(0), 0) % 6;
}
