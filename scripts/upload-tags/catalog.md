# Testing Astra on the complete sound picker

## What this test covers

Document Graph Explorer has **172 selectable DJ tags**. The editor merges 44 of the 216 raw names into other entries. Of the 172 choices, 46 describe sources, 96 production and 30 character. Search can reveal 34 choices that the picker initially hides. The instrument picker, style and role labels overlap this list. They do not form a single flat set of independent tags.

The [first comparison](release.md) restricted both the reference and the listening vocabulary to 44 labels. The 47-label isolated-sound check and the 138 possible additions in the assisted checker also use narrower vocabularies. None of those checks establishes performance over the entire catalog.

This is a new experiment requested after reading the narrower results. Keep all original decisions and their uncertainty visible. Freeze the following design before collecting new answers.

1. Enumerate every selectable label from the app, including searchable choices, the nine timbre words normally calculated by signal processing and two tags normally restricted to manual edits. Use the app's catalog descriptions and canonical names in one fixed [prompt](../../src/ai/astraCatalog.ts). Pin the prompt and task digests. Do not silently accept a partial list of recording codes, substitute a local answer, or omit a valid empty answer.
2. Use fresh, independent GPT-6.3 Astra sessions with medium reasoning. Present anonymous mono PCM WAVs, at most five in a batch. Supply no names, file metadata, reference labels or other models' answers. Give listeners no indication of which labels have references. Reuse the exact listening audio, order and batching when repeating the previous cohorts. A short clip that the listening interface cannot accept receives only trailing silence. Store missing and ambiguous truth as unknown. Keep local-only data out of the listening sets.
3. Use the same full local replay and exact name merging as before. Compare every system on the same known decisions. For the nine timbre words also run the app's signal processing on the added sets. Exclude candidate predictions for unknown pairs from both correct and error counts. Count unsupported output separately. Report reference support and limitations label by label, including labels with no independent positives. A model never supplies its own reference.
4. Keep the unmodified, labelled FSD50K recordings separate from instrument crops, full notes, isolated drum hits, stem edits, creator-supplied tags and synthetic controls. Keep the disjoint uploader cohort separate from the main one. NSynth validation and test contain different notes by the same instruments. A stem edit or generated sound is a controlled probe. It cannot establish accuracy on a real upload.
5. For Freesound preview checks use only public recordings with an accepted Creative Commons license, record the source and restrictions, and keep the media out of the repository. Uploader words are weak evidence of presence. Report recovery of listed tags and output volume. Missing words are unknown, so these sets do not support a precision or F1 claim. Original previews may contain other sounds. The held-out DJ controls have historical exposure to some model choices. Report additional creators separately.
6. Keep direct answers, coverage and paired uploader uncertainty separate from results of the assisted review. Paired intervals resample groups and do not account for variation across runs of the remote model. Report an interval only with at least 20 groups. Whole-file coverage of all 172 guesses does not imply that all 172 have precision and recall references.

## Choosing defaults after consent

The app stays local unless its owner explicitly enables online tagging. Do not treat a macro or micro score on partially annotated recordings as evidence that an untested label should replace a working local classifier. The app's correction, hidden-tag and listener-confirmation rules always apply.

Compare the new direct prompt with the local release and the prior opt-in combination on the **expanded common FSD50K reference**. Also recheck the original 44 labels on exactly the same decisions. Use the prior opt-in choice on its selected labels as the incumbent. Use the 1,703 eligible development recordings for an additional candidate. Select a label only where at least five positive and five negative examples, five positive uploaders, precision of at least 60%, recall of at least 30%, and higher F1 than both the local and incumbent decisions support Astra. For a selected pair from the first prompt that still beats the local estimate and meets these support and quality checks with the new prompt, retain it if its F1 equals the incumbent. Do not hand-pick individual winners on the evaluation recordings. Exclude the phone ring result from choosing a label because the corresponding local classifier has seen evaluation examples.

For either switching the whole measured vocabulary or using a development-selected subset, require higher micro F1 than the local release and incumbent on **both** expanded FSD50K cohorts, no drop below the incumbent on the primary 44 labels, and at least 25% fewer false positives than the original local run on the expanded primary cohort. If both options qualify, use the higher development F1. Otherwise retain the earlier decision. Keep guesses from unrelated categories, manual-only labels, signal-based descriptors, new effects without comparable positive and negative labels and exploratory synthetic probes out of automatic replacement. Separate testing from a person's explicit choice to inspect more of the model's suggestions. A prompt change must never reuse old responses as if they were new or initiate new paid requests on an old consent.

