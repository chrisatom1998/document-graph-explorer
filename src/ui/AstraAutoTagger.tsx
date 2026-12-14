import { useEffect, useMemo, useState } from 'react';
import { AIRGAP } from '../airgap';
import { useGraphStore } from '../store/graphStore';
import { useSettingsStore } from '../store/settingsStore';
import { useAstraTags } from '../store/astraTags';
import { ASTRA_TOGETHER, AstraSignedOutError, astraSession, astraTogether } from '../ai/astraTagCheck';
import { prepareAstraClip, sendAstraClip } from '../ai/astraTagRun';
import './MusicBackgroundStatus.css';

/** Errors that would fail every file the same way: stop the run instead of asking for the whole library. */
const STOPS_RUN = /not set up|not allowed|out of credit|Network error|daily limit|busy|Sign in/;

/** After OpenAI says it is busy, wait this long before sending a smaller group. */
const BUSY_PAUSE_MS = 5000;

/** With Astra turned on, this browser signed in and the app online, tag every fully analysed audio file once, a few at a time. */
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
  // How many files go out together. Halved when OpenAI says it is busy, back to full on the next sign-in or retry.
  const [together, setTogether] = useState(ASTRA_TOGETHER);
  // Set after a busy answer: nothing is sent until then, whatever else changes meanwhile.
  const [pausedUntil, setPausedUntil] = useState(0);
  useEffect(() => {
    if (!pausedUntil) return;
    const timer = setTimeout(() => setPausedUntil(0), Math.max(0, pausedUntil - Date.now()));
    return () => clearTimeout(timer);
  }, [pausedUntil]);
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
  const enabled = wanted && signedIn && session?.remaining !== 0 && phase === 'ready' && !stopped && !pausedUntil;
  const queue = useMemo(() => enabled
    ? nodes.filter(n => n.audio && n.audio.stage !== 'preview' && !results[n.id] && !failed.has(n.id))
    : [], [enabled, nodes, results, failed]);
  // A few files at a time: Astra answers in seconds, so the wait is mostly the line.
  const room = session?.remaining ?? ASTRA_TOGETHER;
  const batchKey = queue.slice(0, Math.max(1, Math.min(together, room))).map(n => n.id).join('\n');
  // Keyed by ids: the graph re-renders often during analysis, and restarting would ask about the same files twice.
  useEffect(() => {
    const ids = batchKey ? batchKey.split('\n') : [];
    let batch = useGraphStore.getState().nodes.filter(n => ids.includes(n.id));
    if (!batch.length) return;
    const controller = new AbortController();
    setCurrent(batch.map(n => n.title).join(', '));
    // Every clip is read first and then all are sent in the same moment, under one group id.
    const group = async () => {
      // Another tab may have used some of today's files: ask again now that this tab holds the lock.
      const live = await astraSession(controller.signal);
      if (live.signedIn && live.remaining !== undefined) {
        // The answers update the stored count; storing it here too would restart this very group.
        if (live.remaining === 0) useAstraTags.getState().setSession(live);
        batch = batch.slice(0, live.remaining);
      }
      const clips = await Promise.allSettled(batch.map(n => prepareAstraClip(n, controller.signal)));
      const ready = clips.filter(c => c.status === 'fulfilled').length;
      const id = crypto.randomUUID();
      return Promise.allSettled(clips.map(c => c.status === 'fulfilled'
        ? sendAstraClip(c.value, controller.signal, { size: ready, id })
        : Promise.reject(c.reason as Error)));
    };
    void astraTogether(group, controller.signal)
      .then(outcomes => {
        if (controller.signal.aborted) return;
        const store = useAstraTags.getState();
        const broken: string[] = [];
        let stop = '', signedOut = false, busy = false;
        outcomes.forEach((outcome, i) => {
          const node = batch[i];
          if (outcome.status === 'fulfilled') {
            const { result, remaining, limit } = outcome.value;
            store.saveResult(node.id, result);
            store.setSession({ available: true, signedIn: true, limit: limit ?? store.session?.limit, remaining });
            return;
          }
          const e: unknown = outcome.reason;
          const message = e instanceof Error ? e.message : 'Astra failed.';
          if (e instanceof AstraSignedOutError) signedOut = true;
          else if (batch.length > 1 && /busy/.test(message)) busy = true;
          else if (STOPS_RUN.test(message)) stop ||= message;
          else broken.push(node.id);
        });
        if (signedOut) store.setSession({ available: true, signedIn: false });
        else if (stop) setStopped(stop);
        // Busy files stay in the line and go again in a smaller group.
        else if (busy) { setTogether(Math.ceil(batch.length / 2)); setPausedUntil(Date.now() + BUSY_PAUSE_MS); }
        if (broken.length) setFailed(prev => new Set([...prev, ...broken]));
      })
      .catch(() => undefined)
      .finally(() => { if (!controller.signal.aborted) setCurrent(''); });
    return () => controller.abort();
  }, [batchKey, together]);
  // Signing in again or switching Astra back on retries after a stop.
  useEffect(() => { setStopped(''); setFailed(new Set()); setTogether(ASTRA_TOGETHER); setPausedUntil(0); }, [signedIn, consent]);
  if (stopped && wanted && signedIn) return <aside className="music-background-status" aria-label="Astra tagging">
    <div role="alert"><strong>Astra tagging stopped</strong><p>{stopped} Tags come from this device until it is fixed.</p></div>
    <div className="music-background-status-actions"><button onClick={() => { setStopped(''); setTogether(ASTRA_TOGETHER); }}>Try again</button></div>
  </aside>;
  if (!queue.length) return null;
  return <aside className="music-background-status" aria-label="Astra tagging">
    <div role="status"><strong>Astra is tagging {queue.length} {queue.length === 1 ? 'file' : 'files'}</strong>
      <p>{current ? `Listening to ${current}. ` : ''}Only the first 30 seconds of each file are sent, through this site’s server.</p></div>
    <div className="music-background-status-actions"><button onClick={() => useAstraTags.getState().setConsent('off')}>Turn Astra off</button></div>
  </aside>;
}
