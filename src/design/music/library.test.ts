import { describe, expect, it } from 'vitest';
import type { DocNode, Edge } from '../../model/types';
import type { MusicAnalysis } from '../../audio/musicTypes';
import { clipFacts, clipTags, clock, libraryLabels, neighborsOf, rowDetail, shelvesFor } from './library';

const clip = (path: string, durationSeconds: number, cluster = 0): DocNode => ({
  id: path, kind: 'document', title: path.split('/').pop()!.replace('.wav', ''), path, fileType: 'audio', topics: [], entities: [], keywords: [], wordCount: 0, cluster, degree: 0, status: 'ok',
  audio: { version: 2, durationSeconds, analyzedSeconds: durationSeconds, instruments: [], notes: [] } as MusicAnalysis,
});
const edge = (source: string, target: string, kind: Edge['kind'], weight: number): Edge => ({ id: `${source}->${target}:${kind}`, source, target, kind, weight, evidence: ['test'] });

// The audio's key estimate agrees with the "Am" in the name, so the name's key is used.
const pad = (n => ({ ...n, audio: { ...n.audio!, key: { tonic: 9, mode: 'minor' as const, strength: 0.8 } } }))(clip('demo/pad-loop-Am-100.wav', 2.4));
const bass = clip('demo/bass-loop-A-120.wav', 2);
const shaker = clip('demo/shaker-loop-120.wav', 2);
const kick = clip('demo/kick-one-shot.wav', 0.4);
const docs = [pad, bass, shaker, kick];
const index = Object.fromEntries(docs.map((d, i) => [d.id, i]));

