import { resolvedNonSourceLabels } from '../audio/soundReviewPolicy';
import { confirmedInstrumentList, djTagForInstrument, sourceReviewAllows } from '../audio/instrumentEvidence';
import { useMemo, useState } from 'react';
import { displayedSounds, localDecisionLabels, soundFilterKey } from '../audio/soundFilterTags';
import { inPrimaryScope } from '../audio/primarySounds';
import { soundReviewKey } from '../audio/soundReviewIdentity';
import { soundFixPermission, soundTagFixState } from '../audio/soundTagFixes';
import { activeAstraResult, useAstraTags } from '../store/astraTags';
import { useSettingsStore } from '../store/settingsStore';
import { DJ_CATALOG, DJ_HIDDEN_LABELS, DJ_LABELS, DJ_PICKER_LABELS, MERGED_DJ_LABELS, mergedDjLabel, soundLabelText, type ConfirmedDjTags, type DjGroup } from '../audio/djTags';
import type { DocNode } from '../model/types';
import { useGraphStore } from '../store/graphStore';
const names: Record<DjGroup,string> = {source:'Source',production:'Production type',character:'Character'};
const PICKER_COUNT = Object.values(DJ_PICKER_LABELS).flat().length;
const HIDDEN_COUNT = (Object.keys(DJ_PICKER_LABELS) as DjGroup[]).reduce((n, g) =>
  n + DJ_PICKER_LABELS[g].filter(l => DJ_HIDDEN_LABELS.has(`${g}:${l}`)).length, 0);
