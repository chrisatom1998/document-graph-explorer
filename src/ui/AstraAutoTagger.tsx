import { useEffect, useMemo, useState } from 'react';
import { AIRGAP } from '../airgap';
import { useGraphStore } from '../store/graphStore';
import { useSettingsStore } from '../store/settingsStore';
import { astraResultFor, MAX_ASTRA_RESULTS, useAstraTags } from '../store/astraTags';
import { runAstraForNode } from '../ai/astraTagRun';
import './MusicBackgroundStatus.css';

/** Errors that would fail every file the same way: stop the run instead of spending through the whole library. */
const STOPS_RUN = /rejected the API key|out of credit|Network error|HTTP 4(01|02|03)/;

/** With consent, a key and the app online, check fully analysed files one at a time up to the cache limit. */
export default function AstraAutoTagger() {
  const nodes = useGraphStore(s => s.nodes);
  const phase = useGraphStore(s => s.phase);
  const apiKey = useSettingsStore(s => s.openRouterKey);
  const offline = useSettingsStore(s => s.offlineMode);
  const consent = useAstraTags(s => s.consent);
  const results = useAstraTags(s => s.results);
  const [current, setCurrent] = useState('');
  const [stopped, setStopped] = useState('');
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const enabled = !AIRGAP && consent === 'on' && apiKey.trim() !== '' && !offline && phase === 'ready' && !stopped;
  // Never request more files than we can keep. Otherwise eviction would put the
  // first file back on the paid queue as soon as we finish the last one.
  const { queue, limited } = useMemo(() => {
    if (!enabled) return { queue: [], limited: false };
    let remaining = MAX_ASTRA_RESULTS;
    const pending = nodes.filter(n => {
      if (!n.audio) return false;
      if (astraResultFor(results, n.id, n.audio)) { remaining--; return false; }
      return n.audio.stage !== 'preview' && !failed.has(JSON.stringify([n.id, n.audio.recognition?.audioFingerprint]));
    });
    return { queue: pending.slice(0, Math.max(0, remaining)), limited: pending.length > remaining };
  }, [enabled, nodes, results, failed]);
  // Ignore unrelated graph re-renders but invalidate a changed recording.
  const nextId = queue[0]?.id;
  const fingerprint = queue[0]?.audio?.recognition?.audioFingerprint;
  useEffect(() => {
    const next = nextId ? useGraphStore.getState().nodes.find(n => n.id === nextId) : undefined;
    if (!next || next.audio?.recognition?.audioFingerprint !== fingerprint) return;
    const controller = new AbortController();
    setCurrent(next.title);
    void runAstraForNode(next, apiKey, controller.signal)
      .then(result => { if (!controller.signal.aborted) useAstraTags.getState().saveResult(next.id, result); })
      .catch((e: unknown) => {
        if (controller.signal.aborted) return;
        const message = e instanceof Error ? e.message : 'Astra failed.';
        if (STOPS_RUN.test(message)) setStopped(message);
        else setFailed(prev => new Set(prev).add(JSON.stringify([next.id, fingerprint])));
      })
      .finally(() => { if (!controller.signal.aborted) setCurrent(''); });
    return () => controller.abort();
  }, [nextId, fingerprint, apiKey]);
  // A new key or switching Astra back on retries after a stop.
  useEffect(() => { setStopped(''); setFailed(new Set()); }, [apiKey, consent]);
  if (stopped && consent === 'on') return <aside className="music-background-status" aria-label="Astra tagging">
    <div role="alert"><strong>Astra tagging stopped</strong><p>{stopped} Tags come from this device until it is fixed.</p></div>
    <div className="music-background-status-actions"><button onClick={() => setStopped('')}>Try again</button></div>
  </aside>;
  if (!queue.length) return limited ? <aside className="music-background-status" aria-label="Astra tagging">
    <div role="status">Astra has reached the {MAX_ASTRA_RESULTS.toLocaleString()}-file limit. Other files use local tags.</div>
    <div className="music-background-status-actions"><button onClick={() => useAstraTags.getState().setConsent('off')}>Turn Astra off</button></div>
  </aside> : null;
  return <aside className="music-background-status" aria-label="Astra tagging">
    <div role="status"><strong>Astra is tagging {queue.length} {queue.length === 1 ? 'file' : 'files'}</strong>
      <p>{current ? `Listening to ${current}. ` : ''}Each check sends tag names and up to 30 seconds of audio, about 1 to 2¢ on your OpenRouter key.</p></div>
    <div className="music-background-status-actions"><button onClick={() => useAstraTags.getState().setConsent('off')}>Turn Astra off</button></div>
  </aside>;
}