describe('music design library helpers', () => {
  it('reads key, tempo and shape from the file name like the inspector does', () => {
    expect(clipFacts(pad)).toMatchObject({ bpm: 100, key: 'A minor', shape: 'Loop', kind: 'Sample' });
    expect(clipFacts(kick).shape).toBe('One-shot');
    // A name key the audio does not agree with is dropped: the clip shows no key rather than the name's.
    expect(clipFacts(clip('demo/pad-loop-Am-100.wav', 2.4)).key).toBeFalsy();
  });
  it('does not show a temporary zero duration as the length of a clip', () => {
    expect(clipFacts(clip('still-loading.wav', 0)).seconds).toBeNull();
    expect(clipFacts(clip('short-hit.wav', .12)).seconds).toBe(.12);
  });
  it('lists every tag category, key and tempo first, without duplicates', () => {
    const tags = clipTags(pad);
    expect(tags.slice(0, 3)).toEqual([
      { group: 'Key', label: 'A minor', fromName: true },
      { group: 'Tempo', label: '100 BPM', fromName: true },
      { group: 'Shape', label: 'Loop' },
    ]);
    expect(new Set(tags.map(t => `${t.group}:${t.label}`)).size).toBe(tags.length);
  });
  it('orders neighbours by their strongest link and names each reason once', () => {
    const edges = [edge(bass.id, shaker.id, 'tempo', 0.6), edge(bass.id, pad.id, 'title', 0.4), edge(bass.id, shaker.id, 'title', 0.9)];
    const near = neighborsOf(bass.id, docs, index, edges);
    expect(near.map(n => n.node.id)).toEqual([shaker.id, pad.id]);
    expect(near[0].reasons).toEqual(['Similar tempo', 'Similar name']);
  });
  it('requires the chosen kind and minimum strength on the same link to the focused sound', () => {
    const edges = [
      edge(bass.id, shaker.id, 'tempo', .9),
      edge(shaker.id, kick.id, 'key', .9),
      edge(shaker.id, bass.id, 'key', .3),
      edge(pad.id, bass.id, 'key', .7),
      edge(bass.id, pad.id, 'tempo', 1),
    ];
    const near = neighborsOf(bass.id, docs, index, edges, { edgeKinds: ['key'], minEdgeWeight: .6 });
    expect(near).toEqual([{ node: pad, strength: .7, reasons: ['Compatible key'], edges: [edges[3]] }]);
    expect(neighborsOf(bass.id, docs, index, edges, { edgeKinds: null, minEdgeWeight: .95 }))
      .toEqual([{ node: pad, strength: 1, reasons: ['Similar tempo'], edges: [edges[4]] }]);
  });
  it('builds shelves around the focus clip', () => {
    const near = neighborsOf(bass.id, docs, index, [edge(bass.id, shaker.id, 'tempo', 0.6)]);
    const shelves = shelvesFor(bass, docs, near);
    expect(shelves.map(s => s.id)).toEqual(['similar', 'tempo', 'keys', 'loops', 'shots']);
    expect(shelves.find(s => s.id === 'tempo')?.items.map(n => n.id)).toEqual([shaker.id]);
  });
  it('formats short clips in seconds and longer ones as a clock', () => {
    expect(clock(0.4)).toBe('0.4 s');
    expect(clock(75)).toBe('1:15');
    expect(clock(null)).toBe('--:--');
  });
  it('builds sidebar shelves from the properties found, shape and key first', () => {
    const hat = clip('demo/hat-one-shot.wav', 0.2);
    const labels = libraryLabels([...docs, hat], 20);
    expect(labels.slice(0, 3).map(l => l.label)).toEqual(['Loops', 'One-shots', 'In key']);
    expect(labels.find(l => l.label === 'Loops')?.ids).toEqual(new Set([pad.id, bass.id, shaker.id]));
    // Parts and sounds follow, most common first, capitalised and without repeating the shape shelves.
    const drums = labels.find(l => l.label === 'Drums');
    expect(drums?.ids).toEqual(new Set([shaker.id, kick.id, hat.id]));
    expect(labels.map(l => l.label)).toContain('Hi-hat');
    expect(labels.map(l => l.label.toLowerCase())).not.toContain('one shot');
    expect(new Set(labels.map(l => l.id)).size).toBe(labels.length);
  });
  it('only offers shelves the library actually has, up to the cap', () => {
    expect(libraryLabels([kick]).map(l => l.label)).not.toContain('Loops');
    expect(libraryLabels([kick]).map(l => l.label)).not.toContain('In key');
    expect(libraryLabels([])).toEqual([]);
    // A property every item shares filters nothing, so it gets no shelf.
    expect(libraryLabels([kick, clip('demo/hat-one-shot.wav', 0.2)]).map(l => l.label)).not.toContain('One-shots');
    expect(libraryLabels([...docs, clip('demo/hat-one-shot.wav', 0.2)], 4)).toHaveLength(4);
  });
  it('describes a row by its part, shape, tempo and key', () => {
    expect(rowDetail(kick)).toBe('Drums · One-shot');
    expect(rowDetail(pad)).toMatch(/· Loop · 100 BPM · A minor$/);
    const pdf: DocNode = { ...kick, id: 'n.pdf', fileType: 'pdf', audio: undefined };
    expect(rowDetail(pdf)).toBe('PDF');
  });
  it('uses only reliable parts and sounds in filtered shelves and row descriptions', () => {
    const withHint = clip('kick.wav', 1);
    expect(clipTags(withHint)).toEqual(expect.arrayContaining([expect.objectContaining({ group: 'Sound', label: 'kick', confidence: 'filename' })]));
    expect(rowDetail(withHint, true)).not.toContain('Drums');
    const mixed = clip('clip.wav', 5);
    mixed.audio!.soundProfile = { version: 1, character: [], roles: [], models: [], disagreement: false,
      djTags: [{ group: 'source', label: 'drums', score: .9, model: 'Trained head (maybe)' }, { group: 'source', label: 'voice', score: .8, model: 'Trained head' }] };
    expect(rowDetail(mixed)).toMatch(/^Drums/);
    expect(rowDetail(mixed, true)).toMatch(/^Vocals/);
    const labels = libraryLabels([withHint, mixed], 20, true).map(l => l.label);
    expect(labels).toContain('Vocals');
    expect(labels).not.toContain('Drums');
    expect(labels).not.toContain('Kick');
  });
  it('files equivalent sound names under a single library shelf without changing the clip label', () => {
    const a = clip('a.wav', 4), b = clip('b.wav', 4);
    a.audio!.confirmedInstruments = ['violin', 'cymbals'];
    b.audio!.confirmedInstruments = ['violin / fiddle', 'cymbal'];
    const shelves = libraryLabels([a, b, clip('c.wav', 4)], 20, true).filter(t => t.group === 'Sound');
    expect(shelves.map(t => t.label)).toEqual(['Cymbal', 'Violin']);
    for (const shelf of shelves) expect(shelf.ids).toEqual(new Set([a.id, b.id]));
    expect(clipTags(b).find(t => t.label === 'violin / fiddle')?.confidence).toBe('confirmed');
  });
});
