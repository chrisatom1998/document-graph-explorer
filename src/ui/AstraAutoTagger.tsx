import { useEffect, useMemo, useState } from 'react';
import { AIRGAP } from '../airgap';
import { useGraphStore } from '../store/graphStore';
import { useSettingsStore } from '../store/settingsStore';
import { ASTRA_STORAGE_WARNING, astraPending, astraSlot, MAX_ASTRA_RESULTS, useAstraTags } from '../store/astraTags';
import { runAstraForNode } from '../ai/astraTagRun';
import { isAstraEligible } from '../audio/astraEligibility';
import './MusicBackgroundStatus.css';

/** Errors that would fail every file the same way: stop the run instead of spending through the whole library. */
const STOPS_RUN = /rejected the API key|out of credit|Network error|OpenRouter HTTP|Astra took too long|Astra returned an invalid tag list|Astra did not return an answer/;

/** With consent, a key and the app online, check fully analysed files one at a time up to the cache limit. */
export default function AstraAutoTagger() {
  const nodes = useGraphStore(s => s.nodes);
  const phase = useGraphStore(s => s.phase);
  const apiKey = useSettingsStore(s => s.openRouterKey);
  const offline = useSettingsStore(s => s.offlineMode);
  const consent = useAstraTags(s => s.consent);
  const storageIssue = useAstraTags(s => s.storageIssue);
  const mode = useAstraTags(s => s.mode);
  const localShort = useAstraTags(s => s.localShort);
  const results = useAstraTags(s => s.results);
  const [current, setCurrent] = useState<{ id: string; fingerprint?: string }>();
  const [stopped, setStopped] = useState('');
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const enabled = !AIRGAP && consent === 'on' && apiKey.trim() !== '' && !offline && !stopped;
  const { queue, limited } = useMemo(() => enabled && phase === 'ready'
    ? astraPending(nodes, { results, mode, localShort }, failed)
    : { queue: [], limited: false }, [enabled, phase, nodes, results, failed, mode, localShort]);
  // A dispatched check already has a reserved slot, so it leaves the queue.
  // Let it finish through an unrelated import but abort on removal or opt-out.
  const sent = enabled && current && results[current.id]?.attempted
    ? nodes.find(n => n.id === current.id && n.fileType === 'audio' && n.audio && n.audio.stage !== 'preview' &&
      n.audio.recognition?.audioFingerprint === current.fingerprint && isAstraEligible(n.audio.durationSeconds, mode, localShort))
    : undefined;
  const nextId = (sent ?? queue[0])?.id;
  const fingerprint = (sent ?? queue[0])?.audio?.recognition?.audioFingerprint;
  useEffect(() => {
    const next = nextId ? useGraphStore.getState().nodes.find(n => n.id === nextId) : undefined;
    if (!next || next.audio?.recognition?.audioFingerprint !== fingerprint ||
        astraSlot(useAstraTags.getState().results, mode, next.id, next.audio)) return;
    const controller = new AbortController();
    setCurrent({ id: next.id, fingerprint });
    void runAstraForNode(next, apiKey, controller.signal, 'automatic')
      .then(result => { if (!controller.signal.aborted) useAstraTags.getState().saveResult(next.id, result); })
      .catch((e: unknown) => {
        if (controller.signal.aborted) return;
        const message = e instanceof Error ? e.message : 'Astra failed.';
        if (STOPS_RUN.test(message)) setStopped(message);
        else setFailed(prev => new Set(prev).add(JSON.stringify([next.id, fingerprint])));
      })
      .finally(() => { if (!controller.signal.aborted) setCurrent(undefined); });
    return () => { controller.abort(); setCurrent(undefined); };
  }, [nextId, fingerprint, apiKey, mode]);
  // A new key or switching Astra back on retries after a stop.
  useEffect(() => { setStopped(''); setFailed(new Set()); }, [apiKey, consent]);
  if (storageIssue && !AIRGAP) return <aside className="music-background-status" aria-label="Astra tagging">
    <div role="alert">{ASTRA_STORAGE_WARNING}</div>
    <div className="music-background-status-actions">
      <button onClick={() => useAstraTags.setState({ storageIssue: false })}>Dismiss</button>
    </div>
  </aside>;
  if (stopped && consent === 'on') return <aside className="music-background-status" aria-label="Astra tagging">
    <div role="alert"><strong>Astra tagging stopped</strong><p>{stopped} Tags come from this device until it is fixed.</p></div>
    <div className="music-background-status-actions">
      <button onClick={() => setStopped('')}>Continue with remaining files</button>
      <button onClick={() => useAstraTags.getState().setConsent('off')}>Turn Astra off</button>
    </div>
  </aside>;
  const count = queue.length + (sent ? 1 : 0);
  if (!count) return limited ? <aside className="music-background-status" aria-label="Astra tagging">
    <div role="status">Astra has reached the {MAX_ASTRA_RESULTS.toLocaleString()}-file limit. Other files use local tags.</div>
    <div className="music-background-status-actions"><button onClick={() => useAstraTags.getState().setConsent('off')}>Turn Astra off</button></div>
  </aside> : null;
  return <aside className="music-background-status" aria-label="Astra tagging">
    <div role="status"><strong>Astra is tagging {count} {count === 1 ? 'file' : 'files'}</strong>
      <p>{current ? `Listening to ${(sent ?? queue[0]).title}. ` : ''}{mode !== 'review'
        ? `OpenRouter sends OpenAI up to 30 seconds of audio only. Budget about ${mode === 'catalog' ? 21 : 10}¢ per file at the output limit.`
        : 'OpenRouter sends OpenAI tag names and up to 30 seconds of audio for review. Estimate about 2¢ per file.'}</p></div>
    <div className="music-background-status-actions"><button onClick={() => useAstraTags.getState().setConsent('off')}>Turn Astra off</button></div>
  </aside>;
}
