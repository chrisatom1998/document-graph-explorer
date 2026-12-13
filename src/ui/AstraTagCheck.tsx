import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { AIRGAP } from '../airgap';
import type { DocNode } from '../model/types';
import { isAstraEligible } from '../audio/astraEligibility';
import { DEFAULT_ASTRA_LABELS, SHORT_ASTRA_LABEL } from '../audio/primarySounds';
import { SHORT_CLIP_MAX_SECONDS } from '../audio/shortClipModel';
import { useGraphStore } from '../store/graphStore';
import { useSettingsStore } from '../store/settingsStore';
import { ASTRA_STORAGE_WARNING, activeAstraResult, astraPending, astraSlot, MAX_ASTRA_RESULTS, useAstraTags } from '../store/astraTags';
import { ASTRA_MODEL, ASTRA_SECONDS, AstraSignedOutError, astraSignIn, astraSignOut, estimateAstraCost, formatCost, type AstraSession } from '../ai/astraTagCheck';
import { runAstraForNode } from '../ai/astraTagRun';

const LIMIT = MAX_ASTRA_RESULTS.toLocaleString('en-US');
const SELECTED = DEFAULT_ASTRA_LABELS.join(' and ');
export const ASTRA_NOTE = `When enabled, Astra automatically tags eligible files already in your library and future uploads, up to ${LIMIT} active files. OpenAI bills your account. Actual charges depend on token usage and pricing.`;

export const ASTRA_KEY_NOTE = 'Your OpenAI key goes to this site’s server once at sign-in. The server seals it in an encrypted cookie that page scripts cannot read. The app keeps no copy in local storage or on the server.';

function AstraSignIn({ offline, button }: { offline: boolean; button: string }) {
  const [code, setCode] = useState('');
  const [signingIn, setSigningIn] = useState(false);
  const [error, setError] = useState('');
  const note = useId();
  const signIn = async (event: FormEvent) => {
    event.preventDefault();
    if (signingIn || offline || !code.trim()) return;
    setSigningIn(true);
    setError('');
    setCode('');
    try {
      const state = useAstraTags.getState();
      // A new key could bill a different account. Pause any previous grant
      // before the server can issue the new session cookie.
      if (state.consent === 'on') state.setConsent('off');
      state.setSession(await astraSignIn(code));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Sign-in failed.');
    } finally {
      setSigningIn(false);
    }
  };
  return <form aria-label="Astra tagging" className="astra-check" onSubmit={event => void signIn(event)}>
    <p id={note} className="sound-tags__note"><strong>Optional Astra tagging.</strong> Sign in with your own OpenAI API key.
      {' '}{ASTRA_KEY_NOTE} Signing in sends no audio. You can review the cost and choose whether to enable tagging next.</p>
    <input type="password" className="astra-check__code" aria-label="OpenAI API key for Astra" aria-describedby={note}
      placeholder="sk-…" autoComplete="off" spellCheck={false} value={code}
      disabled={offline || signingIn} onChange={event => setCode(event.target.value)} />{' '}
    <button type="submit" className={button} disabled={offline || signingIn || !code.trim()}>{signingIn ? 'Signing in…' : 'Sign in'}</button>
    {offline && <p className="sound-tags__note">Sign-in is paused in offline mode.</p>}
    {error && <p role="alert" className="sound-tags__note">{error}</p>}
  </form>;
}

/** One disclosure and one opt-in for both the clip inspector and Settings. */
export function AstraSettings({ compact = false }: { compact?: boolean }) {
  const offline = useSettingsStore(s => s.offlineMode);
  const session = useAstraTags(s => s.session);
  const refreshSession = useAstraTags(s => s.refreshSession);
  const on = useAstraTags(s => s.consent === 'on');
  const setConsent = useAstraTags(s => s.setConsent);
  useEffect(() => {
    if (!AIRGAP && !offline && !session) void refreshSession();
  }, [offline, session, refreshSession]);
  if (AIRGAP) return null;
  const button = compact ? 'music-status__action' : 'settings-btn';
  if (session?.available && session.signedIn) return <AstraControls button={button} offline={offline} session={session} />;
  // A grant and saved tags can survive a reload without a server. Revoking
  // them locally must never require a session check or another sign-in.
  if (!session?.available && !on) return null;
  return <>
    {on && <div className="sound-tags__note">
      Astra is paused. Saved answers can still affect tags. Turn it off to use local estimates only.{' '}
      <button type="button" className={button} onClick={() => setConsent('off')}>Turn Astra off</button>
    </div>}
    {session?.available && <AstraSignIn button={button} offline={offline} />}
  </>;
}

