import { useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { IconArrowRight, IconClock, IconCopy, IconDots, IconFolder, IconHeart, IconHeartFilled, IconLayersIntersect, IconSearch, IconX } from '@tabler/icons-react';
import type { DocNode } from '../../model/types';
import { useCorpusStore } from '../../store/corpusStore';
import { usePendingAudioTags } from '../../store/musicJobs';
import { useCrate } from '../../store/useCrate';
import { useUiStore } from '../../store/uiStore';
import { openCompare, startCompare } from '../../ui/openCompare';
import { focusNode } from '../../ui/focusNode';
import { clockTime } from '../../ui/clockTime';
import { PlayButton, Scrubber } from '../music/parts';
import { usePlayerStore, activateClip } from '../music/player';
import { describe, soundMatcher } from './sound';
import { Art } from './Art';
import { CrateButton } from './Inspector';
import pack from './pack.webp';

export function choose(node: DocNode) {
  const ui = useUiStore.getState();
  if (ui.pathMode || ui.comparePick) activateClip(node.id);
  else if (node.fileType !== 'audio') focusNode(node.id);
  else ui.setSelected(node.id);
}

type Props = {
  docs: DocNode[]; focus: DocNode; related: DocNode[];
  openDetails: (node: DocNode) => void;
};

function Tagging({ node, inline = false }: { node: DocNode; inline?: boolean }) {
  const pending = usePendingAudioTags(node);
  return pending ? <span className="st-tagging">Tagging…{inline && ' · '}</span> : null;
}

function Favorite({ node, favorites, onToggle }: { node: DocNode; favorites: string[]; onToggle: (id: string) => void }) {
  const active = favorites.includes(node.id);
  return <button className="st-heart" aria-label={`Favorite ${node.title}`} aria-pressed={active} onClick={() => onToggle(node.id)}>
    {active ? <IconHeartFilled /> : <IconHeart />}
  </button>;
}

function Facet({ name, items, value, set }: { name: string; items: string[]; value: string; set: (s: string) => void }) {
  const options = [...new Set(items.filter(Boolean))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  return <select aria-label={name} value={value} onChange={e => set(e.target.value)}>
    <option value="">{name}</option>
    {options.map(item => <option key={item}>{item}</option>)}
  </select>;
}

export function Library({ docs, focus, related, openDetails }: Props) {
  const activeName = useCorpusStore(s => s.activeName);
  const { ids: favorites, toggle } = useCrate('favorites');
  function toggleFavorite(item: string) {
    if (toggle(item) === 'failed') useUiStore.getState().pushToast('Favorites are available in this session only.', 'warning');
  }
  const favorite = { favorites, onToggle: toggleFavorite };
  const { ids } = useCrate();
  const [shelf, setShelf] = useState('All samples');
  const [query, setQuery] = useState('');
  const [instrument, setInstrument] = useState('');
  const [tempo, setTempo] = useState('');
  const [pitch, setPitch] = useState('');
  const [limit, setLimit] = useState(20);
  const [showInfo, setShowInfo] = useState(false);
  const current = usePlayerStore(s => s.currentId);
  const measured = usePlayerStore(s => s.currentId === focus.id ? s.duration : null);
  const list = useRef<HTMLDivElement>(null);
  const matches = useMemo(() => docs.map(describe), [docs]);
  const matchesQuery = soundMatcher(query);
  const rows = matches.filter(m =>
    (shelf !== 'Favorites' || favorites.includes(m.node.id)) &&
    (shelf !== 'Your crate' || ids.includes(m.node.id)) &&
    (!instrument || m.instrument === instrument) && (!tempo || m.tempo === tempo) &&
    (!pitch || m.key === pitch) && matchesQuery(m));
  if (shelf === 'Recent') rows.sort((a, b) => (b.node.lastModified ?? 0) - (a.node.lastModified ?? 0));
  const shown = rows.slice(0, limit);
  const tabStop = Math.max(0, shown.findIndex(m => m.node.id === focus.id));
  function navigate(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    // Enter and Space use the button's normal click action. Arrowing past
    // a document in a mixed collection must not jump into its reader.
    const targets: Record<string, number> = {
      ArrowUp: index - 1, ArrowDown: index + 1, PageUp: index - 10, PageDown: index + 10,
      Home: 0, End: shown.length - 1, ArrowLeft: index, ArrowRight: index,
    };
    if (!Object.hasOwn(targets, event.key)) return;
    event.stopPropagation();
    event.preventDefault();
    const next = Math.max(0, Math.min(shown.length - 1, targets[event.key]));
    list.current?.querySelectorAll<HTMLElement>('[role="option"]')[next]?.focus();
    const node = shown[next].node;
    if (next !== index && node.fileType === 'audio') choose(node);
  }
  const info = describe(focus);
  const duration = measured ?? info.seconds;
  const select = (node: DocNode) => { choose(node); setShowInfo(window.matchMedia('(max-width: 990px)').matches); };
  const title = shelf === 'All samples' ? activeName : shelf;
  const side = (name: string, count: number, icon: React.ReactNode) =>
    <button aria-pressed={shelf === name} onClick={() => setShelf(name)}>{icon}{name}<small>{count}</small></button>;
  return <div className="st-library">
    <aside className="st-shelves">
      <h3>Your Library</h3>
      {side('All samples', docs.length, <IconLayersIntersect />)}
      {side('Favorites', docs.filter(n => favorites.includes(n.id)).length, <IconHeart />)}
      {side('Recent', docs.length, <IconClock />)}
      <h3>Crates</h3>
      {side('Your crate', docs.filter(n => ids.includes(n.id)).length, <IconFolder />)}
      <CrateButton node={focus} />
    </aside>
    <section className="st-main">
      <div className="st-heading">
        <img src={pack} alt="" />
        <div><h1>{title}</h1><small>{rows.length} {rows.length === 1 ? 'file' : 'files'}</small></div>
        <button aria-label="Selected sound details" onClick={() => openDetails(focus)}><IconDots /></button>
      </div>
      <div className="st-controls">
        <label><IconSearch /><input aria-label="Filter library" placeholder={`Search ${title}…`} value={query} onChange={e => setQuery(e.target.value)} /></label>
        <Facet name="Instrument" items={matches.map(m => m.instrument)} value={instrument} set={setInstrument} />
        <Facet name="BPM" items={matches.map(m => m.bpm ? m.tempo : '')} value={tempo} set={setTempo} />
        <Facet name="Key" items={matches.map(m => m.key ?? '')} value={pitch} set={setPitch} />
      </div>
      <div className="st-columns"><span>#</span><span>Title</span><span>BPM</span><span>Key</span></div>
      <div role="listbox" aria-label="Graph nodes" className="st-list" ref={list}>
        {shown.map(({ node, detail, bpm, key }, i) =>
          <div className="st-row" key={node.id} data-active={focus.id === node.id}>
            <small>{i + 1}</small><Art node={node} />
            <PlayButton node={node} onPlay={() => choose(node)} />
            <button role="option" aria-selected={focus.id === node.id} tabIndex={i === tabStop ? 0 : -1}
              onKeyDown={e => navigate(e, i)} className="st-name" onClick={() => select(node)} onDoubleClick={() => openDetails(node)}>
              <strong title={node.title}>{node.title}</strong><small><Tagging node={node} inline />{detail}</small>
            </button>
            {node.fileType === 'audio' ? <Scrubber node={node} color={current === node.id ? '#54edc7' : '#b8bac9'} /> : <span />}
            <span>{bpm ?? '—'}</span><span>{key ?? '—'}</span><Favorite node={node} {...favorite} />
          </div>)}
      </div>
      {!rows.length && <p className="st-empty">{shelf === 'Your crate' && !ids.length ? 'Add a sound to your crate to see it here.' : 'No matches in this selection.'}</p>}
      {rows.length > limit && <button className="st-more" onClick={() => setLimit(n => n + 20)}>Show more</button>}
    </section>
    <aside className={`st-info${showInfo ? ' st-show' : ''}`}>
      <div className="st-info-title">
        <h2>{focus.title}</h2><Favorite node={focus} {...favorite} />
        <button title="Full details" aria-label="Full details" onClick={() => openDetails(focus)}><IconDots /></button>
        <button className="st-dismiss" aria-label="Hide selected sound" onClick={() => setShowInfo(false)}><IconX /></button>
      </div>
      <Art node={focus} />
      <div className="st-tags"><Tagging node={focus} />{info.shape && <span>{info.shape}</span>}{info.tags.slice(0, 3).map(t => <span title={t.fromName ? 'From file or folder name' : t.group} key={t.group + t.label}>{t.label}</span>)}</div>
      <Scrubber node={focus} color="#ab82ff" />
      <dl>{[['Pack', activeName], ['Type', info.shape ?? info.instrument], ['BPM', info.bpm], ['Key', info.key],
        ['Length', duration && clockTime(duration)], ['Format', focus.path?.split('.').pop()?.toUpperCase()]]
        .map(([label, value]) => value ? <div key={String(label)}><dt>{label}</dt><dd>{value}</dd></div> : null)}</dl>
      <h3>Related sounds</h3>
      {!related.length && <small>No matches yet</small>}
      {related.slice(0, 3).map(n => <div className="st-mini" key={n.id}>
        <Art node={n} /><PlayButton node={n} /><button className="st-name" onClick={() => select(n)}><strong title={n.title}>{n.title}</strong><small>{describe(n).detail}</small></button>
        <Favorite node={n} {...favorite} />
      </div>)}
      <button className="st-compare" onClick={() => related.length ? openCompare(focus.id, related[0].id) : startCompare(focus.id)}><IconCopy />Compare</button>
    </aside>
  </div>;
}

export function Discover({ docs, focus, related, openDetails }: Props) {
  const [query, setQuery] = useState('');
  const [submitted, setSubmitted] = useState('');
  const [limit, setLimit] = useState(24);
  const [packLimit, setPackLimit] = useState(50);
  const name = useCorpusStore(s => s.activeName);
  const sound = useMemo(() => docs.filter(n => n.fileType === 'audio'), [docs]);
  const results = useMemo(() => {
    if (!submitted) return null;
    const matchesQuery = soundMatcher(submitted);
    return sound.filter(n => matchesQuery(describe(n)));
  }, [sound, submitted]);
  const matches = results ?? (related.length >= 4 ? related :
    [...sound.filter(n => n.id !== focus.id && !related.includes(n)), ...related]);
  const picks = matches.slice(0, 4);
  const more = results ? results.slice(4, limit) : related.filter(n => !picks.includes(n)).slice(0, 6);
  const info = describe(focus);
  const suggestions = [...new Set([info.instrument, info.bpm && info.tempo, info.shape, info.key, 'Bass', 'Drums', 'Loop'].filter((t): t is string => !!t))].slice(0, 4);
  const run = (term: string) => { setQuery(term); setSubmitted(term.trim()); setLimit(24); };
  function row(n: DocNode, wave: boolean) {
    const facts = describe(n);
    return <div className="st-mini" data-active={!wave && focus.id === n.id} key={n.id}>
      {wave && <Art node={n} />}<PlayButton node={n} onPlay={() => choose(n)} />
      <button className="st-name" onClick={() => choose(n)}><strong title={n.title}>{n.title}</strong><small>{facts.detail}</small></button>
      {wave && <Scrubber node={n} color="#cccddd" />}
      <small>{facts.bpm ? facts.tempo : ''}</small><small>{facts.key}</small>
      <button aria-label={`Details for ${n.title}`} onClick={() => openDetails(n)}><IconDots /></button>
    </div>;
  }
  return <div className="st-discover">
    <aside>
      <div className="st-heading"><img src={pack} alt="" /><div><h2>{name}</h2><small>Sample pack</small><small>{sound.length} samples</small></div></div>
      {sound.slice(0, packLimit).map(n => row(n, false))}
      {sound.length > packLimit && <button className="st-more" onClick={() => setPackLimit(n => n + 50)}>Show more samples</button>}
    </aside>
    <section>
      <div className="st-hero">
        <h1>Find a sound</h1>
        <form onSubmit={e => { e.preventDefault(); run(query); }}>
          <IconSearch /><input placeholder="Search by sound, key or BPM" aria-label="Find a sound" value={query} onChange={e => setQuery(e.target.value)} />
          <button aria-label="Search sounds"><IconArrowRight /></button>
        </form>
        <div>Try {suggestions.map(term => <button key={term} onClick={() => run(term)}>{term}</button>)}</div>
      </div>
      <h2>{submitted ? 'Search results' : related.length >= 4 ? 'Made for this mix' : 'From your library'}</h2>
      {submitted && <button className="st-clear" onClick={() => run('')}>Clear search</button>}
      {matches.length === 0 && <p>No matching sounds. Try another key, tempo or tag.</p>}
      <div className="st-picks">{picks.map(n => <article key={n.id}>
        <button onClick={() => choose(n)}><Art node={n} /><strong title={n.title}>{n.title}</strong></button>
        <PlayButton node={n} onPlay={() => choose(n)} />
      </article>)}</div>
      {more.length > 0 && <h2>{submitted ? 'More matches' : `Similar to ${focus.title}`}</h2>}
      {more.map(n => row(n, true))}
      {submitted && matches.length > limit && <button className="st-more" onClick={() => setLimit(n => n + 20)}>
        Show more matches ({matches.length - limit} left)
      </button>}
      {!submitted && !related.length && <small>No connections yet for this sound.</small>}
    </section>
  </div>;
}
