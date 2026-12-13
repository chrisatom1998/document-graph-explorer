import './ConfidentSoundSummary.css';
import { displayedCharacterWords, displayedSounds, soundConfidence } from '../audio/soundFilterTags';
import type { DocNode } from '../model/types';
import { HIDDEN_UNTIL_TESTED, SOUND_DISPLAY_POLICY } from '../audio/confidentSoundSummary';
import type { MusicAnalysis } from '../audio/musicTypes';
import { DJ_HIDDEN_LABELS, soundLabelText } from '../audio/djTags';
import { likelyExtraSounds } from './MainSoundAttributes';
import { TIMBRE_DEFINITIONS } from '../audio/timbreDescriptions';
import { soundReviewKey } from '../audio/soundReviewIdentity';
import { needsFixChip, soundFixPermission, soundTagFixState, type SoundTagFix } from '../audio/soundTagFixes';
import { useState } from 'react';
import SoundTagFixer from './SoundTagFixer';
import { activeAstraResult, useAstraTags } from '../store/astraTags';
import { applyAstraTags } from '../audio/astraSoundSummary';
import { inPrimaryScope } from '../audio/primarySounds';
import { useSettingsStore } from '../store/settingsStore';

/** The rule-measured words for how it sounds (timbreDescriptions.ts), as one plain line: not tags, no scores.
 * Words you rejected, and words already shown as tags, are left out; old analyses without a measurement show nothing. */
export function SoundDescription({audio,exclude=[]}:{audio:MusicAnalysis;exclude?:Iterable<string>}) {
  const words = displayedCharacterWords(audio, exclude);
  if(!words.length)return null;
  const hover=`Measured from the audio by fixed rules, not a trained model or a tested tag. ${words.map(word=>`${word}: ${TIMBRE_DEFINITIONS[word]}`).join('; ')}.`;
  return <p className="sound-description" title={hover}>Sound: {words.join(', ')}<span className="sr-only"> — {hover}</span></p>;
}

const ORDER = ['source', 'effect', 'character', 'vocal', 'role'] as const;
const DIMENSION_NAME = { source: 'Sound source', effect: 'Sound type', character: 'Character', vocal: 'Vocal', role: 'Role' };

