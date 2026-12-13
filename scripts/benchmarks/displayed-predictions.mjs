import { confidentSoundSummary, isReliableSound, SOUND_DISPLAY_POLICY } from '../../src/audio/confidentSoundSummary';
import { soundReviewKey } from '../../src/audio/soundReviewIdentity';
export { SOUND_DISPLAY_POLICY };

export function displayedPredictions(manifest, graph, tier = 'all') {
  // Score an explicit cross-dimension alias under the requested name.
  // A source:cymbals detection and the one-shot effect:cymbal describe the same sound.
  const requested = new Set(manifest.labels);
  const aliases = new Map();
  for (const key of requested) {
    const [dimension, ...label] = key.split(':');
    if (label.length) aliases.set(soundReviewKey(dimension, label.join(':')), key);
  }
  const nameOf = s => {
    const key = `${s.dimension}:${s.label}`;
    if (key === 'source:violin' && requested.has('source:violin / fiddle')) return 'source:violin / fiddle';
    return requested.has(key) ? key : aliases.get(soundReviewKey(s.dimension, s.label)) ?? key;
  };
  const byName = new Map();
  for (const node of graph.nodes ?? []) {
    const name = node.path ?? node.title;
    if (byName.has(name)) throw new Error(`Ambiguous graph filename: ${name}`);
    byName.set(name, node);
  }
  return manifest.clips.map(c => {
    const node = byName.get(c.file), audio = node?.audio;
    if (audio?.confirmedInstruments !== undefined || audio?.confirmedDjTags || audio?.soundReviews?.length ||
      audio?.soundTagFixes?.length || audio?.copilotProperties) {
      throw new Error(`Corrected/assisted audio cannot be used as a blind prediction: ${c.id}`);
    }
    const shown = audio ? confidentSoundSummary(audio, audio.recognition?.mode) : [];
    return { id: c.id, status: audio?.stage === 'preview' ? 'missing' : audio?.recognition?.status ?? 'missing',
      labels: [...new Set(shown.filter(s => tier === 'all' || isReliableSound(s)).map(nameOf))] };
  });
}

