# Testing Astra on the complete sound picker

## What this test covers

Document Graph Explorer has **172 selectable DJ tags**. The editor merges 44 of the 216 raw names into other entries. Of the 172 choices, 46 describe sources, 96 production and 30 character. Search can reveal 34 choices that the picker initially hides. The instrument vocabulary, style and role labels overlap this list. They do not form a single flat set of independent tags.

The [first comparison](release.md) restricted both the reference and the listening vocabulary to 44 labels. The 47-label isolated-sound check and the 138 possible additions in the upstream assisted checker (127 after the change) also use narrower vocabularies. None of those checks establishes performance over the entire catalog.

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

Recompute the 72 primary and 98 additional one-shots as nested `oneShots` sections of the two FSD50K results. Use exact durations through 2.25 seconds, including the boundary. Reuse the same decisions, references and paired uploader resampling. Check the counts against the 44-label results and repeat with all 61 mapped labels. Do not include these subsets again in the totals or use them to choose cutoffs.

Short sounds behaved differently on the two FSD50K evaluation cohorts. After choosing the release, use all remaining eligible short FSD50K development validation clips under the exclusions in [short_check.py](short_check.py). This depleted pool has few musical examples. It excludes all known matching clips, creators and titles from these comparisons. Also report the subgroup whose uploaders are absent from the entire FSD50K training and evaluation metadata. The subgroup belongs to the same test.

