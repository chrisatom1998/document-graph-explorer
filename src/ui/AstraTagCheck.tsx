import { useEffect, useRef, useState } from 'react';
import { AIRGAP } from '../airgap';
import type { DocNode } from '../model/types';
import { useSettingsStore } from '../store/settingsStore';
import { astraResultFor, MAX_ASTRA_RESULTS, useAstraTags } from '../store/astraTags';
import { ASTRA_SECONDS, estimateAstraCost, formatCost } from '../ai/astraTagCheck';
import { runAstraForNode } from '../ai/astraTagRun';

export const ASTRA_NOTE = `Astra automatically checks existing files and future uploads, up to ${MAX_ASTRA_RESULTS.toLocaleString('en-US')} active files. For each file, OpenRouter sends OpenAI up to the first 30 seconds of audio and tag names, including any inferred from file or folder names. File names and paths stay on this device. Estimated cost on your OpenRouter key is 1 to 2¢ per file.`;

/** Clip-panel controls for Astra: the one-time consent, an on/off switch, and a re-check for this file. */
export default function AstraTagCheck({ node }: { node: DocNode }) {
  const apiKey = useSettingsStore(s => s.openRouterKey);
  const offline = useSettingsStore(s => s.offlineMode);
  const consent = useAstraTags(s => s.consent);
  const setConsent = useAstraTags(s => s.setConsent);
  const saveResult = useAstraTags(s => s.saveResult);
  const result = useAstraTags(s => astraResultFor(s.results, node.id, node.audio));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  // Stop an in-flight check (before or during upload) when the clip, key, offline switch or consent changes.
  useEffect(() => { request.current?.abort(); request.current = null; setBusy(false); setError(''); },
    [node.id, node.audio?.recognition?.audioFingerprint, apiKey, offline, consent]);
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
  if (!hasKey && consent !== 'on') return <p className="sound-tags__note">Add an OpenRouter key in Settings to check tags with Astra.</p>;
  return <div className="astra-check" aria-label="Astra tagging">
    {consent === 'unset' && <div role="group" aria-label="Turn on Astra tagging">
      <p className="sound-tags__note"><strong>Check tags with Astra?</strong> {ASTRA_NOTE} You can keep using local tagging at no cost.</p>
      <button type="button" className="music-status__action" onClick={() => setConsent('on')}>Use Astra for tags</button>{' '}
      <button type="button" className="music-status__action" onClick={() => setConsent('off')}>Keep tags on this device</button>
    </div>}
    {consent !== 'unset' && <p className="sound-tags__note">
      {consent === 'on' ? (offline ? 'Astra tagging is paused in offline mode. ' : !hasKey
        ? 'Astra tagging is paused until you add an OpenRouter key. ' : 'Astra checks the tags shown here. ')
        : `Astra tagging is off. ${ASTRA_NOTE} `}
      <button type="button" className="music-status__action" onClick={() => setConsent(consent === 'on' ? 'off' : 'on')}>{consent === 'on' ? 'Turn Astra off' : 'Turn Astra on'}</button>
    </p>}
    {consent === 'on' && !offline && hasKey && <button type="button" className="music-status__action" disabled={busy || !node.audio} onClick={() => void run()} title={ASTRA_NOTE}>
      {busy ? 'Asking Astra…' : result ? `Ask Astra again (${cost})` : `Ask Astra now (${cost})`}
    </button>}
    {busy && <button type="button" className="music-status__action" onClick={() => { request.current?.abort(); setBusy(false); }}>Stop</button>}
    {error && <p role="alert" className="sound-tags__note">{error}</p>}
  </div>;
}