## Additional coverage and one-shot correction

The initial 16 listening sets supplied test positives for every tag. Five had only generated test positives. Seek separate, explicitly tagged public previews for foghorn bass, gritty, record stop, synth pluck and woody, with the same permission, creator separation and positive-only interpretation. This is a test supplement after reviewing reference coverage. Use no audio or decisions from it for training, tuning or model selection. Leave it out of the FSD50K scores.

Reapply the fixed selection rule after the [one-shot correction](release.md#correcting-the-one-shot-holdback), using unchanged answers for all existing sets. Report the first and updated outcomes and treat this as a repeat on previously examined recordings.

## Additional one-shot check

Short sounds behaved differently on the two FSD50K evaluation cohorts. After choosing the release, use all remaining eligible short FSD50K development validation clips under the exclusions in [short_check.py](short_check.py). This depleted pool has few musical examples. It excludes all known matching clips, creators and titles from these comparisons. Also report the subgroup whose uploaders are absent from the entire FSD50K training and evaluation metadata. The subgroup belongs to the same test.

Use the fixed 172-label prompt and report scores on known decisions for the expanded 61 labels and on the original 44. The latter is a subset of the same responses. Include all local decisions and empty answers. No new fitting, threshold or deployment decisions use these results. Earlier classifiers have seen this split in validation.

## Full browser comparison

Use the locked 36-file mixed and 80-file enriched drum and siren panels. Keep the import and original scorecards unchanged. Rescore these same production decisions against all 61 available FSD50K reference labels. Require the original 44-label counts to match the completed browser imports and the opt-in replay. Use the same individual listening answers and frozen development choices as the larger comparisons. The two panels sample recordings already included in those comparisons. Report them separately as checks of the full browser path. Do not use either panel for fitting or selection.

## Matched instrument and vocal controls

To check more of the labels for which only creator tags were available, add the following test sets after the initial comparison. For every set, use the unchanged 172-label prompt with fresh listeners, require the same recordings and annotations for every system and publish per-tag counts including empty answers. Keep source groups and known training overlap visible. Use these tests for diagnosis only. Repeated attacks, performers and related libraries make the examples correlated. Do not pool the sets, refit any models or change the selection rule based on their outcomes.

- [Percussion](catalog_percussion.py) compares nine ride cymbal recordings to nine crashes and hi-hats, and nine bongo strikes to nine darbuka hits. The cymbals share a performer with the snare controls. The hand drums come from one recording session. No conga or clave comparisons use the historical VCSL and VSCO collections.

- [Plucked strings and lamellophones](catalog_strings.py) compares ten banjo recordings with ten ukulele and five lyre or zither controls. The other comparison uses ten jaw harp and ten kalimba recordings. Strumming, individual notes, duration and encoding vary by source.

- [Saxophones and whistling](catalog_winds.py) compares five alto and five baritone saxophone parts to clarinet and bass clarinet playing the same parts. These come from the same collection as the oboe controls. Ten more pairs compare whistling with singing the same melody by the same person, using just the response from each trial.

- [Melody excerpts](catalog_melodies.py) pairs nine solo violin excerpts from Expressive Solo Violin with nine lead alto saxophone lines from ChoraleBricks. Each is 15 seconds. Both are single-instrument leads, played by different musicians on different repertoire. This tests a melodic contrast. It cannot establish the ability to distinguish violin from viola.

- [Steelpan, bowls and air horns](catalog_keys.py) contrasts recorded steel drum and kalimba at ten matching pitches, five singing bowl recordings and four gong recordings, then two gas horn signals and four electric buzzer sounds. The horns and the bowls share a recordist. Two of the longer bowls use the opening 30 seconds.

- [Voices](catalog_voices.py) compares eight unaccompanied sung phrases with the corresponding live jinghu recorded separately. This measures acapella and vocal phrase against instrument-only recordings. It cannot establish whether a detector distinguishes unaccompanied from accompanied singing. Three vocal shush recordings have mouth blows or a sigh as controls. Those six share the recordist of the gong, bowls and air horns.
