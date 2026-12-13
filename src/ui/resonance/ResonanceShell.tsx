import { Suspense, useState, type ReactNode } from 'react';
import { ObservatoryContext } from '../../design/designMode';
import NightShell from '../../design/night/NightShell';
import Observatory from '../../design/observatory/Observatory';
import NowPlayingAudio from '../../design/music/NowPlayingAudio';
import { useGraphStore } from '../../store/graphStore';
import { useUiStore } from '../../store/uiStore';
import SectionErrorBoundary from '../SectionErrorBoundary';
import { retryableLazy } from '../retryableLazy';

const HelpPopover = retryableLazy(() => import('../HelpPopover'));
const layoutKey = 'resonance-layout';

export default function ResonanceShell({ children }: { children: ReactNode }) {
  const hasFiles = useGraphStore(s => s.nodes.some(n => n.kind === 'document'));
  const helpOpen = useUiStore(s => s.helpOpen);
  const [classic, setClassic] = useState(() => {
    try { return localStorage.getItem(layoutKey) === 'classic'; } catch { return false; }
  });
  function switchLayout() {
    setClassic(!classic);
    try { localStorage.setItem(layoutKey, classic ? 'observatory' : 'classic'); } catch { /* Session only. */ }
  }
  // The graph, its inspector and the help legend need the same active palette.
  const studio = hasFiles && !classic;
  return <ObservatoryContext.Provider value={studio}>
    <NowPlayingAudio />
    {studio
      ? <Observatory graph={children} onSwitch={switchLayout} />
      : <NightShell graph={children} onSwitch={switchLayout} />}
    {helpOpen && (
      <SectionErrorBoundary label="Help" variant="overlay" resetKey={helpOpen}
        onDismiss={() => useUiStore.getState().setHelpOpen(false)}>
        <Suspense fallback={null}><HelpPopover /></Suspense>
      </SectionErrorBoundary>
    )}
  </ObservatoryContext.Provider>;
}
