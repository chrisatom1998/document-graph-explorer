import type { AstraResult } from '../store/astraTags';
import type { MusicAnalysis } from './musicTypes';

type PrimaryReader = (id: string, audio: MusicAnalysis) => AstraResult | undefined;

// Only the UI publishes a consented, immutable snapshot. Audio workers never
// load the store and always see local evidence, as does the saved graph.
let readPrimary: PrimaryReader | undefined;
export function publishPrimaryAstra(reader: PrimaryReader | undefined): void {
  readPrimary = reader;
}

export function primaryAstraFor(id: string, audio: MusicAnalysis): AstraResult | undefined {
  return readPrimary?.(id, audio);
}
