import { useEffect, useRef, useState } from 'react';
import { AIRGAP } from '../airgap';
import type { DocNode } from '../model/types';
import { useSettingsStore } from '../store/settingsStore';
import { useAstraTags } from '../store/astraTags';
import { ASTRA_SECONDS, estimateAstraCost, formatCost } from '../ai/astraTagCheck';
import { runAstraForNode } from '../ai/astraTagRun';

export const ASTRA_NOTE = 'Sends only the first 30 seconds of each file’s audio (no name or path) to OpenAI gpt-6.3-astra through OpenRouter, using your OpenRouter key. About 1 to 2¢ per file.';

/** Clip-panel controls for Astra: the one-time consent, an on/off switch, and a re-check for this file. */
export default function AstraTagCheck({ node }: { node: DocNode }) {
  const apiKey = useSettingsStore(s => s.openRouterKey);
  const offline = useSettingsStore(s => s.offlineMode);
  const consent = useAstraTags(s => s.consent);
  const setConsent = useAstraTags(s => s.setConsent);
  const saveResult = useAstraTags(s => s.saveResult);
  const result = useAstraTags(s => s.results[node.id]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  // Stop an in-flight check (before or during upload) when the clip, key, offline switch or consent changes.
  useEffect(() => { request.current?.abort(); request.current = null; setBusy(false); setError(''); }, [node.id, apiKey, offline, consent]);
  if (AIRGAP) return null;
  const hasKey = apiKey.trim() !== '';
  const cost = formatCost(estimateAstraCost(node.audio?.durationSeconds ?? ASTRA_SECONDS));
  const run = async () => {
    if (busy || !hasKey || offline || !node.audio || consent !== 'on') return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true); setError('');
    try {
      const fresh = await runAstraForNode(node, apiKey, controller.signal);
      if (!controller.signal.aborted) saveResult(node.id, fresh);
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'Astra check failed.');
    } finally {
      if (request.current === controller) { request.current = null; setBusy(false); }
    }
  };
  if (!hasKey) return <p className="sound-tags__note">Astra tagging: add an OpenRouter key in Settings to let Astra tag your sounds.</p>;
  return <div className="astra-check" aria-label="Astra tagging">
    {consent === 'unset' && <div role="group" aria-label="Turn on Astra tagging">
      <p className="sound-tags__note"><strong>Tag sounds with Astra?</strong> It heard better than the built-in tagger in our tests. {ASTRA_NOTE} Without it, tags come from the models on this device.</p>
      <button type="button" className="music-status__action" onClick={() => setConsent('on')}>Use Astra for tags</button>{' '}
      <button type="button" className="music-status__action" onClick={() => setConsent('off')}>Keep tags on this device</button>
    </div>}
    {consent !== 'unset' && <p className="sound-tags__note">
      {consent === 'on' ? (offline ? 'Astra tagging is paused in offline mode. ' : 'Tags come from Astra once it has heard a file. ') : 'Astra tagging is off; tags come from this device. '}
      <button type="button" className="music-status__action" onClick={() => setConsent(consent === 'on' ? 'off' : 'on')}>{consent === 'on' ? 'Turn Astra off' : 'Turn Astra on'}</button>
    </p>}
    {consent === 'on' && !offline && <button type="button" className="music-status__action" disabled={busy || !node.audio} onClick={() => void run()} title={ASTRA_NOTE}>
      {busy ? 'Asking Astra…' : result ? `Ask Astra again (${cost})` : `Ask Astra now (${cost})`}
    </button>}
    {busy && <button type="button" className="music-status__action" onClick={() => { request.current?.abort(); setBusy(false); }}>Stop</button>}
    {error && <p role="alert" className="sound-tags__note">{error}</p>}
  </div>;
}