Use the fixed 172-label prompt and report scores on known decisions for the expanded 61 labels and on the original 44. The latter is a subset of the same responses. Include all local decisions and empty answers. No new fitting, threshold or deployment decisions use these results. Earlier classifiers have seen this split in validation. A [separate, later direct-prompt check](release.md#conditional-astra-substitution-for-short-water-sounds) uses new 44-choice sessions on these same clips for corroboration. The 172-choice answers are not used to select a water rule.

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

## Repeating or auditing the test

For an offline audit after checkout, use Python with NumPy. No audio or API key is required.

```sh
R=docs/evaluations/upload-accuracy-2026-12-13/catalog
python scripts/upload-tags/verify_catalog.py "$R" --checkout .
```

This checks the arithmetic, coverage, inventory, selection and current app choice against the committed counts. It cannot reproduce a model's listening decisions from a digest. To evaluate new answers, follow the preparation and repeat instructions below.

### Prepare a separate work directory

Follow [the local benchmark recipe](README.md) first, including the original and release replays, the original public set preparations, transfer and controls. Set `W` to its absolute working directory outside the checkout. Set `BASELINE` to the installed benchmark-only checkout at `5f86805`. Do not expose raw audio, annotations, uploader IDs or per-clip outputs in public build folders or version control. Observe each source's terms. Retain credit notices with recordings. Some controls are limited to local evaluation or noncommercial research.

Use the same FFmpeg, NumPy, SciPy, PyArrow and soundfile versions as the preparation scripts where byte identity is required. Source availability, previews and metadata can change. A mismatch requires a separate experiment with new manifests. Never bypass a failed reference check.

```sh
P=scripts/upload-tags
export OPENBLAS_NUM_THREADS=1
node_modules/.bin/vite-node --script "$P/catalog.mjs" "$W/catalog.json" "$W/catalog-prompt.txt"
python "$P/catalog_references.py" "$W"

# Build additional sources as needed, in dependency order.
python "$P/catalog_synthetic.py" "$W"
python "$P/catalog_freesound.py" "$W" --download
curl -fL 'https://huggingface.co/datasets/Chr0my/freesound.org/resolve/5c427d91b3d6a7624941149ece874850b222c838/freesound_parquet.parquet' \
  -o "$W/meta/freesound_parquet.parquet"
python "$P/catalog_extra.py" "$W" --download
python "$P/catalog_freesound.py" "$W" --check-extra
python "$P/catalog_orchestra.py" "$W" --download
python "$P/catalog_rare.py" "$W" --download
python "$P/short_check.py" "$W" --download
for name in percussion strings winds melodies keys voices; do
  python "$P/catalog_$name.py" "$W" --download
done

# Compute local decisions for the added FLAC panels. Start in the release checkout.
# Prepare the later sources using the commands under each heading below before
# including their corresponding panel here.
for panel in synthetic-dev synthetic-test freesound-dev freesound-test extra-dev extra-test \
    orchestra-test rare-test short-test percussion-test strings-test winds-test melodies-test keys-test voices-test \
    media-test solos-test hits-test ensemble-test pedals-test producer-test; do
  bash "$P/catalog_replay.sh" "$W" "$BASELINE" "$panel" 2
done
```

For the repeated blind studies, prepare the original anonymous WAV tasks with `astra.py "$W" prepare`. The matching options are no flag for `eval`, `--development` for `tune`, `--transfer` for `transfer`, `--one-shots` for `hits` and `--music` for `music`. Reuse neither filenames nor source paths in a listening session. The task builder checks the input and reference digests.

### Score a fresh listening run

Choose one key from [sessions.json](../../docs/evaluations/upload-accuracy-2026-12-13/catalog/sessions.json). The added FLAC sets can be compared one at a time without the prior listening responses. For example, `percussion-test` uses 36 files. Start in a fresh work directory for each repetition. The commands do not contact any model provider.

```sh
panel=percussion-test
python "$P/catalog_listen.py" "$W" prepare "$panel"
# Record lockSha256 as TASK_SHA before the listening sessions.
# After all batches have answers, check and seal them.
python "$P/catalog_listen.py" "$W" seal "$panel" --lock "$TASK_SHA"
# Use answersSha256 from that output as ANSWERS_SHA.
python "$P/catalog_repeat.py" "$W" "$panel" "$ANSWERS_SHA" "$W/$panel-repeat.json"
```

Give a fresh GPT-6.3 Astra listener at medium reasoning only the contents of its `catalog-listening/PANEL/blind-NN` directory. Use `prompt.txt` and each group of files in `batches.json`, in order. Save one JSON object per batch named `batch-0.json`, `batch-1.json` and so on, mapping each exact recording code to a list of allowed tags. Preserve empty arrays. A missing response fails the run. The repeat scorer verifies the batches and local replay against the archive. It recalculates the path-specific cache identifier locally and checks a second SHA-256 digest of the ordered IDs, settings and individual file hashes against audio.json. Moving the work directory requires a fresh local replay. It preserves the second digest. It reports only direct comparisons, keeps creator recall separate from F1 and never changes the app's chosen model.

### Recompute the archived selection

These commands require all the original sealed answers, including the earlier narrow-prompt responses. The repository contains aggregate counts and digests only. Use a new output directory. The expanded selection first uses development recordings, then the two FSD50K cohorts, then all diagnostics. New answers cannot replace the archived answers.

```sh
out="$W/catalog-audit"
mkdir -p "$out"
python "$P/catalog_score.py" "$W" select "$out"
python "$P/catalog_score.py" "$W" compare "$out"
python "$P/catalog_score.py" "$W" all "$out"
```

### Compare production decisions

After both [browser imports](README.md#browser-check), run `catalog-browser.mjs` with each build's matching source checkout, using the same scoring scripts as for assisted review. This creates `catalog-native.json` in a private run directory. Use the corresponding run directory for each import. Repeat for the focused set. The Python step runs in the candidate checkout and checks all 44 original counts before adding more references.

```sh
# Example for the upstream build. Repeat with browser-after in the candidate.
node_modules/.bin/vite-node --script "$P/catalog-browser.mjs" "$W/browser-set" "$W/browser-before"
# After both exports, with pair.json inside browser-after
python "$P/browser_catalog.py" "$W" "$W/browser-set" "$W/browser-before" "$W/browser-after" \
  "$W/reports/primary-browser.json" "$out/browser-mixed.json"
python "$P/browser_catalog.py" "$W" "$W/browser-focused-set" "$W/browser-focused-before" "$W/browser-focused-after" \
  "$W/reports/primary-focused.json" "$out/browser-focused.json"
```

## Sensitivity to additional positive references

The original 61-label task preserves the previous definitions of the first 44 labels. For a second interpretation, add known positives from `scripts/audio-model/fsd50k_extra.py` after applying the catalog's merges and explicit parents. Only flip a measured zero to one. Leave unknowns and the original reference files unchanged. The change affects water ambience, ambience and foley. This comparison keeps the same local decisions and both sets of blind answers.

```bash
python scripts/upload-tags/fsd_sensitivity.py "$W/fsd-sensitivity.json" --work "$W"
python scripts/upload-tags/fsd_sensitivity.py docs/evaluations/upload-accuracy-2026-12-13/catalog/fsd-sensitivity.json --verify
```

The first command checks every original per-tag count for the four comparison arms on both sets before scoring the alternative references. The second checks the published identities and arithmetic without reading the audio or private decisions.

## Additional recorded effects

[Vinyl and radio noise](catalog_media.py) adds three LP starts or endings with crackle, three radio recordings and four cassette fast-forward or rewind controls. Vinyl crackle is scored against the radio and cassette mechanisms. Only two radio recordings have positive references for static noise. The four cassette mechanisms are negatives. We leave the LP surface noise and one ambiguous radio example unknown for static. One radio clip is a 30-second excerpt of an 8 kHz receiver. Some recordings share a creator with the bowl and vocal controls. Use this set only for diagnosis, with the same prompt and exclusions as the other matched controls.

After preparing those sets, use `python "$P/catalog_media.py" "$W" --download` and `bash "$P/catalog_replay.sh" "$W" "$BASELINE" media-test 2`. The corresponding listening set is `media-test`.

## Uploading examples for every tag in the production app

This is a diagnostic after the earlier listener and CPU comparisons. Keep the model decision and earlier evidence intact. Use the same unmodified production builds as for the browser timing protocol. Disable provider access. Inspect a fresh set of anonymous file uploads, with the same files in the same order on both revisions. The primary timing check remains the original 36-file panel.

Use [reference-only selection](catalog_uploads.py) and [the original support rule](catalog_report.py) to choose a source for every tag. Include all 306 clips in the matched acoustic, instrument, voice and media sets. For remaining sources cover up to five positives and five negatives per target, giving priority to different positive source groups, or three positives for creator-only labels. Use original, unpadded audio in the browser. Six clips shorter than 100 ms had trailing silence added only for direct listening.

Keep the 649 files in the initial 22 panels. Append all recordings from the first four supplemental sets below to obtain the [733-file plan](../../docs/evaluations/upload-accuracy-2026-12-13/catalog/upload-733.json). The final producer panel adds 42 recordings. The 775-file test keeps both previous plans intact, grouped by reference source. The expanded plan checks each original manifest before adding any new panel. The per-label index may now use a supplemental set when it gives better reference support. Verify the scored model files, graph and tagger policy against each browser import. Count automatic decisions and the measured timbre words shown separately in the app. Do not include search hints, display corrections or remote reviews. Compare the same stored full-catalog Astra answers. Score only known decisions. Keep the score for each tag with its own reference source and list the number of distinct groups with positives. Report recall only on creator-supplied evidence. Do not pool these different tasks into a single accuracy figure. Report any incomplete imports and investigate them before publishing counts.

Follow the [production setup](README.md#browser-check), including the identical scoring scripts, the additional reliable-tier helper in the upstream scoring checkout and the two initial timing directories `browser-before` and `browser-after`. Keep the original builds for the following comparison. Copy `catalog-upload-evidence.mjs` into the upstream worktree under `scripts/upload-tags`. The `--prepare` step needs the locally verified sources and listening locks. The report uses the sealed answers from the earlier full-prompt study.

```bash
# Run in the candidate checkout with absolute paths in W and UPSTREAM
python scripts/upload-tags/catalog_uploads.py "$W" --prepare
out=$W/catalog-uploads
mkdir -p "$out"/{before,after}
export BENCHMARK_UNCOMPRESSED_ONNX=1
release=$PWD
cmp "$out/plan.json" docs/evaluations/upload-accuracy-2026-12-13/catalog/upload-expanded.json || exit 1
for panel in p{01..27}; do
  order=(before after)
  if (( 10#${panel:1} % 2 == 0 )); then order=(after before); fi
  for arm in "${order[@]}"; do
    run=$out/$arm/$panel
    manifest=$out/$panel/manifest.json
    (
      set -e
      if [ "$arm" = before ]; then cd "$UPSTREAM"; else cd "$release"; fi
      node scripts/benchmarks/run.mjs accuracy "$manifest" "$run" --timeout=14000
      cp src/audio/taggerPolicy.json "$run/tagger-policy.json"
      node_modules/.bin/vite-node scripts/benchmarks/score.mjs "$manifest" "$run/graph-export.json" "$run/scorecard.json"
      node_modules/.bin/vite-node --script scripts/upload-tags/catalog-upload-evidence.mjs "$out/$panel" "$run"
    ) || exit 1
  done
  node_modules/.bin/vite-node scripts/upload-tags/browser-report.mjs \
    "$out/before/$panel" "$out/after/$panel" "$out/after/$panel/pair.json" || exit 1
done
python scripts/upload-tags/catalog_upload_report.py "$W/reports" --work "$W"
python scripts/upload-tags/catalog_upload_report.py "$W/reports" --verify
```

Sum the elapsed import times for the 27 panels on each build, then divide the updated total by the original total and subtract one. Retain the separate panel times and counts of analyzed windows. Each pair must include the same model coverage, including any windows where fusion explicitly abstained.

After seeing the first four pairs, we scheduled a reverse-order repeat of panel 04 only. It took 512.19 seconds on the updated build and 344.23 seconds on the original despite equal call counts. Keep both initial measurements in the 27-panel total regardless of the repeat. Report the second pair separately as a timing diagnostic. The repeat cannot change the accuracy result or the definition of the primary speed comparison.

Keep the input manifests, individual decisions, clips, graph exports, run logs and per-panel files private. Only the plan, per-label counts, label index and aggregate results are suitable for publishing. The verifier also checks each panel for a measured timbre summary, fusion evidence on eligible clips (at least 2.048 seconds) and full-mix evidence on eligible clips (at least 9.999 seconds). It checks the builds against the mixed browser run. The browser evidence includes the main automatic estimates and the separate measured timbre line. It excludes untested suggestions and technical details. Duplicate labels count once.

### Recognition entries beyond the picker

For the 49 recognition keys without a corresponding DJ picker key, [count exact appearances](catalog_native.py) in the main list and the separate untested suggestions. These keys have 46 distinct display names. Preserve dimensions and spelling. For example, `source:bass drum` and `effect:kick` are different entries. Count each exact key once per section per upload. Do not use this audit to select a model.

Use the verified `meta/eval.csv` to check 15 exact FSD50K terms on 105 primary and 43 additional recordings in the upload plan. There are 99 positive annotations across 14 terms. Marimba and xylophone have no positives. The audit includes chime and two distinct keys that display as mallet percussion. Score each mallet key against the same five positive examples and count the references once. Report the number of main-list matches and unmatched main entries on each source separately. A zero can reflect display policy. Do not credit related umbrella labels, substitute the untested suggestions or treat the 172-label prompt as a test of these separate entries.

### Offline label explorer

Run `python scripts/upload-tags/label_explorer.py` to check that the [standalone explorer](../../docs/evaluations/upload-accuracy-2026-12-13/catalog/explorer.html) matches the primary rows of the published tables. After verifying new results, use `--write` to replace only the embedded data. This step also includes the separate browser results when `upload-results.json` is present. Keep the same source per tag for both methods.

### Additional instrument recordings

After freezing the original 649 uploads, we found [14 more recordings](catalog_solos.py) from eight sources. Keep the earlier upload selection unchanged. Check mandolin, steel guitar and sitar against examples of other plucked instruments. Compare vibraphone, marimba and waterphone using named demonstrations. Use an oboe example as a control for bassoon. Leave uncertain negatives unknown, including the sitar and E9 demonstrations. Each new label has just one source with positives. Use the earlier prompt, thresholds, aliases, sparse scoring and abstention rules. This diagnostic cannot select a model or establish performance on other performers.

Prepare with `python "$P/catalog_solos.py" "$W" --download`. Repeat without the flag for offline verification. Use `bash "$P/catalog_replay.sh" "$W" "$BASELINE" solos-test 2` and the ordinary listening procedure with `solos-test`. The preparation records license, creator, original location and modifications for each recording in the private working directory.

### Conga and clave

[The hand percussion panel](catalog_hits.py) uses 25 unmodified, single-instrument samples published by Glen MacArthur in AVL Drumkits under CC BY-SA 3.0. We use 12 conga strikes and ten claves, with three stick clicks as close controls. All velocity layers belong to a single source. Count the file types actually struck and leave all other labels unknown. No name hints or model selection.

Prepare with `python "$P/catalog_hits.py" "$W" --download` and rerun without the flag for verification. Use `hits-test` for both the CPU replay and the full-catalog listening procedure. The earlier `hits` session covers different material.

### Vocal performances and beatboxing

[This vocal set](catalog_ensemble.py) includes 26 recordings from 12 source groups. Each isolated vocal percussion take from the [acoustic study](https://doi.org/10.5281/zenodo.4264747) is a negative for choir and chant. All four examples of its “Humming” technique lack voicing, so they are also negatives for a pitched vocal hum. That contrast uses one [stylized hum](https://opengameart.org/content/ghostly-humming) as a positive. Include [eight more beatbox performances](https://archive.org/details/beatboxset1) as positives for beatbox only. Four [MULTIVOX](https://doi.org/10.5281/zenodo.17058101) performances with 11 singers each support the choir tag, with no assumption of uninterrupted harmony. Count them as negatives for beatbox. A [monastery recording](https://commons.wikimedia.org/wiki/File:Monks_chanting,_Drepung_monastery,_Tibet.webm) supplies one chant. Only beatbox has more than one positive source group.

Use `python "$P/catalog_ensemble.py" "$W" --download` and rerun without the flag for verification. Use `ensemble-test` for both replay and listening. Keep the credits and excerpts in the private working directory. These sparse references have no role in training, calibration or deciding the default. Use the five known humming decisions as a separate transfer check for the frozen [vocal experiment](training.md#additional-one-shot-vocal-experiments).

### Guitar and bass effects

[The effects panel](catalog_pedals.py) contains 19 excerpts from ten licensed demonstrations by four creators. It compares five chorus passages with their bypasses, four flanger passages with theirs and one effect-free passage with an amp reverb demonstration. Two examples have the same bypass audio, counted once. Only the last contrast tests dry and reverberant. The paired demonstrations repeat phrases and equipment. Their narrow contrasts help diagnose failures, with limited evidence on other sounds.

Run `python "$P/catalog_pedals.py" "$W" --download` after preparing the other controls. Repeat without the flag for offline verification. Use `pedals-test` for both the CPU replay and listening. The private workspace keeps authors, license notices, links and exact edits. The published counts do not redistribute audio.

### Producer recordings

[Four same-creator comparisons](catalog_producer.py) check laser effects against game cues, drum loops against individual drum hits, synth leads against matching pad stems and documented FM synthesis against an analog synthesizer. Each has one creator. The clips include timbre, duration and equipment differences. Count only the one explicit tag on each file and keep every other decision unknown. A pad stem alone does not establish atmospheric pad. These sources are test material only.

Run `python "$P/catalog_producer.py" "$W" --download` after preparing the other controls. Repeat without the flag for offline verification. Use `producer-test` for replay and the full listening comparison. The private folder retains source credits, licences and edit boundaries. Do not use the results for selection, training or recalibration.