function AstraControls({ offline, button, session }: { offline: boolean; button: string; session: AstraSession }) {
  const nodes = useGraphStore(s => s.nodes);
  const { consent, mode, localShort, allLabels, results, storageIssue, setConsent, setMode, setLocalShort, setAllLabels, setSession } = useAstraTags();
  const [signingOut, setSigningOut] = useState(false);
  const [error, setError] = useState('');
  const on = consent === 'on';
  const direct = mode !== 'review';
  const unitCost = estimateAstraCost(ASTRA_SECONDS, mode);
  const note = useId();
  const estimate = useMemo(() => {
    if (on || offline) return '';
    const { queue } = astraPending(nodes, { results, mode, localShort });
    if (!queue.length) return '';
    const cost = queue.reduce((sum, n) => sum + estimateAstraCost(n.audio!.durationSeconds, mode), 0);
    const ready = session.remaining !== undefined && queue.length > session.remaining ? 'eligible' : 'ready now';
    return `${queue.length.toLocaleString('en-US')} ${queue.length === 1 ? 'file is' : 'files are'} ${ready}, about $${cost.toFixed(2)} total.`;
  }, [on, offline, nodes, results, mode, localShort, session.remaining]);

  const signOut = async () => {
    if (signingOut) return;
    // Stop the queue immediately even if the server cannot clear the cookie.
    setConsent('off');
    setSigningOut(true);
    setError('');
    const done = !offline && await astraSignOut();
    setSigningOut(false);
    if (done) setSession({ available: true, signedIn: false });
    else setError('Could not reach the server to sign out. This browser may still be signed in. Astra is turned off here. Try Sign out again when you are online.');
  };
  return <div role="group" aria-label="Astra tagging" className="music-analysis-mode">
    <label className="settings-field">
      Astra tagging method
      <select className="settings-input" value={mode} aria-describedby={note}
        onChange={e => setMode(e.target.value === 'review' || e.target.value === 'catalog' ? e.target.value : 'primary')}>
        <option value="primary">Direct listening · audio only</option>
        <option value="catalog">Full catalog · 172 labels · audio only</option>
        <option value="review">Assisted review · audio and tags</option>
      </select>
    </label>
    {direct && <>
      {mode === 'primary' && <label className="settings-check">
        <input type="checkbox" checked={allLabels} onChange={e => setAllLabels(e.target.checked)} />
        Use Astra for the 44 benchmark labels
      </label>}
      <label className="settings-check">
        <input type="checkbox" checked={localShort} onChange={e => setLocalShort(e.target.checked)} />
        Keep clips under 10 seconds local
      </label>
    </>}
    <div id={note} className="settings-help">
      <p>{direct
        ? `This site’s server sends OpenAI ${ASTRA_MODEL} only the audio for clips up to ${ASTRA_SECONDS} seconds. File names, paths and local tags stay on this device. Budget about ${Math.ceil(unitCost * 100)}¢ per file at the output limit.`
        : `This site’s server sends OpenAI ${ASTRA_MODEL} the first ${ASTRA_SECONDS} seconds of each file and local tag names, including hints from file and folder names. File names and paths stay on this device. Estimate ${formatCost(unitCost)} per file.`}</p>
      {mode === 'catalog' && <p>Astra considers all 172 sound tags. Review new suggestions in Sounds before adding them. Hidden, manual and signal-based tags keep their usual rules.</p>}
      {mode === 'primary' && <p>{allLabels
        ? 'Astra covers 44 of the 172 catalog labels here. It found more sounds in tests and added more false tags. All other labels stay local.'
        : <>Astra replaces local estimates for {SELECTED}.
          {!localShort && ` On clips up to ${SHORT_CLIP_MAX_SECONDS} seconds, it also tags ${SHORT_ASTRA_LABEL}.`} Other labels stay local.</>} Switching label choices reuses the same answer at no extra cost.</p>}
      <p>{on ? 'Astra tagging is on. ' : 'Local tagging is free and stays on this device. '}{ASTRA_NOTE}</p>
      {session.remaining !== undefined && <p aria-live="polite">
        {session.remaining === 0
          ? 'Today’s limit is used up. Automatic tagging can resume when the daily allowance resets.'
          : `${session.remaining} left today.`}
      </p>}
      {estimate && <p aria-live="polite"><strong>{estimate}</strong></p>}
      {storageIssue && <p>{ASTRA_STORAGE_WARNING}</p>}
      <p>Changing methods pauses Astra and keeps saved answers. Files checked another way use local tags until you choose “Ask Astra again”.</p>
      {on && direct && localShort && <p>Including short clips again will also pause Astra until you turn it back on.</p>}
      {offline && <p>Astra is paused in offline mode.</p>}
    </div>
    <div>
      <button type="button" className={button} aria-describedby={note} disabled={signingOut || (!on && offline)}
        onClick={() => { setError(''); setConsent(on ? 'off' : 'on'); }}>
        {on ? 'Turn Astra off' : consent === 'unset' ? 'Use Astra for tags' : 'Turn Astra on'}
      </button>{' '}
      {consent === 'unset' && <button type="button" className={button} onClick={() => setConsent('off')}>Keep tags on this device</button>}{' '}
      <button type="button" className={button} disabled={signingOut} onClick={() => void signOut()}>
        {signingOut ? 'Signing out…' : 'Sign out'}
      </button>
      {error && <p role="alert" className="sound-tags__note">{error}</p>}
    </div>
  </div>;
}

