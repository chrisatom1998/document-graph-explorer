import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { AIRGAP } from '../airgap';
import type { DocNode } from '../model/types';
import { isAstraEligible } from '../audio/astraEligibility';
import { DEFAULT_ASTRA_LABELS } from '../audio/primarySounds';
import { useGraphStore } from '../store/graphStore';
import { useSettingsStore } from '../store/settingsStore';
import { ASTRA_STORAGE_WARNING, activeAstraResult, astraPending, astraSlot, MAX_ASTRA_RESULTS, useAstraTags } from '../store/astraTags';
import { ASTRA_SECONDS, estimateAstraCost, formatCost } from '../ai/astraTagCheck';
import { runAstraForNode } from '../ai/astraTagRun';

const LIMIT = MAX_ASTRA_RESULTS.toLocaleString('en-US');
const SELECTED = DEFAULT_ASTRA_LABELS.join(' and ');
export const ASTRA_NOTE = `When enabled, Astra automatically tags eligible files already in your library and future uploads, up to ${LIMIT} active files. OpenRouter bills your key. Actual charges depend on token usage and provider pricing.`;

/** One disclosure and one opt-in for both the clip inspector and Settings. */
export function AstraSettings({ compact = false }: { compact?: boolean }) {
  const hasKey = useSettingsStore(s => !!s.openRouterKey.trim());
  const offline = useSettingsStore(s => s.offlineMode);
  const nodes = useGraphStore(s => s.nodes);
  const { consent, mode, localShort, allLabels, results, storageIssue, setConsent, setMode, setLocalShort, setAllLabels } = useAstraTags();
  const on = consent === 'on';
  const direct = mode !== 'review';
  const note = useId();
  const estimate = useMemo(() => {
    if (on || !hasKey || offline || AIRGAP) return '';
    const { queue } = astraPending(nodes, { results, mode, localShort });
    if (!queue.length) return '';
    const cost = queue.reduce((sum, n) => sum + estimateAstraCost(n.audio!.durationSeconds, mode), 0);
    return `${queue.length.toLocaleString('en-US')} ${queue.length === 1 ? 'file is' : 'files are'} ready now, about $${cost.toFixed(2)} total.`;
  }, [on, hasKey, offline, nodes, results, mode, localShort]);

  if (AIRGAP) return null;
  if (compact && !hasKey && !on) return <p className="sound-tags__note">Tags stay on this device. Set up optional Astra tagging in Settings.</p>;
  const button = compact ? 'music-status__action' : 'settings-btn';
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
        ? `OpenRouter sends OpenAI only the audio for clips up to 30 seconds. File names, paths and local tags stay on this device. Budget about ${mode === 'catalog' ? 21 : 10}¢ per file at the output limit.`
        : 'OpenRouter sends OpenAI the first 30 seconds of each file and local tag names, including hints from file and folder names. File names and paths stay on this device. Estimate about 2¢ per file.'}</p>
      {mode === 'catalog' && <p>Astra considers all 172 sound tags. Review new suggestions in Sounds before adding them. Hidden, manual and signal-based tags keep their usual rules.</p>}
      {mode === 'primary' && <p>{allLabels
        ? 'Astra covers 44 of the 172 catalog labels here. It found more sounds in tests and added more false tags. All other labels stay local.'
        : `Astra replaces local estimates for ${SELECTED} only. Other labels stay local.`} Switching label choices reuses the same answer at no extra cost.</p>}
      <p>{on ? 'Astra tagging is on. ' : 'Local tagging is free and stays on this device. '}{ASTRA_NOTE}</p>
      {estimate && <p aria-live="polite"><strong>{estimate}</strong></p>}
      {storageIssue && <p>{ASTRA_STORAGE_WARNING}</p>}
      <p>Changing methods pauses Astra and keeps saved answers. Files checked another way use local tags until you choose “Ask Astra again”.</p>
      {on && direct && localShort && <p>Including short clips again will also pause Astra until you turn it back on.</p>}
      {offline ? <p>Astra is paused in offline mode.</p> : !hasKey && <p>{on
        ? 'Astra is paused. Adding an OpenRouter key resumes automatic uploads.'
        : 'Add an OpenRouter key under AI connections in Settings.'}</p>}
    </div>
    <div>
      <button type="button" className={button} aria-describedby={note} disabled={!on && (offline || !hasKey)}
        onClick={() => setConsent(on ? 'off' : 'on')}>
        {on ? 'Turn Astra off' : consent === 'unset' ? 'Use Astra for tags' : 'Turn Astra on'}
      </button>{' '}
      {consent === 'unset' && <button type="button" className={button} onClick={() => setConsent('off')}>Keep tags on this device</button>}
    </div>
  </div>;
}

/** A user can explicitly replace a cached answer. Changing the method or recording never does so. */
export default function AstraTagCheck({ node }: { node: DocNode }) {
  const apiKey = useSettingsStore(s => s.openRouterKey);
  const offline = useSettingsStore(s => s.offlineMode);
  const { consent, mode, localShort, allLabels, results, saveResult } = useAstraTags();
  const slot = astraSlot(results, mode, node.id, node.audio);
  const cached = slot !== undefined;
  const active = node.audio && activeAstraResult({ consent, mode, localShort, allLabels, results }, node.id, node.audio);
  const eligible = node.fileType === 'audio' && !!node.audio && node.audio.stage !== 'preview' &&
    isAstraEligible(node.audio.durationSeconds, mode, localShort);
  const ready = useGraphStore(s => s.phase === 'ready');
  const atLimit = useGraphStore(s => !cached && s.nodes.length > MAX_ASTRA_RESULTS &&
    !astraPending(s.nodes, { results, mode, localShort }).queue.some(n => n.id === node.id));
  const canRun = !AIRGAP && consent === 'on' && !!apiKey.trim() && !offline && ready && eligible && !atLimit;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  useEffect(() => {
    setBusy(false); setError('');
    return () => { request.current?.abort(); request.current = null; };
  }, [node.id, node.audio?.recognition?.audioFingerprint, apiKey, mode, canRun]);
  if (AIRGAP) return null;
  const cost = formatCost(estimateAstraCost(node.audio?.durationSeconds ?? ASTRA_SECONDS, mode));
  const run = async () => {
    if (request.current || !canRun) return;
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
  return <div className="astra-check">
    <AstraSettings compact />
    {consent === 'on' && !eligible && <p className="sound-tags__note">This clip stays local under your current settings.</p>}
    {consent === 'on' && eligible && atLimit && <p className="sound-tags__note">This clip is outside the {LIMIT}-file limit.</p>}
    {consent === 'on' && eligible && cached && !active && <p className="sound-tags__note">
      {results[slot].attempted
        ? 'An Astra check started for this clip. Local tags stay in place until it answers. If the check was interrupted, asking again may cost extra.'
        : 'The saved answer uses different audio or settings. Local tags stay in place until you ask again.'}
    </p>}
    {canRun && <button type="button" className="music-status__action" disabled={busy} onClick={() => void run()}>
      {busy ? 'Asking Astra…' : cached ? `Ask Astra again (${cost})` : `Ask Astra now (${cost})`}
    </button>}
    {busy && <button type="button" className="music-status__action" onClick={() => { request.current?.abort(); request.current = null; setBusy(false); }}>Stop</button>}
    {error && <p role="alert" className="sound-tags__note">{error}</p>}
  </div>;
}