/** The identified sounds as tags. Explanations live in hover text, not on the page. */
export default function ConfidentSoundSummary({audio,mode,node,onFix}:{audio:MusicAnalysis;mode?:string;node?:Pick<DocNode, 'path' | 'title'> & {id?:string};
  /** Given only where a fix can be saved: shows "Not sure? Fix it" on possible and maybe tags. */
  onFix?:(fix:Omit<SoundTagFix,'at'>)=>Promise<unknown>}) {
  // Re-render when the hidden-tags switch flips; confidentSoundSummary reads it.
  const showHidden = useSettingsStore(s=>s.showHiddenSoundTags);
  const [fixing,setFixing]=useState<{dimension:SoundTagFix['dimension'];label:string}|null>(null);
  // Listener fixes override the shown tags for this file; scores and links are untouched.
  const astra = useAstraTags(s => node?.id ? activeAstraResult(s, node.id, audio) : undefined);
  const { scored, hints } = displayedSounds(audio, node, mode, astra?.primary);
  const local = [...scored, ...hints.map(item => ({ ...item, scores: undefined }))];
  // Keep the identity of a checked tag even when Astra drops it. An alias or a
  // raw model suggestion must not restore it under a second name.
  const seen = new Set(local.flatMap(l => [l.label, soundReviewKey(l.dimension, l.label)]));
  const canAdd = astra && soundFixPermission(audio);
  const fixed = astra && soundTagFixState(audio.soundTagFixes);
  const labels = applyAstraTags(local, astra)
    .filter(row => {
      if (!canAdd || seen.has(row.label)) return true;
      // New Astra suggestions also obey the current reviews, snapshots and
      // single-tag corrections, including those saved after Astra listened.
      const key = soundReviewKey(row.dimension, row.label);
      const group = row.dimension === 'effect' ? 'production' : row.dimension;
      if (seen.has(key) || fixed?.has(key) || !canAdd(row) || HIDDEN_UNTIL_TESTED.has(row.label)
        || (!showHidden && DJ_HIDDEN_LABELS.has(`${group}:${row.label}`))) return false;
      seen.add(key);
      seen.add(row.label);
      return true;
    })
    .sort((a,b)=>ORDER.indexOf(a.dimension as typeof ORDER[number])-ORDER.indexOf(b.dimension as typeof ORDER[number]));
  // Separate, dimmed group: untested but probability-like model scores >= 0.5. Only in the real music panel (node given).
  const extras = node ? likelyExtraSounds(audio, node, seen)
    .filter(row => !astra?.primary || !inPrimaryScope(row.dimension, row.label)) : [];
  return <section aria-label="Sound identification" data-display-policy={SOUND_DISPLAY_POLICY} data-filename-policy="missing-dimension-v7" className="sound-tags">
    <h4 className="sound-tags__title">Sounds</h4>
    {node && <p className="sound-tags__note">A checkmark means you confirmed the tag. Likely tags come from tested models. Scores use each model’s own scale and missing evidence does not prove a sound is absent.</p>}
    {labels.length ? <ul className="sound-tags__list">{labels.map(l => {
      const direct = 'astraPrimary' in l && l.astraPrimary;
      const heardByAstra = direct || typeof l.astra === 'number';
      const kind = l.origin === 'confirmed by you' ? 'confirmed' : l.origin === 'From filename' || l.origin === 'From folder name' ? 'name' : 'maybe' in l && l.maybe ? 'maybe' : l.dimension === 'source' ? 'source' : 'detail';
      const possible = 'tier' in l && l.tier === 'possible';
      const unverified = 'uncalibrated' in l && !!l.uncalibrated;
      const coverageUnknown = 'coverageUnknown' in l && !!l.coverageUnknown;
      const hover = [DIMENSION_NAME[l.dimension as keyof typeof DIMENSION_NAME] ?? l.dimension,
        l.origin === 'From filename' ? 'from the file name' : l.origin,
        ...(heardByAstra ? ['heard by Astra (OpenAI gpt-6.3-astra)'] : []),
        ...(coverageUnknown ? ['Saved evidence covers only part of the clip']
          : unverified ? ['No tested detector for this sound yet. This is raw CLAP similarity.']
          : kind === 'maybe' ? ['This detector performed less reliably in testing.']
          : direct && possible ? ['Astra heard this sound without strong local support.']
          : possible ? ['The detector scored below the likely cutoff.'] : []),
        ...(l.scores ?? []).map(s => `${s.model} ${s.score.toFixed(2)}`)].join(' · ');
      return <li key={`${l.dimension}:${l.label}`} className={`sound-tag sound-tag--${kind}${possible ? ' sound-tag--possible' : ''}`} data-tier={'tier' in l ? l.tier : undefined} title={hover}>
        {kind === 'confirmed' && <span className="sound-tag__mark" aria-hidden="true">✓</span>}
        <span>{soundLabelText(l.label)}</span>
        {l.origin !== 'confirmed by you' && (!heardByAstra || 'tier' in l || kind === 'name') && <span className="sound-tag__note">{
          l.origin === 'model estimate' ? soundConfidence(l) : l.origin === 'From folder name' ? 'folder' : 'filename'
        }</span>}
        {heardByAstra && <span className="sound-tag__note">Astra</span>}
        <span className="sr-only"> — {hover}</span>
        {onFix && needsFixChip(l) && <button type="button" className="sound-tag__fix" aria-expanded={fixing?.dimension === l.dimension && fixing.label === l.label}
          aria-label={`Not sure? Fix ${soundLabelText(l.label)}`} title="Not sure? Keep it, remove it, or pick the right tag"
          onClick={() => setFixing(f => f?.dimension === l.dimension && f.label === l.label ? null : {dimension: l.dimension, label: l.label})}>Not sure? Fix it</button>}
      </li>;
    })}</ul> : !extras.length && <p className="sound-tags__empty">Nothing identified yet</p>}
    {onFix && fixing && labels.some(l => l.dimension === fixing.dimension && l.label === fixing.label && needsFixChip(l)) && <SoundTagFixer audio={audio} tag={fixing} onFix={onFix} onClose={() => setFixing(null)} />}
    {extras.length>0&&<ul className="sound-tags__list sound-tags__list--likely" aria-label="Untested model suggestions">{extras.map(row=>{
      const hover=`${DIMENSION_NAME[row.dimension]} · model score ${row.probabilityScore!.toFixed(2)} · This suggestion has no tested detector backing it on this clip.`;
      return <li key={`${row.dimension}:${row.label}`} className="sound-tag sound-tag--likely-extra" title={hover}>
        <span>{soundLabelText(row.label)}</span><span className="sound-tag__note">untested</span><span className="sr-only"> — {hover}</span>
      </li>;
    })}</ul>}
  </section>;
}
