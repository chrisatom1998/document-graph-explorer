import { useEffect, useMemo, useState } from 'react';
import { AIRGAP } from '../airgap';
import { useGraphStore } from '../store/graphStore';
import { useSettingsStore } from '../store/settingsStore';
import { useAstraTags } from '../store/astraTags';
import { AstraSignedOutError } from '../ai/astraTagCheck';
import { runAstraForNode } from '../ai/astraTagRun';
import './MusicBackgroundStatus.css';

/** Errors that would fail every file the same way: stop the run instead of asking for the whole library. */
const STOPS_RUN = /not set up|not allowed|out of credit|Network error|daily limit|busy|Sign in/;

/** With Astra turned on, this browser signed in and the app online, tag every fully analysed audio file once, one at a time. */
export default function AstraAutoTagger() {
  const nodes = useGraphStore(s => s.nodes);
  const phase = useGraphStore(s => s.phase);
  const offline = useSettingsStore(s => s.offlineMode);
  const consent = useAstraTags(s => s.consent);
  const results = useAstraTags(s => s.results);
  const session = useAstraTags(s => s.session);
  const refreshSession = useAstraTags(s => s.refreshSession);
  const [current, setCurrent] = useState('');
  const [stopped, setStopped] = useState('');
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const wanted = !AIRGAP && consent === 'on' && !offline;
  const signedIn = session?.signedIn === true;
  // Only someone who already turned Astra on makes this browser ask the server at start-up.
  useEffect(() => { if (wanted && !session) void refreshSession(); }, [wanted, session, refreshSession]);
  // The day's allowance comes back at midnight UTC: ask the server again then instead of staying stopped.
  const usedUp = wanted && signedIn && session?.remaining === 0;
  useEffect(() => {
    if (!usedUp) return;
    const now = new Date();
    const midnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
    const timer = setTimeout(() => void refreshSession(), midnight - now.getTime() + 5000);
    return () => clearTimeout(timer);
  }, [usedUp, refreshSession]);
  const enabled = wanted && signedIn && session?.remaining !== 0 && phase === 'ready' && !stopped;
  const queue = useMemo(() => enabled
    ? nodes.filter(n => n.audio && n.audio.stage !== 'preview' && !results[n.id] && !failed.has(n.id))
    : [], [enabled, nodes, results, failed]);
  // Keyed by id: the graph re-renders often during analysis, and restarting would ask about the same file twice.
  const nextId = queue[0]?.id;
  useEffect(() => {
    const next = nextId ? useGraphStore.getState().nodes.find(n => n.id === nextId) : undefined;
    if (!next) return;
    const controller = new AbortController();
    setCurrent(next.title);
    void runAstraForNode(next, controller.signal)
      .then(({ result, remaining, limit }) => {
        if (controller.signal.aborted) return;
        const store = useAstraTags.getState();
        store.saveResult(next.id, result);
        store.setSession({ available: true, signedIn: true, limit: limit ?? store.session?.limit, remaining });
      })
      .catch((e: unknown) => {
        if (controller.signal.aborted) return;
        const message = e instanceof Error ? e.message : 'Astra failed.';
        if (e instanceof AstraSignedOutError) useAstraTags.getState().setSession({ available: true, signedIn: false });
        else if (STOPS_RUN.test(message)) setStopped(message);
        else setFailed(prev => new Set(prev).add(next.id));
      })
      .finally(() => { if (!controller.signal.aborted) setCurrent(''); });
    return () => controller.abort();
  }, [nextId]);
  // Signing in again or switching Astra back on retries after a stop.
  useEffect(() => { setStopped(''); setFailed(new Set()); }, [signedIn, consent]);
  if (stopped && wanted && signedIn) return <aside className="music-background-status" aria-label="Astra tagging">
    <div role="alert"><strong>Astra tagging stopped</strong><p>{stopped} Tags come from this device until it is fixed.</p></div>
    <div className="music-background-status-actions"><button onClick={() => setStopped('')}>Try again</button></div>
  </aside>;
  if (!queue.length) return null;
  return <aside className="music-background-status" aria-label="Astra tagging">
    <div role="status"><strong>Astra is tagging {queue.length} {queue.length === 1 ? 'file' : 'files'}</strong>
      <p>{current ? `Listening to ${current}. ` : ''}Only the first 30 seconds of each file are sent, through this site’s server.</p></div>
    <div className="music-background-status-actions"><button onClick={() => useAstraTags.getState().setConsent('off')}>Turn Astra off</button></div>
  </aside>;
}