/** Merged-away names still find the tag they now show under. */
const MERGED_FROM: Record<string,string[]> = {};
for (const [from, to] of Object.entries(MERGED_DJ_LABELS)) {
  const [group, label] = from.split(':');
  (MERGED_FROM[`${to.group}:${to.label}`] ??= []).push(label, ...(DJ_CATALOG.find(c => c.group === group && c.label === label)?.aliases ?? []));
}
function mergedTags(tags: ConfirmedDjTags): ConfirmedDjTags {
  const out: ConfirmedDjTags = {source:[],production:[],character:[]};
  for (const group of Object.keys(out) as DjGroup[]) for (const label of tags[group]) {
    const merged = mergedDjLabel(group, label);
    const choice = merged.group === 'source' ? djTagForInstrument(merged.label) : merged;
    if (choice && !out[choice.group].includes(choice.label)) out[choice.group].push(choice.label);
  }
  return out;
}
function automaticTags(node: DocNode, showHidden: boolean, answer?: ReturnType<typeof activeAstraResult>): ConfirmedDjTags {
  const primary = answer?.primary;
  const audio=node.audio;
  if(!audio)return {source:[],production:[],character:[]};
  const visible = (group: DjGroup, label: string) => showHidden || !DJ_HIDDEN_LABELS.has(`${group}:${label}`);
  const nonSource = resolvedNonSourceLabels(audio, false, 'reviewable').filter(t => t.source === 'confirmed' || visible(t.group, t.label));
  const tags = mergedTags({
    source: confirmedInstrumentList(audio) ?? audio.soundProfile?.djTags
      ?.filter(t => t.group === 'source' && visible(t.group, t.label) && sourceReviewAllows(audio, t.label))
      .map(t => t.label) ?? [],
    production: nonSource.filter(t => t.group === 'production').map(t => t.label),
    character: nonSource.filter(t => t.group === 'character').map(t => t.label),
  });
  if (audio.confirmedDjTags) return tags;
  const { affected, profileOnly } = localDecisionLabels(audio);
  const decided = new Set([...affected, ...profileOnly]);
  if (!primary && !audio.soundTagFixes?.length && !decided.size) return tags;
  // Saving a snapshot must not bring back a replaced tag. Keep unrelated
  // DJ fields and earlier explicit listener decisions, including empty lists.
  const fixed = soundTagFixState(audio.soundTagFixes);
  const allowed = soundFixPermission(audio);
  const shown = new Set(displayedSounds(audio, undefined, audio.recognition?.mode, primary, answer?.allLabels).scored
    .map(s => soundReviewKey(s.dimension, s.label)));
  for (const group of Object.keys(tags) as DjGroup[]) {
    const dimension = group === 'production' ? 'effect' : group;
    const choices = new Set(tags[group]);
    for (const label of DJ_PICKER_LABELS[group]) {
      const key = soundReviewKey(dimension, label);
      const updated = decided.has(soundFilterKey(label)) || fixed.has(key)
        || (primary && inPrimaryScope(dimension, label, answer?.allLabels, audio.durationSeconds));
      if (!updated || !allowed({ dimension, label })) continue;
      if (shown.has(key)) choices.add(label);
      else choices.delete(label);
    }
    tags[group] = [...choices];
  }
  return tags;
}
export default function DjTagCorrection({node}:{node:DocNode}) {
  const live = useGraphStore(s => s.nodes[s.nodeIndex[node.id]]) ?? node;
  return <DjTagEditor key={JSON.stringify([live.id,live.audio?.soundReviews])} node={live}/>;
}
function DjTagEditor({node}:{node:DocNode}) {
  const phase=useGraphStore(s=>s.phase);
  const showHidden = useSettingsStore(s => s.showHiddenSoundTags);
  const primary = useAstraTags(s => node.audio && s.mode === 'primary' ? activeAstraResult(s, node.id, node.audio) : undefined);
  // An answer may arrive after mount. Refresh the initial selection only
  // while the listener has no unsaved changes of their own.
  const initial = useMemo(() => automaticTags(node, showHidden, primary), [node, showHidden, primary]);
  const [draft,setLabels]=useState<ConfirmedDjTags>();
  const labels = draft ?? initial;
  // Only send explicit removals. A new confirmation can arrive while this
  // editor is open and must not be dropped by an older selection.
  const otherInstruments = node.audio
    ? confirmedInstrumentList(node.audio)?.filter(label => !djTagForInstrument(label)) ?? [] : [];
  const [removed,setRemoved]=useState<string[]>([]);
  const [query,setQuery]=useState('');
  const [busy,setBusy]=useState(false);const [message,setMessage]=useState('');
  const save = async (reset = false) => {
    setBusy(true);
    try {
      const { setAudioDjTags } = await import('../pipeline/coordinatorLazy');
      const removals = removed.filter(label => otherInstruments.includes(label));
      const saved = !reset && removals.length ? await setAudioDjTags(node.id, labels, removals)
        : await setAudioDjTags(node.id, reset ? undefined : labels);
      setRemoved([]);
      // Resume reading the live selection unless another edit arrived during the write.
      setLabels(current => current === draft ? undefined : current);
      setMessage(saved ? reset ? 'Automatic DJ tags restored.' : 'Your DJ tags are saved.' : 'Tags updated. Export this graph to keep the changes.');
    } catch {
      setMessage('Could not save tags. Try again.');
    } finally {
      setBusy(false);
    }
  };
  return <details><summary>Correct DJ tags</summary>
    <p>Save the sounds you know are present. Corrections stay separate from model guesses and are included in collection exports.</p>
    {otherInstruments.length > 0 && <fieldset disabled={busy}>
      <legend>Other confirmed instruments</legend>
      <p>These instruments have separate confirmations. Uncheck one to remove it when you save DJ tags.</p>
      <div className="dj-tag-choices">{otherInstruments.map(label => <label key={label}>
        <input type="checkbox" checked={!removed.includes(label)} onChange={e => {
          const keep = e.target.checked;
          setRemoved(current => keep ? current.filter(value => value !== label) : [...current, label]);
        }} />Keep {soundLabelText(label)}
      </label>)}</div>
    </fieldset>}
    <label>Find a sound category<input type="search" value={query} onChange={e=>setQuery(e.target.value)} placeholder="Vocal chop, breath, Reese, riser…" /></label>
    <p>Search all {PICKER_COUNT} sound categories, including {HIDDEN_COUNT} hidden from the initial list. Automatic matches are estimates. Accuracy varies by category.</p>
    {(Object.keys(DJ_LABELS) as DjGroup[]).map(group=><fieldset key={group}><legend>{names[group]}</legend><div className="dj-tag-choices">{DJ_PICKER_LABELS[group].filter(label=>labels[group].includes(label) || (!!query.trim() || !DJ_HIDDEN_LABELS.has(`${group}:${label}`)) && DJ_CATALOG.some(c=>c.group===group && c.label===label && [c.label,soundLabelText(c.label),c.family,...c.aliases,...(MERGED_FROM[`${group}:${label}`]??[])].some(v=>v.includes(query.trim().toLowerCase())))).map(label=><label key={label}><input type="checkbox" checked={labels[group].includes(label)} onChange={e=>setLabels({...labels,[group]:e.target.checked?[...labels[group],label]:labels[group].filter(v=>v!==label)})}/>{soundLabelText(label)}</label>)}</div></fieldset>)}
    <button disabled={busy||phase!=='ready'} onClick={()=>void save()}>Save DJ tags</button>
    {node.audio?.confirmedDjTags && <button disabled={busy||phase!=='ready'} onClick={()=>void save(true)}>Use automatic DJ tags</button>}
    <p>These corrections do not automatically retrain the models.</p>{message&&<p role="status">{message}</p>}
  </details>;
}
