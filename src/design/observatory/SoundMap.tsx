import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  IconArrowLeft, IconArrowUpRight, IconArrowsMaximize, IconCirclePlay, IconFocus2,
  IconGripVertical, IconHandStop, IconInfoCircle, IconMinus, IconPlus, IconPointer,
  IconRestore, IconTopologyStar, IconX,
} from '@tabler/icons-react';
import type { DocNode, Edge } from '../../model/types';
import { useUiStore } from '../../store/uiStore';
import { versionRelation } from '../../audio/versionLinks';
import { EDGE_KIND_HEX } from '../../scene/palette';
import { briefEvidence } from '../../ui/resonance/briefEvidence';
import { PlayButton, Scrubber } from '../music/parts';
import { clipFacts, CONNECTION_REASON, libraryLabels, type Neighbor } from '../music/library';
import { Art } from './Art';
import { describe } from './sound';
import { cable, MAX_BRANCHES, placeCard, rankedLinks, type Card } from './mapLayout';
import { initialMap, type useMapHistory } from './useMapHistory';
import { useMapDrag } from './useMapDrag';
import './soundMap.css';

function reason(edge: Edge) {
  if (edge.kind === 'version') return versionRelation(edge) === 'duplicate' ? 'Same recording' : 'Possible version';
  if (edge.kind === 'tempo' && edge.evidence[0]?.startsWith('Half/double-time')) return 'Half / double time';
  if (edge.kind === 'reference' && edge.authored) return 'Your link';
  return CONNECTION_REASON[edge.kind];
}

function explanation(edge: Edge, focus: DocNode, node: DocNode) {
  if (edge.authored) return edge.evidence[0];
  const note = briefEvidence(edge);
  if (edge.kind === 'tempo' || edge.kind === 'key') {
    const field = edge.kind === 'tempo' ? 'bpm' : 'key';
    const a = clipFacts(focus)[field], b = clipFacts(node)[field];
    if (a === null || b === null) return edge.evidence[0];
    const values = a === b ? `Both ${a}` : `${a} and ${b}`;
    if (field === 'bpm') return `${values} BPM · ${note.split(' · ').at(-1)}`;
    return `${values} · ${note}`;
  }
  return note || edge.evidence[0];
}

function WhyConnected({ focus, node, links, close }: {
  focus: DocNode; node: DocNode; links: Edge[]; close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} className="st-why" aria-labelledby="st-why-title" onClose={close}
    onKeyDown={e => e.stopPropagation()} onClick={e => { if (e.target === e.currentTarget) dialog.current?.close(); }}>
    <div>
      <button className="st-why-close" aria-label="Close connection reasons" onClick={() => dialog.current?.close()}><IconX /></button>
      <h2 id="st-why-title">Why these sounds connect</h2>
      <p>{focus.title} &amp; {node.title}</p>
      <ul>{links.map((edge, i) => <li key={edge.kind} title={edge.evidence.join(' ')}>
        <strong><span className="st-swatch" style={{ color: EDGE_KIND_HEX[edge.kind] }} />{reason(edge)}
          {i === 0 && <small>Line color</small>}
        </strong>
        {explanation(edge, focus, node)}
      </li>)}</ul>
      <small>Each line shows the strongest connection that matches your filters.</small>
    </div>
  </dialog>;
}

function MapCard({ info, links, open, explain }: {
  info: ReturnType<typeof describe>; links?: Edge[]; open: () => void; explain?: () => void;
}) {
  const { node } = info;
  const main = !links;
  const label = main ? 'Open details' : 'Explore connections';
  const facts = [info.bpm && info.tempo, info.key].filter(Boolean);
  if (!facts.length) facts.push(info.detail);
  else if (main || facts.length === 1) facts.push(info.instrument);
  return <article className={main ? 'st-node st-center' : 'st-node'} data-map-id={node.id} aria-label={node.title}>
    <span className="st-grip" title="Drag to move"><Art node={node} /><IconGripVertical /></span>
    <div className="st-node-body">
      {main && <span className="st-anchor"><IconFocus2 />Map center</span>}
      <button className="st-title" data-long={node.title.length > 16} title={`${label} for ${node.title} · Arrow keys to move`}
        aria-description={label + '. Use the arrow keys to move this card.'} onClick={open}>
        <span>{node.title}</span>{main ? <IconInfoCircle /> : <IconArrowUpRight />}
      </button>
      <Scrubber node={node} color={main ? '#bd7aff' : '#58f6cf'} />
      <small title={info.detail}>{facts.join('  ·  ')}</small>
    </div>
    <PlayButton node={node} />
    {links && <button className="st-reason" onClick={explain} aria-haspopup="dialog"
      aria-label={`Why ${node.title} connects · ${links.map(reason).join(', ')}`}>
      <span className="st-swatch" /><span>{reason(links[0])}</span>
      {links.length > 1 && <span className="st-extra">+{links.length - 1}</span>}<IconInfoCircle />
    </button>}
  </article>;
}

