import { lazy, Suspense, useEffect, useState } from 'react';
import { useGraphStore } from '../../store/graphStore';
import { useUiStore } from '../../store/uiStore';
import { IconBulb, IconFit, IconGear, IconHelp, IconHistory, IconPath, IconView } from '../icons';
import { fitGraph } from '../../design/music/player';
import CollabMenuItems from './CollabMenuItems';

const SavedViewsSection = lazy(() => import('../SavedViewsSection'));

export default function WorkspaceTools({ onSwitch, switchLabel }: { onSwitch?: () => void; switchLabel: string }) {
  const [moreOpen, setMoreOpen] = useState(false);
  const ready = useGraphStore(s => s.phase === 'ready');
  const hasNodes = useGraphStore(s => s.nodes.length > 0);
  useEffect(() => {
    if (!moreOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      setMoreOpen(false);
      document.querySelector<HTMLElement>('.rs-more > .rs-icon')?.focus();
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [moreOpen]);

  return (
    <div className="rs-more">
      <button type="button" className="rs-icon rs-icon--round" aria-label="More tools" aria-expanded={moreOpen} onClick={() => setMoreOpen(v => !v)}><IconGear /></button>
      {moreOpen && (
        <>
          <button type="button" className="rs-scrim" aria-label="Close menu" onClick={() => setMoreOpen(false)} />
          <div className="rs-menu" role="menu">
            <button type="button" role="menuitem" aria-keyshortcuts="Home" title="Fit graph to view (Home)" disabled={!hasNodes} onClick={() => { setMoreOpen(false); fitGraph(); }}><IconFit />Fit graph<kbd className="rs-menu__kbd" aria-hidden="true">Home</kbd></button>
            <button type="button" role="menuitem" disabled={!ready} onClick={() => { setMoreOpen(false); useUiStore.getState().setInsightsOpen(true); }}><IconBulb />Insights</button>
            <button type="button" role="menuitem" disabled={!ready} onClick={() => { setMoreOpen(false); useUiStore.getState().setPathMode(true); }}><IconPath />Find a path</button>
            <button type="button" role="menuitem" disabled={!ready} onClick={() => { setMoreOpen(false); useUiStore.getState().setSnapshotsOpen(true); }}><IconHistory />Snapshots</button>
            <button type="button" role="menuitem" onClick={() => { setMoreOpen(false); useUiStore.getState().setSettingsOpen(true); }}><IconGear />Settings</button>
            <button type="button" role="menuitem" onClick={() => { setMoreOpen(false); useUiStore.getState().setHelpOpen(true); }}><IconHelp />Help</button>
            {onSwitch && <button type="button" role="menuitem" onClick={onSwitch}><IconView />{switchLabel}</button>}
            <hr className="rs-menu__rule" />
            <p className="rs-menu__label">Saved views</p>
            <Suspense fallback={null}><SavedViewsSection onApplied={() => setMoreOpen(false)} /></Suspense>
            <hr className="rs-menu__rule" />
            <CollabMenuItems onDone={() => setMoreOpen(false)} />
          </div>
        </>
      )}
    </div>
  );
}
