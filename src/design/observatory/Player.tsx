import { IconPlaylist, IconRepeat, IconVolume, IconVolumeOff } from '@tabler/icons-react';
import type { DocNode } from '../../model/types';
import { useUiStore } from '../../store/uiStore';
import { clipFacts, clock } from '../music/library';
import { Scrubber, TransportGlyph } from '../music/parts';
import { skip, togglePlayback, usePlayerStore } from '../music/player';
import { Art } from './Studio';
import { describe } from './sound';

export default function Player({ audio, onLibrary }: { audio: DocNode[]; onLibrary: () => void }) {
  const { currentId, playing, progress, volume, repeat, duration: measured } = usePlayerStore();
  const selected = useUiStore(s => s.selectedId);
  const node = audio.find(n => n.id === currentId) ?? audio.find(n => n.id === selected) ?? audio[0];
  const seconds = clipFacts(node).seconds;
  const duration = (node.id === currentId && measured) || (seconds && seconds > 0 ? seconds : null);
  return <footer className="ob-player" aria-label="Player">
    <button className="ob-track" onClick={() => useUiStore.getState().setSelected(node.id)} title={node.title}>
      <Art node={node} /><span><strong>{node.title}</strong><small>{describe(node).detail}</small></span>
    </button>
    <div className="ob-transport">
      <button aria-label="Previous sample" onClick={() => skip(-1)}><TransportGlyph kind="prev" /></button>
      <button className="ob-play" aria-label={playing ? 'Pause' : 'Play'} onClick={togglePlayback}><TransportGlyph kind={playing ? 'pause' : 'play'} /></button>
      <button aria-label="Next sample" onClick={() => skip(1)}><TransportGlyph kind="next" /></button>
    </div>
    <div className="ob-wave">
      <span>{clock((duration ?? 0) * progress)}</span>
      <Scrubber node={node} color="#58f6cf" />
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
