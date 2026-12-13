import { useContext, useRef } from 'react';
import { ObservatoryContext } from '../design/designMode';
import type { EdgeKind } from '../model/types';
import { EDGE_KIND_LABEL } from '../scene/palette';
import { useEdgeColors } from '../scene/useGraphPalette';
import { useGraphStore } from '../store/graphStore';
import { useUiStore } from '../store/uiStore';
import { useFocusTrap } from './useFocusTrap';
import CloseButton from './CloseButton';

const EDGE_KINDS = Object.keys(EDGE_KIND_LABEL) as EdgeKind[];

export default function HelpPopover() {
  const open = useUiStore((state) => state.helpOpen);
  const setOpen = useUiStore((state) => state.setHelpOpen);
  const dims = useUiStore((state) => state.dims);
  const edgeColors = useEdgeColors();
  const studio = useContext(ObservatoryContext);
  const hasSoundMap = useGraphStore(s => studio && s.nodes.some(node => node.fileType === 'audio'));
  const flatEdgeDetail = useUiStore((state) => state.flatEdgeDetail);
  const dialogRef = useRef<HTMLElement>(null);
  useFocusTrap(dialogRef, open);

  if (!open) return null;

  return (
    <div className="settings-backdrop" onMouseDown={() => setOpen(false)}>
      <section
        ref={dialogRef}
        className="help-popover glass-panel"
        role="dialog"
        aria-modal="true"
        aria-label="Help and graph legend"
        tabIndex={-1}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="help-popover__header">
          <h2 className="help-popover__title">Help &amp; graph legend</h2>
          <CloseButton
            title="Close help"
            aria-label="Close help"
            onClick={() => setOpen(false)}
          />
        </header>

        <div className="help-popover__scroll">
          {hasSoundMap && <section className="help-popover__section" aria-labelledby="help-sound-map">
            <h3 id="help-sound-map">Sound Map cards</h3>
            <p className="help-popover__hint">
              Play previews a sound and keeps the map in place. Select a connected title to explore its map.
              Back returns to your previous layout. Select the center title for details.
            </p>
            <p className="help-popover__hint">
              The color key below the cards shows the strongest match for each line. Select a line
              or its colored label to see why the sounds match. Drag cards or use the arrow keys on a title.
              On a phone, drag the covers to reorder sounds.
            </p>
          </section>}
          <p className="help-popover__hint">Select a node to see its details. Drag the map to explore, scroll to zoom, and use Library to browse your files.</p>

          <section className="help-popover__section" aria-labelledby="help-nodes-title">
            <h3 id="help-nodes-title">Nodes</h3>
            <div className="help-popover__legend-grid">
              <span className="help-node-shape help-node-shape--document" aria-hidden="true" />
              <span><strong>{dims === 2 ? 'Dot' : 'Sphere'}</strong> — document; size reflects its connections.</span>
              <span className="help-node-shape help-node-shape--topic" aria-hidden="true" />
              <span><strong>{dims === 2 ? 'Diamond marker' : 'Diamond'}</strong> — topic hub; color groups a cluster.</span>
            </div>
          </section>

          <section className="help-popover__section" aria-labelledby="help-edges-title">
            <h3 id="help-edges-title">{hasSoundMap ? 'Full graph connections' : 'Connections'}</h3>
            <div className="help-popover__edge-list">
              {EDGE_KINDS.map((kind) => (
                <div className="help-popover__edge" key={kind}>
                  <span
                    className="help-popover__edge-swatch"
                    style={{ background: edgeColors[kind] }}
                    aria-hidden="true"
                  />
                  <span>{EDGE_KIND_LABEL[kind]}</span>
                </div>
              ))}
            </div>
            <p className="help-popover__hint">
              Hover, selection, search, and filters dim unrelated nodes without deleting them.
              Search also matches notes, tags, and cluster names. Chat citations and search
              hits open the matching passage in the reader. Compare (from the document panel,
              a duplicate chip, or Insights) opens two readers side by side.
            </p>
            {dims === 2 && (
              <p className="help-popover__hint">
                Link detail is {flatEdgeDetail}. Balanced quiets secondary connections in the
                overview while keeping them available for hover, selection, search, and paths.
              </p>
            )}
          </section>

          <section className="help-popover__section" aria-labelledby="help-audio-title">
            <h3 id="help-audio-title">How clips are linked</h3>
            <p className="help-popover__hint">
              Tempo and key are measured from excerpts of each clip, so a clip with tempo or key changes
              gets one value. Instrument and sound estimates can miss sounds or confuse similar timbres;
              an unlisted sound may still be present.
            </p>
            <p className="help-popover__hint">
              Connections use tempo, compatible keys, instruments, and confirmed sound properties.
              Half/double-time matches and name hints are labeled with lower strength. Your reviews take
              priority; unknown evidence does not match. Up to 8 audio neighbors, with 4 per relationship type.
            </p>
          </section>

          <section className="help-popover__section" aria-labelledby="help-shortcuts-title">
            <h3 id="help-shortcuts-title">Keyboard shortcuts</h3>
            <dl className="help-popover__shortcuts">
              <div><dt><span className="kbd">Ctrl/⌘ K</span></dt><dd>Search documents</dd></div>
              <div><dt><span className="kbd">Arrow keys</span></dt><dd>Pan the graph</dd></div>
              <div><dt><span className="kbd">Tab</span></dt><dd>Reach controls and the graph navigator</dd></div>
              <div><dt><span className="kbd">Enter</span></dt><dd>Open the active search or node result</dd></div>
              <div><dt><span className="kbd">Home</span></dt><dd>Fit the whole graph</dd></div>
              <div><dt><span className="kbd">Esc</span></dt><dd>Close or step back</dd></div>
              <div><dt><span className="kbd">Shift Enter</span></dt><dd>New line in chat</dd></div>
            </dl>
          </section>
        </div>
      </section>
    </div>
  );
}
