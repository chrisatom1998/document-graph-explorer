import { lazy, Suspense, useState } from 'react';
import { IconArchive, IconArrowLeft, IconCheck, IconChevronRight, IconExternalLink, IconFileText, IconFileTypePdf, IconPencil, IconPlus, IconX } from '@tabler/icons-react';
import type { DocNode } from '../../model/types';
import { ConnectionEvidence } from '../../ui/resonance/ConnectedClips';
import { useCrate } from '../../store/useCrate';
import { useUiStore } from '../../store/uiStore';
import { clipFacts, clipTags, type Neighbor } from '../music/library';
import { Chips, CompactTag, PlayButton, Scrubber, useClipPeaks, WaveBars } from '../music/parts';
import { activateClip } from '../music/player';
import { Art } from './Art';

const SidePanel = lazy(() => import('../../ui/SidePanel'));

function FileIcon({ node }: { node: DocNode }) {
  const Icon = node.fileType === 'pdf' ? IconFileTypePdf : IconFileText;
  return <Icon stroke={1.35} aria-hidden="true" />;
}

export function CrateButton({ node, small = false }: { node: DocNode; small?: boolean }) {
  const { ids, toggle } = useCrate();
  const included = ids.includes(node.id);
  const label = included ? 'Remove from crate' : 'Add to crate';
  const Icon = included ? IconCheck : small ? IconPlus : IconArchive;
  return <button className={small ? 'ob-quick-add' : 'ob-primary'} title={label}
    aria-pressed={included} aria-label={small ? `${label} · ${node.title}` : label}
    onClick={() => {
      const result = toggle(node.id);
      if (result === 'failed') useUiStore.getState().pushToast('Crate is available in this tab only. Export it to keep it.');
      if (result === 'session') useUiStore.getState().pushToast('Crate kept for this session.', 'info');
    }}>
    <Icon />{!small && (included ? 'In crate' : label)}
  </button>;
}

function AudioRow({ node, reason }: { node: DocNode; reason: string }) {
  const { peaks } = useClipPeaks(node, 42);
  return <div className="ob-row">
    <PlayButton node={node} />
    <button className="ob-name" onClick={() => activateClip(node.id)}><strong>{node.title}</strong><small>{reason}</small></button>
    <WaveBars peaks={peaks} color="#b492ff" className="ob-peaks" />
    <CrateButton node={node} small />
  </div>;
}

function SoundInfo({ node, onEdit }: { node: DocNode; onEdit: () => void }) {
  const facts = clipFacts(node);
  const reliableOnly = useUiStore(s => s.filter.reliableSounds);
  const tags = clipTags(node, reliableOnly).filter(t => !['Shape', 'Key', 'Tempo'].includes(t.group));
  return <>
    <div className="ob-cover">
      <Art node={node} />
      <div><h2>{node.title}</h2><Chips node={node} />
        {!facts.shape && !facts.key && facts.seconds === null && <small>Audio sample</small>}
      </div>
    </div>
    <div className="ob-preview">
      <PlayButton node={node} />
      <Scrubber node={node} color="#55efc9" />
    </div>
    <div className="ob-tags">
      {tags.slice(0, 4).map(t => <CompactTag key={t.group + t.label} tag={t} />)}
      <button aria-label="Sound details and tags" title="Sound details and tags" onClick={onEdit}>
        <IconPencil />{!tags.length && 'Edit tags'}
      </button>
    </div>
    <CrateButton node={node} />
  </>;
}

function sharedReason(a: DocNode, b: DocNode, reasons: string[]) {
  const terms = new Set([...a.topics, ...a.keywords].map(t => t.toLowerCase()));
  const shared = [...new Set([...b.topics, ...b.keywords].filter(t => terms.has(t.toLowerCase())))];
  return shared.length ? `Shared topics · ${shared.slice(0, 3).join(', ')}` : reasons.slice(0, 2).join(' · ');
}

export default function Inspector({ node, neighbors, details, onToggle }: {
  node: DocNode; neighbors: Neighbor[]; details: boolean; onToggle: () => void;
}) {
  const [limit, setLimit] = useState(3);
  const sound = node.fileType === 'audio';
  const audioOnly = sound && neighbors.every(n => n.node.fileType === 'audio');
  return <aside className="ob-inspector" aria-label={sound ? 'Connected clips' : 'Connected documents'}>
    <button className="ob-close" onClick={() => useUiStore.getState().setSelected(null)} aria-label="Close panel"><IconX /></button>
    {!details && (sound ? <SoundInfo node={node} onEdit={onToggle} /> : <>
      <div className="ob-title"><FileIcon node={node} /><h2>{node.title}</h2></div>
      <p className="ob-summary">{node.summary?.trim() || node.topics.slice(0, 5).join(' · ') || `${node.fileType.toUpperCase()} · ${node.wordCount.toLocaleString()} words`}</p>
    </>)}
    <button className={`rs-inspector__details ${sound || details ? 'ob-detail-link' : 'ob-primary'}`} aria-expanded={details} onClick={onToggle}>
      {details ? <><IconArrowLeft />Back to connections</> : sound ? <>Full details<IconChevronRight /></> : <><IconExternalLink />Open document</>}
    </button>
    {details ? <div className="rs-details">
      <Suspense fallback={<p>Loading details…</p>}><SidePanel inline onClose={onToggle} /></Suspense>
      {sound && <ConnectionEvidence />}
    </div> : <section className="ob-related">
      <h3>{audioOnly ? 'Similar sounds' : sound ? 'Related files' : 'Related documents'}</h3>
      {!neighbors.length && <p>No connections yet.</p>}
      {neighbors.slice(0, limit).map(({ node: other, reasons }) =>
        other.fileType === 'audio'
          ? <AudioRow node={other} reason={reasons.slice(0, 2).join(' · ')} key={other.id} />
          : <button className="ob-row" key={other.id} onClick={() => activateClip(other.id)}>
              <FileIcon node={other} /><span className="ob-name"><strong>{other.title}</strong><small>{sharedReason(node, other, reasons)}</small></span>
            </button>)}
      {neighbors.length > limit && <button className="ob-show" onClick={() => setLimit(n => n + 10)}>More connections ({neighbors.length - limit})</button>}
    </section>}
  </aside>;
}
