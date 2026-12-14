import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AIRGAP } from '../airgap';
import type { DocNode } from '../model/types';
import { useSettingsStore } from '../store/settingsStore';
import { useAstraTags } from '../store/astraTags';
import { AstraSignedOutError, astraSignIn, astraSignOut } from '../ai/astraTagCheck';
import { runAstraForNode } from '../ai/astraTagRun';
import './ConfidentSoundSummary.css';

export const ASTRA_NOTE = 'Sends only the first 30 seconds of each file’s audio (no name or path) through this site’s server to OpenAI gpt-6.3-astra, billed to your own OpenAI account at about 1 to 2¢ per file.';
export const ASTRA_KEY_NOTE = 'Your key is sent once to this site’s server, which seals it in an encrypted cookie that page scripts cannot read. It is not saved in this browser’s storage or kept on the server.';

/**
 * Controls for Astra, shown in a sound's panel (with `node`) and in Settings (without). Tags come from this device
 * unless the site has an Astra server, the person signed in with their own OpenAI key, and turned Astra on.
 * Shows nothing where there is no server.
 */
export default function AstraTagCheck({ node }: { node?: DocNode }) {
  const offline = useSettingsStore(s => s.offlineMode);
  const consent = useAstraTags(s => s.consent);
  const setConsent = useAstraTags(s => s.setConsent);
  const saveResult = useAstraTags(s => s.saveResult);
  const session = useAstraTags(s => s.session);
  const setSession = useAstraTags(s => s.setSession);
  const refreshSession = useAstraTags(s => s.refreshSession);
  const result = useAstraTags(s => node ? s.results[node.id] : undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [code, setCode] = useState('');
  const [signingIn, setSigningIn] = useState(false);
  const request = useRef<AbortController | null>(null);
  const signedIn = session?.signedIn === true;
  useEffect(() => () => request.current?.abort(), []);
  // One same-origin question, only when a sound's panel or Settings is open and the app is allowed online.
  useEffect(() => { if (!AIRGAP && !offline && !session) void refreshSession(); }, [offline, session, refreshSession]);
  // Stop an in-flight check (before or during upload) when the clip, sign-in, offline switch or consent changes.
  useEffect(() => { request.current?.abort(); request.current = null; setBusy(false); setError(''); }, [node?.id, signedIn, offline, consent]);
  if (AIRGAP || !session?.available) return null;

  const signIn = async (event: FormEvent) => {
    event.preventDefault();
    if (signingIn || offline || !code.trim()) return;
    setSigningIn(true); setError('');
    try { setSession(await astraSignIn(code)); setCode(''); }
    catch (e) { setError(e instanceof Error ? e.message : 'Sign-in failed.'); }
    finally { setSigningIn(false); }
  };
  const signOut = async () => {
    // Turn Astra off first, and keep it off: if the server cannot be reached the cookie may still be valid,
    // and nothing should be sent again without a fresh choice.
    setConsent('off');
    if (await astraSignOut()) setSession({ available: true, signedIn: false });
    else setError('Could not reach the server to sign out, so this browser may still be signed in. Astra is turned off here. Try Sign out again when you are online.');
  };
  const run = async () => {
    if (busy || !node || !signedIn || offline || !node.audio || consent !== 'on') return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true); setError('');
    try {
      const fresh = await runAstraForNode(node, controller.signal);
      if (controller.signal.aborted) return;
      saveResult(node.id, fresh.result);
      setSession({ available: true, signedIn: true, limit: fresh.limit ?? session.limit, remaining: fresh.remaining });
    } catch (e) {
      if (controller.signal.aborted) return;
      if (e instanceof AstraSignedOutError) setSession({ available: true, signedIn: false });
      setError(e instanceof Error ? e.message : 'Astra check failed.');
    } finally {
      if (request.current === controller) { request.current = null; setBusy(false); }
    }
  };

  if (!signedIn) return <form className="astra-check" aria-label="Astra tagging" onSubmit={event => void signIn(event)}>
    <p className="sound-tags__note"><strong>Astra tagging (optional).</strong> Tags come from the models on this device. Paste your own OpenAI API key to let Astra tag your sounds too. {ASTRA_NOTE} {ASTRA_KEY_NOTE}</p>
    <input type="password" className="astra-check__code" aria-label="OpenAI API key for Astra" placeholder="sk-…" autoComplete="off" spellCheck={false} value={code}
      disabled={offline || signingIn} onChange={event => setCode(event.target.value)} />{' '}
    <button type="submit" className="music-status__action" disabled={offline || signingIn || !code.trim()}>{signingIn ? 'Signing in…' : 'Sign in'}</button>
    {offline && <p className="sound-tags__note">Sign-in is paused in offline mode.</p>}
    {error && <p role="alert" className="sound-tags__note">{error}</p>}
  </form>;

  const left = session.remaining === undefined ? '' : session.remaining > 0 ? ` ${session.remaining} left today.` : ' Today’s limit is used up.';
  return <div className="astra-check" aria-label="Astra tagging">
    {consent === 'unset' && <div role="group" aria-label="Turn on Astra tagging">
      <p className="sound-tags__note"><strong>Tag sounds with Astra?</strong> It heard better than the built-in tagger in our tests. {ASTRA_NOTE} Without it, tags come from the models on this device.</p>
      <button type="button" className="music-status__action" onClick={() => setConsent('on')}>Use Astra for tags</button>{' '}
      <button type="button" className="music-status__action" onClick={() => setConsent('off')}>Keep tags on this device</button>
    </div>}
    {consent !== 'unset' && <p className="sound-tags__note">
      {consent === 'on' ? (offline ? 'Astra tagging is paused in offline mode. ' : `Tags come from Astra once it has heard a file.${left} `) : 'Astra tagging is off; tags come from this device. '}
      <button type="button" className="music-status__action" onClick={() => setConsent(consent === 'on' ? 'off' : 'on')}>{consent === 'on' ? 'Turn Astra off' : 'Turn Astra on'}</button>
    </p>}
    {node && consent === 'on' && !offline && <button type="button" className="music-status__action" disabled={busy || !node.audio || session.remaining === 0} onClick={() => void run()} title={ASTRA_NOTE}>
      {busy ? 'Asking Astra…' : result ? 'Ask Astra again' : 'Ask Astra now'}
    </button>}
    {busy && <button type="button" className="music-status__action" onClick={() => { request.current?.abort(); setBusy(false); }}>Stop</button>}
    {' '}<button type="button" className="music-status__action" onClick={() => void signOut()}>Sign out</button>
    {error && <p role="alert" className="sound-tags__note">{error}</p>}
  </div>;
}