function coordinates(card: Card): CSSProperties {
  return { left: card.x, top: card.y, width: card.width, height: card.height };
}

function centerViewport(layout: HTMLElement, list: boolean) {
  const plane = layout.parentElement!;
  plane.scrollLeft = 0;
  plane.scrollTop = list ? 0 : Math.max(0, (layout.clientHeight - plane.clientHeight) / 2);
}

export default function SoundMap({ audio, focus, connections, openDetails, map }: {
  audio: DocNode[]; focus: DocNode; connections: Neighbor[]; openDetails: (n: DocNode) => void;
  map: ReturnType<typeof useMapHistory>;
}) {
  const { view, update, explore, back, backTo } = map;
  const [pan, setPan] = useState(false);
  const [list, setList] = useState(() => window.matchMedia('(max-width: 760px)').matches);
  const [explaining, setExplaining] = useState<string | null>(null);
  const [size, setSize] = useState({ width: 1000, height: 500 });
  const layout = useRef<HTMLDivElement>(null);
  // Hidden-tag settings and new Astra answers also refresh the filter object.
  const graphFilter = useUiStore(s => s.filter);
  const labels = useMemo(() => libraryLabels(audio, 10, graphFilter.reliableSounds)
    .filter(l => !['Key', 'Shape'].includes(l.group)).slice(0, 5), [audio, graphFilter]);
  const group = labels.find(l => l.id === view.filter);
  const matches = group ? connections.filter(({ node }) => group.ids.has(node.id)) : connections;
  const shown = matches.slice(0, MAX_BRANCHES).map(({ node, edges }) => ({ node, links: rankedLinks(edges) }));
  if (list && view.order.length) {
    const order = [...new Set([...view.order, ...shown.map(b => b.node.id)])];
    shown.sort((a, b) => order.indexOf(a.node.id) - order.indexOf(b.node.id));
  }
  const cards = new Map<string, Card>();
  cards.set(focus.id, placeCard(size, -1, shown.length, view.positions.get(focus.id)));
  shown.forEach(({ node }, i) => cards.set(node.id, placeCard(size, i, shown.length, view.positions.get(node.id))));
  const { preview, events } = useMapDrag(view, update, size, cards, pan, list);
  const offset = preview?.id === null ? preview.point : view.offset;
  function position(id: string) {
    if (preview?.id !== id) return cards.get(id)!;
    return placeCard(size, id === focus.id ? -1 : 0, shown.length, preview.point);
  }
  const center = position(focus.id);
  const branches = shown.map(({ node, links }) => {
    const card = position(node.id);
    return { node, links, card, color: EDGE_KIND_HEX[links[0].kind], line: cable(center, card) };
  });
  const legend = new Map<Edge['kind'], string>();
  for (const { links: [edge] } of branches) {
    const label = reason(edge);
    const common = edge.kind === 'tempo' ? 'Tempo' : CONNECTION_REASON[edge.kind];
    legend.set(edge.kind, legend.has(edge.kind) && legend.get(edge.kind) !== label ? common : label);
  }
  const details = branches.find(b => b.node.id === explaining);
  // A background analysis can replace a match while its reasons are open.
  if (explaining && !details) setExplaining(null);
  const fit = (reset = false) => {
    if (layout.current) centerViewport(layout.current, list);
    update(reset ? { ...initialMap(focus.id), filter: view.filter } : { scale: 1, offset: { x: 0, y: 0 } });
  };
  const arranged = view.positions.size > 0 || view.order.length > 0;

  useLayoutEffect(() => {
    const el = layout.current!;
    const measure = () => {
      if (el.clientWidth && el.clientHeight) setSize({ width: el.clientWidth, height: el.clientHeight });
    };
    measure();
    // Exploring by keyboard removes the focused title or Back button.
    if (document.activeElement === document.body) el.querySelector<HTMLButtonElement>('.st-center .st-title')?.focus({ preventScroll: true });
    const resize = new ResizeObserver(measure);
    resize.observe(el);
    return () => resize.disconnect();
  }, []);
  useLayoutEffect(() => {
    if (layout.current) centerViewport(layout.current, list);
  }, [list]);
  useEffect(() => {
    const narrow = window.matchMedia('(max-width: 760px)');
    const onChange = () => { setList(narrow.matches); if (narrow.matches) setPan(false); };
    narrow.addEventListener('change', onChange);
    return () => narrow.removeEventListener('change', onChange);
  }, []);

  return <section className="st-map" aria-label="Sound connections">
    <div className="st-map-filters">
      <button aria-pressed={!group} onClick={() => update({ filter: '' })}>All</button>
      {labels.map(label => <button key={label.id} aria-pressed={view.filter === label.id}
        onClick={() => update({ filter: label.id })}>{label.label}</button>)}
    </div>
    <div className="st-guide">
      {backTo && <button className="st-map-back" onClick={back} aria-label={`Back to ${backTo.title}`}>
        <IconArrowLeft /><span>Back to {backTo.title}</span>
      </button>}
      <div className="st-hints">
        <span><IconCirclePlay />Play to preview</span>
        <span><IconArrowUpRight />Select a title to explore</span>
        <span><IconGripVertical />{list ? 'Drag covers to sort' : pan ? 'Drag to pan' : 'Drag cards to arrange'}</span>
      </div>
      {arranged && <button className="st-reset" aria-label="Reset layout" onClick={() => fit(true)}>
        <IconRestore /><span>Reset layout</span>
      </button>}
    </div>
    <div className="st-plane" tabIndex={-1} data-pan={pan} data-moving={!!preview} {...events}>
      <div className="st-layout" ref={layout} style={{
        transform: `translate(${offset.x}px, ${offset.y}px) scale(${view.scale})`,
      }}>
        <svg className="st-cables" aria-hidden="true">
          {branches.map(({ node, links, line, color }) => <g key={node.id} style={{ color }}>
            <path d={line.d} />
            <circle cx={line.start.x} cy={line.start.y} r="3" />
            <circle cx={line.end.x} cy={line.end.y} r="3" />
            <path className="st-link-hit" d={line.d} onClick={() => setExplaining(node.id)}>
              <title>{node.title} · {reason(links[0])} · See why</title>
            </path>
          </g>)}
        </svg>
        <div className="st-hub" style={coordinates(center)} data-dragging={preview?.id === focus.id}>
          <MapCard info={describe(focus, graphFilter.reliableSounds)} open={() => openDetails(focus)} />
        </div>
        {branches.map(({ node, links, card, color }) =>
          <div key={node.id} className="st-branch" data-dragging={preview?.id === node.id} data-compact={card.height < 100}
            style={{ ...coordinates(card), '--branch': color,
              '--slide': preview?.id === node.id ? preview.point.y + 'px' : undefined } as CSSProperties}>
            <MapCard info={describe(node, graphFilter.reliableSounds)} links={links} open={() => explore(node.id)} explain={() => setExplaining(node.id)} />
          </div>)}
        {!branches.length && <div className="st-unlinked">
          {group ? <>No connections match this filter. <button onClick={() => update({ filter: '' })}>Clear filter</button></>
            : 'No visible connections. Try another sound or adjust Filters.'}
        </div>}
      </div>
    </div>
    <div className="st-map-tools">
      <button aria-label="Select sound" title="Move cards" aria-pressed={!pan} onClick={() => setPan(false)}><IconPointer /></button>
      <button aria-label="Pan map" title="Pan map" aria-pressed={pan} onClick={() => setPan(true)}><IconHandStop /></button>
      <button aria-label="Connection details" title="Connection details" onClick={() => openDetails(focus)}><IconTopologyStar /></button>
      <button aria-label="Fit sound map" title="Fit sound map" onClick={() => fit()}><IconArrowsMaximize /></button>
    </div>
    <div className="st-map-bottom">
      {!!legend.size && <div className="st-line-key" aria-label="Line colors">
        <strong>Line colors</strong>
        {[...legend].map(([kind, label]) => <span key={kind}><span className="st-swatch" style={{ color: EDGE_KIND_HEX[kind] }} />
          {label}</span>)}
      </div>}
      {matches.length > MAX_BRANCHES && <button className="st-map-more" onClick={() => openDetails(focus)}>
        {MAX_BRANCHES} of {matches.length} matches · Details
      </button>}
      <div className="st-map-zoom">
        <button aria-label="Zoom out" disabled={view.scale <= .55} onClick={() => update({ scale: Math.max(view.scale - .15, .55) })}><IconMinus /></button>
        <button aria-label="Reset zoom" onClick={() => fit()}>{Math.round(view.scale * 100)}%</button>
        <button aria-label="Zoom in" disabled={view.scale >= 2} onClick={() => update({ scale: Math.min(view.scale + .15, 2) })}><IconPlus /></button>
      </div>
      <button className="st-overview" aria-label="Recenter sound map" title="Recenter sound map" onClick={() => fit()}>
        <svg viewBox={`0 0 ${size.width} ${size.height}`} aria-hidden="true">
          {branches.map(({ node, card, color }) => <g key={node.id} stroke={color} fill={color}>
            <line x1={center.x} y1={center.y} x2={card.x} y2={card.y} strokeWidth="10" />
            <circle cx={card.x} cy={card.y} r="29" />
          </g>)}
          <rect x={center.x - 112} y={center.y - 41} width="224" height="82" rx="22" fill="#573393" stroke="#c29aff" strokeWidth="10" />
        </svg>
      </button>
    </div>
    {details && <WhyConnected focus={focus} node={details.node} links={details.links} close={() => setExplaining(null)} />}
  </section>;
}
