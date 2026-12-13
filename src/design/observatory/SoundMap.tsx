import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { IconArrowsMaximize, IconHandStop, IconMinus, IconPlus, IconPointer, IconTopologyStar } from '@tabler/icons-react';
import type { DocNode } from '../../model/types';
import { useUiStore } from '../../store/uiStore';
import { PlayButton, Scrubber } from '../music/parts';
import { libraryLabels } from '../music/library';
import { Art } from './Art';
import { choose } from './Studio';
import { describe } from './sound';

const positions = [[23, 22], [76, 24], [23, 77], [77, 70], [17, 39], [70, 85]];
const colors = ['#b974ff', '#67aeff', '#56eac5', '#ffc05e'];

function MapCard({ info, main, open }: { info: ReturnType<typeof describe>; main: boolean; open: () => void }) {
  const { node } = info;
  return <article className={main ? 'st-node st-center' : 'st-node'}>
    <Art node={node} />
    <div>
      <button title={node.title} onClick={() => main ? open() : choose(node)}>{node.title}</button>
      <Scrubber node={node} color={main ? '#bd7aff' : '#d8d9ec'} />
      <small>{[info.key, info.bpm && info.tempo, main && info.detail].filter(Boolean).join('　 ')}</small>
    </div>
    <PlayButton node={node} onPlay={() => choose(node)} />
  </article>;
}

export default function SoundMap({ audio, focus, related, openDetails }: {
  audio: DocNode[]; focus: DocNode; related: DocNode[]; openDetails: (n: DocNode) => void;
}) {
  const [filter, setFilter] = useState('');
  const [scale, setScale] = useState(1);
  const [pan, setPan] = useState(false);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const canvas = useRef<HTMLCanvasElement>(null);
  const graphFilter = useUiStore(s => s.filter);
  const labels = useMemo(() => libraryLabels(audio, 10, graphFilter.reliableSounds)
    .filter(l => !['Key', 'Shape'].includes(l.group)).slice(0, 5), [audio, graphFilter]);
  const group = labels.find(l => l.id === filter);
  const matches = group ? related.filter(n => group.ids.has(n.id)) : related;
  const shown = matches.slice(0, positions.length).map(n => describe(n, graphFilter.reliableSounds));
  const reset = () => { setOffset({ x: 0, y: 0 }); setScale(1); };

  // The narrow layout hides the pan controls and uses native scrolling.
  useEffect(() => {
    const narrow = window.matchMedia('(max-width: 760px)');
    const onChange = () => { if (narrow.matches) setPan(false); };
    narrow.addEventListener('change', onChange);
    return () => narrow.removeEventListener('change', onChange);
  }, []);

  // Draw only real graph edges, using the same percentage coordinates as the controls.
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    function paint() {
      if (!el) return;
      const w = el.clientWidth, h = el.clientHeight;
      const ratio = Math.min(2, window.devicePixelRatio || 1);
      el.width = w * ratio; el.height = h * ratio;
      const ctx = el.getContext('2d');
      if (!ctx) return;
      ctx.scale(ratio, ratio);
      for (let i = 0; i < shown.length; i++) {
        const [left, top] = positions[i];
        const x = w * left / 100, y = h * top / 100;
        const tx = w * (left < 50 ? .41 : .59);
        ctx.fillStyle = colors[i % 4];
        ctx.shadowColor = ctx.fillStyle;
        ctx.shadowBlur = 9;
        // A soft field of light outside each of the four branch headings.
        if (i < 4 && w > 990) {
          for (let k = 1; k <= 32; k++) {
            const radius = Math.sqrt(k) * 11;
            ctx.globalAlpha = .45 + (k % 5) / 10;
            ctx.beginPath();
            ctx.arc((left < 50 ? .102 : .898) * w + radius * Math.sin(k * 2.4),
              y + radius * Math.cos(k * 2.4), 1 + (k % 4) / 3, 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.globalAlpha = 1;
        }
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.bezierCurveTo(tx, y, x + (tx - x) * .5, h / 2, tx, h / 2);
        ctx.strokeStyle = colors[i % 4];
        ctx.lineWidth = 1.6;
        ctx.shadowColor = ctx.strokeStyle;
        ctx.shadowBlur = 10;
        ctx.stroke();
      }
    }
    paint();
    const resize = new ResizeObserver(paint);
    resize.observe(el);
    return () => resize.disconnect();
  }, [shown.length]);

  return <section className="st-map" aria-label="Sound connections">
    <div className="st-map-filters">
      <button aria-pressed={!group} onClick={() => setFilter('')}>All</button>
      {labels.map(label => <button key={label.id} aria-pressed={filter === label.id} onClick={() => setFilter(label.id)}>{label.label}</button>)}
    </div>
    <div className="st-plane" data-pan={pan}
      onPointerDown={e => { if (pan) e.currentTarget.setPointerCapture(e.pointerId); }}
      onPointerMove={e => { if (pan && e.currentTarget.hasPointerCapture(e.pointerId)) setOffset(p => ({ x: p.x + e.movementX, y: p.y + e.movementY })); }}>
      <div className="st-layout" style={{ transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})` }}>
        <canvas ref={canvas} aria-hidden="true" />
        <MapCard info={describe(focus, graphFilter.reliableSounds)} main open={() => openDetails(focus)} />
        {shown.map((info, i) => <div key={info.node.id} className="st-branch" style={{ left: positions[i][0]+'%', top: positions[i][1]+'%', '--branch': colors[i % 4] } as CSSProperties}>
          {i < 4 && <div className="st-caption"><strong>{info.instrument}</strong><small>{info.shape ?? info.key ?? info.tempo}</small></div>}
          <MapCard info={info} main={false} open={() => openDetails(info.node)} />
        </div>)}
        {!shown.length && <p className="st-unlinked">No matching connections. Try another sound or filter.</p>}
      </div>
    </div>
    <div className="st-map-tools">
      <button aria-label="Select sound" aria-pressed={!pan} onClick={() => setPan(false)}><IconPointer /></button>
      <button aria-label="Pan map" aria-pressed={pan} onClick={() => setPan(true)}><IconHandStop /></button>
      <button aria-label="Connection details" onClick={() => openDetails(focus)}><IconTopologyStar /></button>
      <button aria-label="Fit sound map" onClick={reset}><IconArrowsMaximize /></button>
    </div>
    <button className="st-overview" aria-label="Recenter sound map" onClick={reset}>
      <svg viewBox="0 0 160 96" aria-hidden="true">
        {shown.map(({ node: n }, i) => {
          const [x, y] = positions[i];
          return <g key={n.id} stroke={colors[i % 4]} fill={colors[i % 4]}>
            <path fill="none" d={`M80 48 Q${x * 1.6} 48 ${x * 1.6} ${y * .96}`} />
            <circle cx={x * 1.6} cy={y * .96} r="2.5" />
          </g>;
        })}
        <rect x="64" y="41" width="32" height="14" rx="4" fill="#36215b" stroke="#ac7eff" />
      </svg>
    </button>
    <div className="st-map-zoom">
      <button aria-label="Zoom in" onClick={() => setScale(s => Math.min(s + .15, 2))}><IconPlus /></button>
      <button aria-label="Zoom out" onClick={() => setScale(s => Math.max(s - .15, .55))}><IconMinus /></button>
    </div>
  </section>;
}
