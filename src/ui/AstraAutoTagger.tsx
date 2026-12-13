import { useEffect, useMemo, useState } from 'react';
import { AIRGAP } from '../airgap';
import { useGraphStore } from '../store/graphStore';
import { useSettingsStore } from '../store/settingsStore';
import { ASTRA_STORAGE_WARNING, astraPending, astraSlot, MAX_ASTRA_RESULTS, useAstraTags } from '../store/astraTags';
import { runAstraForNode } from '../ai/astraTagRun';
import { AstraValidationError } from '../ai/astraTagCheck';
import { isAstraEligible } from '../audio/astraEligibility';
import './MusicBackgroundStatus.css';

/** Errors that would fail every file the same way: stop the run instead of spending through the whole library. */
const STOPS_RUN = /not set up|not allowed|rejected your API key|out of credit|Network error|busy|Sign in|OpenAI HTTP|Astra could not tag|Astra took too long|Astra returned an invalid tag list|Astra did not return an answer/i;

/** Check eligible files serially with the signed-in session, up to the daily and local cache limits. */
export default function AstraAutoTagger() {
  const nodes = useGraphStore(s => s.nodes);
  const phase = useGraphStore(s => s.phase);
  const offline = useSettingsStore(s => s.offlineMode);
  const consent = useAstraTags(s => s.consent);
  const storageIssue = useAstraTags(s => s.storageIssue);
  const mode = useAstraTags(s => s.mode);
  const localShort = useAstraTags(s => s.localShort);
  const results = useAstraTags(s => s.results);
  const session = useAstraTags(s => s.session);
  const sessionDay = useAstraTags(s => s.sessionDay);
  const refreshSession = useAstraTags(s => s.refreshSession);
  const [current, setCurrent] = useState<{ id: string; fingerprint?: string }>();
  const [stopped, setStopped] = useState('');
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const wanted = !AIRGAP && consent === 'on' && !offline && !storageIssue;
  const signedIn = session?.available === true && session.signedIn;
  // A browser that has not opted in makes no request at startup.
  useEffect(() => { if (wanted && !session) void refreshSession(); }, [wanted, session, refreshSession]);
  const usedUp = wanted && signedIn && session?.remaining === 0;
  useEffect(() => {
    if (!usedUp) return;
    const now = new Date();
    if (sessionDay < Math.floor(now.getTime() / 86400000)) {
      void refreshSession();
      return;
    }
    const midnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
    const timer = setTimeout(() => void refreshSession(), midnight - now.getTime() + 5000);
    return () => clearTimeout(timer);
  }, [usedUp, sessionDay, refreshSession]);
  const enabled = wanted && signedIn && !stopped;
  const { queue, limited } = useMemo(() => enabled && phase === 'ready'
    ? astraPending(nodes, { results, mode, localShort }, failed)
    : { queue: [], limited: false }, [enabled, phase, nodes, results, failed, mode, localShort]);
  // A dispatched check already has a reserved slot, so it leaves the queue.
  // The last reply can exhaust the quota just before its caller saves it.
  // Preserve that request through this transition and unrelated imports.
  const sent = enabled && current && (results[current.id]?.attempted || usedUp)
    ? nodes.find(n => n.id === current.id && n.fileType === 'audio' && n.audio && n.audio.stage !== 'preview' &&
      n.audio.recognition?.audioFingerprint === current.fingerprint && isAstraEligible(n.audio.durationSeconds, mode, localShort))
    : undefined;
  const nextFile = sent ?? (usedUp ? undefined : queue[0]);
  const nextId = nextFile?.id;
  const fingerprint = nextFile?.audio?.recognition?.audioFingerprint;
  useEffect(() => {
    const next = nextId ? useGraphStore.getState().nodes.find(n => n.id === nextId) : undefined;
    if (!next || next.audio?.recognition?.audioFingerprint !== fingerprint ||
        astraSlot(useAstraTags.getState().results, mode, next.id, next.audio)) return;
    const controller = new AbortController();
    setCurrent({ id: next.id, fingerprint });
    void runAstraForNode(next, controller.signal, 'automatic')
      .then(result => { if (!controller.signal.aborted) useAstraTags.getState().saveResult(next.id, result); })
      .catch((e: unknown) => {
        if (controller.signal.aborted) return;
        const message = e instanceof Error ? e.message : 'Astra failed.';
        if (/daily limit/i.test(message)) {
          // A different tab may have used the last slot since our session check.
          const state = useAstraTags.getState();
          if (state.session?.signedIn) state.setSession({ ...state.session, remaining: 0 });
        } else if (e instanceof AstraValidationError || STOPS_RUN.test(message)) setStopped(message);
        else setFailed(prev => new Set(prev).add(JSON.stringify([next.id, fingerprint])));
      })
      .finally(() => { if (!controller.signal.aborted) setCurrent(undefined); });
    return () => { controller.abort(); setCurrent(undefined); };
  }, [nextId, fingerprint, mode]);
  // Signing in again or switching Astra back on retries after a stop.
  useEffect(() => { setStopped(''); setFailed(new Set()); }, [signedIn, consent]);
  if (storageIssue && !AIRGAP) return <aside className="music-background-status" aria-label="Astra tagging">
    <div role="alert">{ASTRA_STORAGE_WARNING}</div>
    <div className="music-background-status-actions">
      <button onClick={() => useAstraTags.setState({ storageIssue: false })}>Dismiss</button>
    </div>
  </aside>;
  if (stopped && wanted && signedIn) return <aside className="music-background-status" aria-label="Astra tagging">
    <div role="alert"><strong>Astra tagging stopped</strong><p>{stopped} Tags come from this device until it is fixed.</p></div>
    <div className="music-background-status-actions">
      <button onClick={() => setStopped('')}>Continue with remaining files</button>
      <button onClick={() => useAstraTags.getState().setConsent('off')}>Turn Astra off</button>
    </div>
  </aside>;
  if (usedUp && !sent && queue.length) return <aside className="music-background-status" aria-label="Astra tagging">
    <div role="status">Astra has reached today’s limit. Automatic tagging resumes after midnight UTC.</div>
    <div className="music-background-status-actions"><button onClick={() => useAstraTags.getState().setConsent('off')}>Turn Astra off</button></div>
  </aside>;
  const count = Math.max(sent ? 1 : 0, Math.min(queue.length + (sent ? 1 : 0), session?.remaining ?? Infinity));
  if (!count) return limited ? <aside className="music-background-status" aria-label="Astra tagging">
    <div role="status">Astra has reached the {MAX_ASTRA_RESULTS.toLocaleString()}-file limit. Other files use local tags.</div>
    <div className="music-background-status-actions"><button onClick={() => useAstraTags.getState().setConsent('off')}>Turn Astra off</button></div>
  </aside> : null;
  return <aside className="music-background-status" aria-label="Astra tagging">
    <div role="status"><strong>Astra is tagging {count} {count === 1 ? 'file' : 'files'}</strong>
      <p>{current && nextFile ? `Listening to ${nextFile.title}. ` : ''}{mode !== 'review'
        ? `This site’s server sends OpenAI up to 30 seconds of audio only. Budget about ${mode === 'catalog' ? 21 : 10}¢ per file at the output limit.`
        : 'This site’s server sends OpenAI tag names and up to 30 seconds of audio for review. Estimate about 2¢ per file.'}</p></div>
    <div className="music-background-status-actions"><button onClick={() => useAstraTags.getState().setConsent('off')}>Turn Astra off</button></div>
  </aside>;
}
