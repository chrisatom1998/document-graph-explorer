import { useEffect, useRef, useState } from 'react';
import { AIRGAP } from '../airgap';
import type { DocNode } from '../model/types';
import { getOriginal } from '../persistence/originals';
import { useSettingsStore } from '../store/settingsStore';
import { DJ_HIDDEN_LABELS, DJ_PICKER_LABELS, soundLabelText } from '../audio/djTags';
import { ASTRA_SAMPLE_RATE, ASTRA_SECONDS, ASTRA_YES, astraClip, checkTagsWithAstra, estimateAstraCost, formatCost, type AstraVerdict } from '../ai/astraTagCheck';

/** Every tag a person can pick, minus hidden ones: the only words Astra may suggest. */
export const ASTRA_CANDIDATES: readonly string[] = [...new Set((Object.entries(DJ_PICKER_LABELS) as [string, readonly string[]][])
  .flatMap(([group, labels]) => labels.filter(label => !DJ_HIDDEN_LABELS.has(`${group}:${label}`))))];

const NOTE = 'Opt-in. Sends only the first 30 seconds of this file’s audio (no name or path) to OpenAI gpt-6.3-astra through OpenRouter, using your OpenRouter key. Display only: it does not change your tags or links.';

/** "Check with Astra": an opt-in second opinion on the shown tags. Results live in this panel only. */
export default function AstraTagCheck({ node, tags, durationSeconds }: { node: Pick<DocNode, 'id'>; tags: readonly string[]; durationSeconds?: number }) {
  const apiKey = useSettingsStore(s => s.openRouterKey);
  const offline = useSettingsStore(s => s.offlineMode);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [verdict, setVerdict] = useState<{ id: string; tags: string; result: AstraVerdict } | null>(null);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  // Stop an in-flight check (before or during upload) when the clip, key or offline switch changes.
  useEffect(() => { request.current?.abort(); request.current = null; setBusy(false); setError(''); }, [node.id, apiKey, offline]);
  if (AIRGAP) return null;
  const key = tags.join('\n');
  const shown = verdict && verdict.id === node.id && verdict.tags === key ? verdict.result : null;
  const cost = formatCost(estimateAstraCost(durationSeconds ?? ASTRA_SECONDS));
  const hasKey = apiKey.trim() !== '';
  const run = async () => {
    if (busy || !hasKey || offline) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true); setError('');
    try {
      const original = await getOriginal(node.id);
      if (!original) throw Error('Add the original audio file again before checking it.');
      const { openMusicDecoder } = await import('../audio/decodeMusic');
      const decoder = await openMusicDecoder(original.blob, original.name, controller.signal);
      let wav: string;
      try { wav = astraClip(await decoder.read(0, ASTRA_SECONDS, ASTRA_SAMPLE_RATE)); } finally { decoder.close(); }
      controller.signal.throwIfAborted();
      const candidates = ASTRA_CANDIDATES.filter(label => !tags.includes(label));
      const result = await checkTagsWithAstra({ apiKey, wavBase64: wav, tags, candidates, signal: controller.signal });
      if (!controller.signal.aborted) setVerdict({ id: node.id, tags: key, result });
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'Astra check failed.');
    } finally {
      if (request.current === controller) { request.current = null; setBusy(false); }
    }
  };
  const agrees = shown ? tags.filter(t => (shown.checked[t] ?? -1) >= ASTRA_YES) : [];
  const doubts = shown ? tags.filter(t => t in shown.checked && shown.checked[t] < ASTRA_YES) : [];
  const pct = (t: string) => `${Math.round(shown!.checked[t] * 100)}%`;
  return <div className="astra-check" aria-label="Astra second opinion">
    {!shown && <button type="button" className="music-status__action" disabled={busy || !hasKey || offline} onClick={() => void run()} title={NOTE}>
      {busy ? 'Asking Astra…' : `Check with Astra (${cost})`}
    </button>}
    {busy && <button type="button" className="music-status__action" onClick={() => { request.current?.abort(); setBusy(false); }}>Stop</button>}
    <p className="sound-tags__note">{!hasKey ? 'Astra second opinion: add an OpenRouter key in Settings to turn it on. ' : offline ? 'Astra second opinion is off in offline mode. ' : ''}{NOTE}</p>
    {error && <p role="alert" className="sound-tags__note">{error}</p>}
    {shown && <div role="status">
      {agrees.length > 0 && <p className="sound-tags__note">Astra agrees: {agrees.map(t => `${soundLabelText(t)} ${pct(t)}`).join(', ')}</p>}
      {doubts.length > 0 && <p className="sound-tags__note">Astra doubts: {doubts.map(t => `${soundLabelText(t)} ${pct(t)}`).join(', ')}</p>}
      {shown.extras.length > 0 && <p className="sound-tags__note">Astra also hears (not tested): {shown.extras.map(soundLabelText).join(', ')}</p>}
      {!agrees.length && !doubts.length && !shown.extras.length && <p className="sound-tags__note">Astra gave no opinion on these tags.</p>}
    </div>}
  </div>;
}
