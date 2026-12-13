import { useEffect, useMemo, useState } from 'react';
import { AIRGAP } from '../airgap';
import { useGraphStore } from '../store/graphStore';
import { useSettingsStore } from '../store/settingsStore';
import { useAstraTags } from '../store/astraTags';
import { runAstraForNode } from '../ai/astraTagRun';
import { astraCredential } from '../ai/astraTagCheck';
import './MusicBackgroundStatus.css';

/** Errors that would fail every file the same way: stop the run instead of spending through the whole library. */
const STOPS_RUN = /rejected the API key|out of credit|Network error|HTTP 4(01|02|03)/;

/** With Astra turned on, a key set and the app online, tag every fully analysed audio file once, one at a time. */
export default function AstraAutoTagger() {
  const nodes = useGraphStore(s => s.nodes);
  const phase = useGraphStore(s => s.phase);
  const openRouterKey = useSettingsStore(s => s.openRouterKey);
  const openaiKey = useAstraTags(s => s.openaiKey);
  const credential = astraCredential(openaiKey, openRouterKey);
  const apiKey = credential ? `${credential.provider}:${credential.apiKey}` : '';
  const offline = useSettingsStore(s => s.offlineMode);
  const consent = useAstraTags(s => s.consent);
  const results = useAstraTags(s => s.results);
  const [current, setCurrent] = useState('');
  const [stopped, setStopped] = useState('');
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const enabled = !AIRGAP && consent === 'on' && apiKey.trim() !== '' && !offline && phase === 'ready' && !stopped;
  const queue = useMemo(() => enabled
    ? nodes.filter(n => n.audio && n.audio.stage !== 'preview' && !results[n.id] && !failed.has(n.id))
    : [], [enabled, nodes, results, failed]);
  // Keyed by id: the graph re-renders often during analysis, and restarting would pay for the same file twice.
  const nextId = queue[0]?.id;
  useEffect(() => {
    const next = nextId ? useGraphStore.getState().nodes.find(n => n.id === nextId) : undefined;
    if (!next) return;
    const controller = new AbortController();
    setCurrent(next.title);
    const cred = astraCredential(useAstraTags.getState().openaiKey, useSettingsStore.getState().openRouterKey);
    if (!cred) return;
    void runAstraForNode(next, cred, controller.signal)
      .then(result => { if (!controller.signal.aborted) useAstraTags.getState().saveResult(next.id, result); })
      .catch((e: unknown) => {
        if (controller.signal.aborted) return;
        const message = e instanceof Error ? e.message : 'Astra failed.';
        if (STOPS_RUN.test(message)) setStopped(message);
        else setFailed(prev => new Set(prev).add(next.id));
      })
      .finally(() => { if (!controller.signal.aborted) setCurrent(''); });
    return () => controller.abort();
  }, [nextId, apiKey]);
  // A new key or switching Astra back on retries after a stop.
  useEffect(() => { setStopped(''); setFailed(new Set()); }, [apiKey, consent]);
  if (stopped && consent === 'on') return <aside className="music-background-status" aria-label="Astra tagging">
    <div role="alert"><strong>Astra tagging stopped</strong><p>{stopped} Tags come from this device until it is fixed.</p></div>
    <div className="music-background-status-actions"><button onClick={() => setStopped('')}>Try again</button></div>
  </aside>;
  if (!queue.length) return null;
  return <aside className="music-background-status" aria-label="Astra tagging">
    <div role="status"><strong>Astra is tagging {queue.length} {queue.length === 1 ? 'file' : 'files'}</strong>
      <p>{current ? `Listening to ${current}. ` : ''}Only the first 30 seconds of each file are sent, about 1 to 2¢ each on your own key.</p></div>
    <div className="music-background-status-actions"><button onClick={() => useAstraTags.getState().setConsent('off')}>Turn Astra off</button></div>
  </aside>;
}
