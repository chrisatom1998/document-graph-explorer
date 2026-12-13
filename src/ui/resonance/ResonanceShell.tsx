import { useState, type ReactNode } from 'react';
import NightShell from '../../design/night/NightShell';
import Observatory from '../../design/observatory/Observatory';
import NowPlayingAudio from '../../design/music/NowPlayingAudio';
import { useGraphStore } from '../../store/graphStore';

const layoutKey = 'resonance-layout';

export default function ResonanceShell({ children }: { children: ReactNode }) {
  const hasFiles = useGraphStore(s => s.nodes.some(n => n.kind === 'document'));
  const [classic, setClassic] = useState(() => {
    try { return localStorage.getItem(layoutKey) === 'classic'; } catch { return false; }
  });
  function switchLayout() {
    setClassic(!classic);
    try { localStorage.setItem(layoutKey, classic ? 'observatory' : 'classic'); } catch { /* Session only. */ }
  }
  return <>
    <NowPlayingAudio />
    {classic || !hasFiles
      ? <NightShell graph={children} onSwitch={switchLayout} />
      : <Observatory graph={children} onSwitch={switchLayout} />}
  </>;
}