/** A user can explicitly replace a cached answer. Changing the method or recording never does so. */
export default function AstraTagCheck({ node }: { node: DocNode }) {
  const offline = useSettingsStore(s => s.offlineMode);
  const { consent, mode, localShort, allLabels, results, saveResult, session, setSession, setConsent } = useAstraTags();
  const slot = astraSlot(results, mode, node.id, node.audio);
  const cached = slot !== undefined;
  const active = node.audio && activeAstraResult({ consent, mode, localShort, allLabels, results }, node.id, node.audio);
  const eligible = node.fileType === 'audio' && !!node.audio && node.audio.stage !== 'preview' &&
    isAstraEligible(node.audio.durationSeconds, mode, localShort);
  const ready = useGraphStore(s => s.phase === 'ready');
  const atLimit = useGraphStore(s => !cached && s.nodes.length > MAX_ASTRA_RESULTS &&
    !astraPending(s.nodes, { results, mode, localShort }).queue.some(n => n.id === node.id));
  // The last paid response updates the daily count before the caller saves it.
  // A zero balance blocks new submissions and must not cancel that response.
  const canRun = !AIRGAP && consent === 'on' && session?.available && session.signedIn && !offline && ready && eligible && !atLimit;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  useEffect(() => {
    setBusy(false); setError('');
    return () => { request.current?.abort(); request.current = null; };
  }, [node.id, node.audio?.recognition?.audioFingerprint, mode, canRun]);
  if (AIRGAP) return null;
  if (!session?.available || !session.signedIn) return <AstraSettings compact />;
  const cost = formatCost(estimateAstraCost(node.audio?.durationSeconds ?? ASTRA_SECONDS, mode));
  const run = async () => {
    if (request.current || !canRun || session.remaining === 0) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true); setError('');
    try {
      const fresh = await runAstraForNode(node, controller.signal);
      if (!controller.signal.aborted) saveResult(node.id, fresh);
    } catch (e) {
      if (controller.signal.aborted) return;
      if (e instanceof AstraSignedOutError) {
        setConsent('off');
        setSession({ available: true, signedIn: false });
      } else setError(e instanceof Error ? e.message : 'Astra check failed.');
    } finally {
      if (request.current === controller) { request.current = null; setBusy(false); }
    }
  };
  return <div className="astra-check">
    <AstraSettings compact />
    {consent === 'on' && !eligible && <p className="sound-tags__note">This clip stays local under your current settings.</p>}
    {consent === 'on' && eligible && atLimit && <p className="sound-tags__note">This clip is outside the {LIMIT}-file limit.</p>}
    {consent === 'on' && eligible && cached && !active && <p className="sound-tags__note">
      {results[slot].attempted
        ? 'An Astra check started for this clip. Local tags stay in place until it answers. If the check was interrupted, asking again may cost extra.'
        : 'The saved answer uses different audio or settings. Local tags stay in place until you ask again.'}
    </p>}
    {canRun && <button type="button" className="music-status__action" disabled={busy || session.remaining === 0} onClick={() => void run()}>
      {busy ? 'Asking Astra…' : cached ? `Ask Astra again (${cost})` : `Ask Astra now (${cost})`}
    </button>}
    {busy && <button type="button" className="music-status__action" onClick={() => { request.current?.abort(); request.current = null; setBusy(false); }}>Stop</button>}
    {error && <p role="alert" className="sound-tags__note">{error}</p>}
  </div>;
}
