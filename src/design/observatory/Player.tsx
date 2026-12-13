import { IconPlaylist, IconRepeat, IconVolume, IconVolumeOff } from '@tabler/icons-react';
import type { DocNode } from '../../model/types';
import { useUiStore } from '../../store/uiStore';
import { clipFacts, clock } from '../music/library';
import { Scrubber, TransportGlyph } from '../music/parts';
import { playClip, skip, usePlayerStore } from '../music/player';
import { Art } from './Art';
import { describe } from './sound';

export default function Player({ samples, current, focus, onLibrary, onExplore }: {
  samples: DocNode[]; current?: DocNode; focus?: DocNode; onLibrary: () => void; onExplore?: (id: string) => void;
}) {
  const { currentId, playing, progress, volume, repeat, duration: measured } = usePlayerStore();
  const reliableOnly = useUiStore(s => s.filter.reliableSounds);
  const node = current ?? focus;
  const preview = onExplore && node ? { previewFrom: node.id } : undefined;
  const previewing = onExplore && node?.id !== focus?.id;
  const seconds = node && clipFacts(node).seconds;
  const duration = (node?.id === currentId && measured) || (seconds && seconds > 0 ? seconds : null);
  return <footer className="ob-player" aria-label="Player">
    {node ? <button className="ob-track" onClick={() => (onExplore ?? useUiStore.getState().setSelected)(node.id)}
      title={onExplore ? `${previewing ? 'Explore' : 'Open details for'} ${node.title}` : node.title}>
      <Art node={node} /><span><strong>{node.title}</strong>
        <small>{previewing ? <span className="st-preview-label">Preview · Explore ↗</span> : describe(node, reliableOnly).detail}</small></span>
    </button> : <span className="ob-track">No matching samples</span>}
    <div className="ob-transport">
      <button aria-label="Previous sample" disabled={!samples.length} onClick={() => skip(-1, samples, preview)}><TransportGlyph kind="prev" /></button>
      <button className="ob-play" aria-label={playing ? 'Pause' : 'Play'} disabled={!node}
        onClick={() => node && playClip(node.id)}><TransportGlyph kind={playing ? 'pause' : 'play'} /></button>
      <button aria-label="Next sample" disabled={!samples.length} onClick={() => skip(1, samples, preview)}><TransportGlyph kind="next" /></button>
    </div>
    <div className="ob-wave">
      <span>{clock((duration ?? 0) * progress)}</span>
      {node && <Scrubber node={node} color="#58f6cf" />}
      <span>{clock(duration)}</span>
    </div>
    <button title="Loop" aria-label="Loop" aria-pressed={repeat} onClick={() => usePlayerStore.setState({ repeat: !repeat })}><IconRepeat /></button>
    <label className="ob-volume">
      {volume ? <IconVolume /> : <IconVolumeOff />}
      <input type="range" min="0" max="1" step="0.01" aria-label="Volume" value={volume}
        onChange={e => usePlayerStore.setState({ volume: e.target.valueAsNumber })} />
    </label>
    <button title="Open library" aria-label="Open playback library" onClick={onLibrary}><IconPlaylist /></button>
  </footer>;
}
