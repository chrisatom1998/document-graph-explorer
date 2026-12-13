# Evaluating tags on uploaded audio

The [results](../../docs/evaluations/upload-accuracy-2026-12-13/) include a [selection rule](release.md), the frozen comparison, a revised release and an additional uploader cohort. See the [full 172-tag comparison](catalog.md) for the expanded vocabulary, matched controls and fresh listening runs. You can verify the model decision offline using Python and NumPy. No credentials, audio or model downloads are needed for these checks.

```sh
R=docs/evaluations/upload-accuracy-2026-12-13
python scripts/upload-tags/verify_astra.py "$R/frozen"
python scripts/upload-tags/verify_astra.py "$R" --extra-run release --checkout .
python scripts/upload-tags/verify_routing.py "$R" --checkout .
python scripts/upload-tags/verify_catalog.py "$R/catalog" --checkout .
```

The catalog verifier reconstructs the per-label table and the expanded model decision. The routing verifier recomputes the choices from the development counts, checks both strategies against the paired tag tables and repeats the comparison without 18 labels flagged for possible historical exposure. Omit `--checkout .` if the model files or app defaults have changed since this release.

The benchmark separates the audio-only result from the optional reliable filter, title hints, and the fast scan. The local benchmarks keep all recordings on the machine. A separate, optional [Astra comparison](#blind-astra-comparison) sends public test audio to OpenAI. Keep the work directory outside the checkout. The public examples have their own license terms, including restrictions on redistribution and commercial use. Evaluation audio is never a training input.

## Set up

Run `npm run test:upload-tags` for the evaluator contracts and both browser replay checks. It uses synthetic inputs, the archived decision counts, the normal Node dependencies, Python with NumPy, and FFmpeg. It makes no provider calls. The real upload smoke test is `e2e/astra-upload.spec.ts` and intercepts the provider request.

For the baseline use the benchmark-only commit `5f86805`. It adds the same evaluator and confidence predicate used by the candidate, with the original app decisions. The commands below assume installed Node.js dependencies, FFmpeg, curl, Python 3.12 and NumPy. The optional instrument and drum controls also use soundfile and PyArrow.

```sh
npm ci
npm run models:audio
export W=/absolute/path/to/local-benchmark
python scripts/upload-tags/fsd.py "$W"
bash scripts/upload-tags/replay.sh "$W" tune before
bash scripts/upload-tags/replay.sh "$W" eval before
```

The loader uses [FSD50K](https://huggingface.co/datasets/Fhrozen/FSD50k/tree/ccf1acaff12f3f4a4c10052dddafbb6d22152c9b), the repository's label mapping and its deterministic [set builder](../tag-baseline/build_set.py). It selects up to 55 positives per tag and 550 extra negatives for tuning. The evaluation set uses up to 45 positives per tag and 450 extra negatives. These sets overrepresent uncommon labels. Their precision and recall need not reflect the mix in any particular library.

Use `tune` and `valid-*` for decisions. Keep `eval`, `test-*`, `drum-hit`, `bass-hit` and the song controls out of training and calibration. The splits exclude shared uploader identities for this experiment. The [old baseline](../tag-baseline/summarize.py) flags earlier exposure of some classifiers to FSD50K eval. Treat these comparisons as paired regression tests. Some earlier datasets used additional private exclusions that a public checkout cannot verify.

## Replay and compare

Keep the absolute work directory and cached audio fixed between revisions. Use the following checkouts for the replay. The same ONNX encoders work on all four versions. Only `before` needs inference. Pass `--decide-only` on subsequent runs.

| Name | Revision | What it measures |
| --- | --- | --- |
| `before` | `5f86805` | Original local decisions with the paired measurement code |
| `phase4` | `b21ab93` | Duration and agreement rules with the previous weights |
| `phase5` | `d4ffaa9` | First frozen trained candidate |
| `release` | `9d83be5` | Revised classifiers with the corrected drum cutoffs and tentative rain on one-shots |

```sh
bash scripts/upload-tags/replay.sh "$W" tune phase4 --decide-only
bash scripts/upload-tags/replay.sh "$W" eval phase4 --decide-only
for suffix in '' -fast -reliable-only -with-names; do
  python scripts/upload-tags/compare.py "$W/eval/before$suffix.json" \
    "$W/eval/phase4$suffix.json" "$W/reports/phase4$suffix"
done
```

The default result counts all visible model estimates. The reliable report applies the same filter to both revisions, including the baseline where that switch was unavailable in the UI. Title-assisted scoring reads each original Freesound title separately. No file ID, folder or source title reaches the audio-only predictions. The CLI runs the pinned quantized CLAP encoder, trained and one-shot classifiers, tagger windows including the separate overlap at the end, and the app's display policy. The fast replay takes the midpoint. Browser-only AST, Jamendo, fusion, full-mix heads, event windows and drop selection can change those results in either direction.

Each comparison rejects missing clips, changed labels, mixed filter modes or different inputs. The report contains per-tag and duration counts, precision, recall, F1, false-positive rate, and macro F1 over labels with positives. The micro scores pool decisions over all measured tags. With at least 20 groups the script also computes paired 95% percentile intervals for micro-score changes by resampling whole uploaders or artists 2,000 times. For transformed controls, reused audio and incomplete labels limit what those intervals mean.

A kit recording can contain unlabelled individual hits. To see how many reported errors have that ambiguity, run the following for both revisions.

```sh
python scripts/upload-tags/drum_labels.py "$W/eval/manifest.csv" "$W/eval/phase4-labels.json" \
  "$W/eval/phase4.json" "$W/reports/phase4/kits.json"
```

The optional [training experiment](training.md) uses a separate dev-train selection. The validation-only `screen.py` inspects raw detector outputs. Confirm any suggested policy with the full decision replay. The `feedback.py` check simulates corrections from other uploaders on validation clips. It uses no listener data.

Run the following from the candidate checkout. The shared score cache must already be complete. The optional `--baseline` points to a worktree with the original models.

```sh
python scripts/upload-tags/screen.py "$W" tune --baseline /path/to/baseline
python scripts/upload-tags/feedback.py "$W"
# After repeating the full replays for all four versions
python scripts/upload-tags/report.py "$W" "$W/reports" --sets eval --runs before phase4 phase5 release
python scripts/upload-tags/instrument_controls.py "$W" "$W/reports/instrument-controls.csv" \
  --dataset eval --runs before phase4 phase5 release
```

Omit `--sets eval` to include all the evaluation controls. `scores.csv` and `tags.csv` keep the controls and modes separate. `protocol.json` includes policy and model checksums, paired intervals against the original and the additional effect of switching from phase 4 to 5. Never infer the size of an improvement from validation alone.

FSD50K does not mark synthesizers. The instrument check measures how often eight extra labels appear on likely negatives. It excludes music, pitched instruments and ambiguous sources, allowing single unpitched drum hits under the same rules as one-shot training. The recordings can contain unlabeled instruments, so keep these estimates separate from the scored vocabulary. Use `--dataset tune` during development.

## Duration and instrument controls

```sh
for split in valid test; do
  curl -fsSL --retry 3 -o "$W/nsynth-$split.tar.gz" \
    "https://storage.googleapis.com/download.magenta.tensorflow.org/datasets/nsynth/nsynth-$split.jsonwav.tar.gz"
  python scripts/upload-tags/notes.py "$W" "$split"
  python scripts/upload-tags/phrases.py "$W" "$split"
done
python scripts/upload-tags/field.py "$W"
python scripts/upload-tags/field.py "$W" --instruments
python scripts/upload-tags/instruments.py "$W"
python scripts/upload-tags/drum_validation.py "$W"
mkdir -p "$W/drumdata"
curl -fsSL --retry 3 -o "$W/drumdata/train.parquet" \
  "https://huggingface.co/datasets/yojul/one-shot-hip-hop-drums/resolve/07be604e729fcf8f7904bca5328d6b09b1ceed7b/data/train-00000-of-00001.parquet"
python scripts/upload-tags/drums.py "$W"
# Optional noncommercial regression guard. Requires stream-unzip==0.0.101.
python scripts/upload-tags/bass.py "$W"
python scripts/upload-tags/songs.py "$W"
python scripts/upload-tags/songs.py "$W" --samples-only
```

Run the same `replay.sh` command for each generated set, replacing `eval` with its set name. Keep each set separate from the original recordings.

- NSynth [valid and test](https://magenta.tensorflow.org/datasets/nsynth) share 53 instrument IDs. Their notes differ, with 2,565 instrument and pitch pairs in common. None of these instruments appear in our 685-instrument training subset. The `-hit` probes crop notes to 0.75, 1.5 or 2.25 seconds. The `-note` controls keep four seconds. The `-tail` clips place the target note at the end of a 15 or 25 second recording and omit the backing instrument from scoring. The `-loop` probes repeat a five-second phrase for 35 seconds.
- Each `-phrase` probe takes 10, 15, 20 or 25 seconds from a loop to check the change of rules at 10 and 30 seconds. Each duration contains three examples per instrument family and source pair. These use the same recordings as `-loop`. The two sets are correlated.
- `valid-end` and `test-end` place real FSD50K samples after 10 or 20 seconds of background. `valid-repeat` and `test-repeat` repeat those samples for 35, 45 or 60 seconds. The separate `valid-insert` and `test-insert` checks use 0.6–10 s events from the same splits for seven source tags including strings and bass guitar. Each follows 10 or 20 seconds of a different recording without the monitored labels.
- `valid-solo` uses TinySOL fold 2. `test-solo` uses separately recorded URMP parts with published note timings. The latter has no accordion positives.
- `valid-drums` contains 90 complete CC0 WAVs from five banks, including two near-duplicate kick pairs. Use it for development only. `drum-hit` evaluates 250 samples from the separate yojul dataset with single-class annotations. That source lacks artist groups. Both omit ambiguous clap/snare negatives.
- `bass-hit` uses 262 unmodified [IDMT-SMT-Bass 1.1](https://doi.org/10.5281/zenodo.7188892) notes by Jakob Abeßer, Fraunhofer IDMT, CC BY-NC-ND 4.0. The four bass instruments occur in earlier repository checks. This control measures bass guitar recall and false positives for similar instruments.
- `songs` uses 75-second MUSDB18 test excerpts. All selected excerpts have both vocal and drum energy. `songs-minus` removes one of those stems at a time. `songs-stems` retains only vocals and drums for a 35–60 second negative control. Stem bleed and incomplete labels are possible.
- `music-clips` uses the remaining 30 MUSDB18 test songs. From 15 seconds into each track, take 10, 15, 20, 25 or 30 seconds. Mix the four aligned stems at a fixed gain, then leave out drums or vocals, keeping the backing unchanged. The label describes the omitted stem in the two versions with a suffix. Count a retained stem above 0.001 RMS as present, below 0.00001 as absent, and leave the rest unscored. These research controls use only the two measured labels. Keep the recordings outside the repository and observe the [MUSDB18 terms](https://sigsep.github.io/datasets/musdb.html).

## Browser check

Run the production build and import the same name-blinded, duration-stratified set in a fresh Chromium context on both revisions. Use a new output directory per run. The optional environment variable suppresses dynamic compression of large local ONNX files in Vite preview. Keep it identical on both runs. The production assets and browser analysis code are unchanged by this setting.

For browser timing build upstream `6e81267` and the candidate. Upstream added a different UI and a remote review option during the experiment. Keep that option off during imports. Use the same measurement scripts for both builds. Score the earlier graph with the local display code from `5f86805`. Its only difference in `confidentSoundSummary.ts` from upstream is the reliable-tier helper. The scorer imports its own checkout's display code, so use a dedicated worktree for each version.

```sh
# In the candidate checkout
mkdir -p "$W/harness"
cp scripts/benchmarks/{browser,core,displayed-predictions,preview,run,score}.mjs "$W/harness/"
# In the disposable baseline worktree after building, before starting the browser
cp "$W/harness/"*.mjs scripts/benchmarks/
git show 5f86805:src/audio/confidentSoundSummary.ts > src/audio/confidentSoundSummary.ts
```

```sh
# Build each pristine checkout with DGE_MODELS=full npm run build.
# Prepare once in the candidate. Use the identical sealed files on both runs.
node_modules/.bin/vite-node scripts/upload-tags/browser-set.mjs "$W/eval/eval.json" "$W/audio" "$W/browser-set"
# In the upstream worktree, after copying the measurement scripts
export BENCHMARK_UNCOMPRESSED_ONNX=1
node scripts/benchmarks/run.mjs accuracy "$W/browser-set/manifest.json" "$W/browser-before" --timeout=14000
node_modules/.bin/vite-node scripts/benchmarks/score.mjs "$W/browser-set/manifest.json" \
  "$W/browser-before/graph-export.json" "$W/browser-before/scorecard.json"
```

Only compare exports with all analyses complete. Browser wall time includes the file-picker handoff, worker startup, inference, graph persistence and the benchmark's stability wait. Keep model caches, machine load, browser version and hardware comparable.

Score each export against the matching checkout and copy that build's policy to its run directory before switching revisions. Use the current `scripts/benchmarks` scripts on both checkouts. The runner hashes the two classifier files, full-mix model and prompts in the production build. The scorer computes the corresponding digests from the checkout, plus SHA-256 for the exported graph and policy. A mismatch invalidates the pair. Run the same commands for `browser-after` on the candidate.

```sh
cp src/audio/taggerPolicy.json "$W/browser-before/tagger-policy.json"
# After the second import and scorecard
cp src/audio/taggerPolicy.json "$W/browser-after/tagger-policy.json"
node_modules/.bin/vite-node scripts/upload-tags/browser-report.mjs \
  "$W/browser-before" "$W/browser-after" "$W/browser-after/pair.json"
```

The pairing check requires full scans, matching hardware, browser and manifest, complete CLAP and AST jobs, and matching audio fingerprints. It checks native model versions, full-mix windows, fusion qualification, the trained tagger's revision and every expected whole window, output and overlap. The summary uses the same duration cutoffs as the CLI. A kind such as “sample” describes content and does not determine those durations. The orchestral probes credit a displayed violin under the catalog label “violin / fiddle” in both evaluators.

## Blind Astra comparison

This tests [GPT-6.3 Astra](https://developers.openai.com/api/docs/models/gpt-6.3-astra) directly on sound. The existing sample assistant's text review sees different evidence. Use the 44 measured display labels, including the same merges for guitar, breath and turntable scratching. The primary comparison is micro F1 across all clips and labels. Check precision, recall, macro F1, individual tags, durations and uploader-level uncertainty for tradeoffs. The smaller browser sample is an additional check against the complete app. Never use these results for tuning.

```sh
python scripts/upload-tags/astra.py "$W" prepare
```

Preparation is offline. It strips metadata without changing the PCM samples, orders evaluation IDs by a fixed hash and writes anonymous WAVs to `$W/astra/blind-*`. Limit a listener to its own folder. Each session receives the fixed prompt and up to five recordings per batch. Save a JSON object for each batch under `batch-0.json`, `batch-1.json` and so on. An empty array means the model heard the clip and chose no tag. A missing answer or changed recording invalidates the comparison.

The recorded experiment used independent GPT-6.3 Astra agents with native audio input and medium reasoning. Each agent heard only its assigned recordings, with no reference labels, other model scores or original filenames. The `--source agents` commands verify the original blind answers. They require the archived batch files, which stay outside the repository. The scorer reconstructs the answers and checks their SHA-256 digests against [the sealed run](astra.py) before scoring. It also checks the reference labels for each recording against the audio-only replay.

```sh
python scripts/upload-tags/compare_astra.py "$W" "$W/reports" --source agents
```

An alternative reproduction path uses the [Responses API](https://developers.openai.com/api/docs/guides/audio-understanding). The explicit `run-api` command transmits anonymous public evaluation audio, requires `OPENAI_API_KEY` and can incur API charges. It does not run as part of CI, the local benchmark, or an app upload. Use only the public corpus with appropriate permissions. It sets `store: false` and keeps API predictions separate. Independent requests can give different results from the agent sessions.

```sh
python scripts/upload-tags/astra.py "$W" run-api
python scripts/upload-tags/compare_astra.py "$W" "$W/reports-api" --source api
```

Use `--runs before phase4` to compare only those revisions. The scorer rejects incomplete submissions, duplicate codes, unknown tags and changes to the task or PCM. It must reproduce all local counts from the display decisions before comparing Astra. In `astra.json` and `astra-tags.csv`, “before” denotes the specified local run and “after” denotes Astra. The verdict compares micro F1, with ties retaining the local model. It shows the direction of macro F1 and whether the paired 95% interval excludes zero separately.

### Verify the release decision

Put `protocol.json`, `scores.csv`, `tags.csv`, `astra.json` and `astra-tags.csv` in the same directory. This offline check uses only the aggregate reports and the optional checkout.

```sh
python scripts/upload-tags/verify_astra.py "$W/reports" --checkout .
```

The command requires the original 1,402 recordings and 44 labels, all three local versions and the sealed Astra run. It checks support, digests and counts, then recomputes F1. A successful check prints `replaceWithAstra` as true only when Astra beats every local version on the full audio-only evaluation. Secondary tests stay separate. Omit `--checkout .` for a historical report. If a fourth local version shipped, include it in both reports and pass `--extra-run` with its run name.

### Short-sample check

The secondary listening test shuffles the 502 NSynth test crops and the 250 yojul drum hits together. It adds flute, synthesizer and synth bass to the listening vocabulary. The listener receives no information about the source of a recording. The original WAVs stay locked. Use the files in each folder's `playback/` directory. The audio interface rejected inputs shorter than 100 ms, so 17 get trailing silence up to 250 ms for delivery. The original samples and the benchmark durations stay unchanged.

```sh
python scripts/upload-tags/astra.py "$W" prepare --one-shots
# After every blind batch has a response
python scripts/upload-tags/astra.py "$W" collect --one-shots --source agents
python scripts/upload-tags/compare_astra.py "$W" "$W/reports" --one-shots --source agents
```

The two results stay separate in `astra-test-hit.json` and `astra-drum-hit.json`. They count only annotated tag decisions on each clip. The instrument and drum controls measure different vocabularies. They are secondary checks and do not change the primary comparison. In each report, `sessionAnswersSha256` covers the complete listening run and `answersSha256` covers the scored subset. For the optional API reproduction add `--one-shots` to the API commands above. The same privacy and cost considerations apply.

## Multiple sounds at once

```sh
python scripts/upload-tags/combinations.py "$W" "$W/reports" --source agents
```

Omit `--source` to compare the local runs alone. The report counts exact matches, clips with extra tags, and recovery of any or all reference tags. It distinguishes a clip tagged with both a kick and the parent drums label from one with labels in separate families. The grouped check still requires the exact reference tags. Missing annotations can turn a real extra sound into a counted error.

See the [model selection protocol](release.md) for the primary metric and the checks used before rollout.

## Supplemental browser controls

After preparing all control inputs, run the following once.

```sh
node_modules/.bin/vite-node scripts/upload-tags/browser-controls.mjs "$W" "$W/browser-controls-set"
```

Use this manifest with the same import, scoring and pairing commands as the main browser sample, in separate output directories. The 54 uploads cover short instruments, isolated drum hits, endings, loops and two mixes with one stem removed. Only explicitly annotated labels count. The drum hits come from one sample pack, and the mixes may contain bleed.

To pair Astra with this additional browser check, use the same fixed 47-label prompt as the drum and note test. The 36 one-shots use their existing blind answers. Present only the 18 remaining clips in the three new folders, one per batch, using the same procedure. The two stereo mixes are averaged to mono. All other samples stay unchanged and all rates and durations are preserved.

```sh
python scripts/upload-tags/astra_browser.py "$W" prepare
# After the three listeners finish
python scripts/upload-tags/astra_browser.py "$W" score
```

The scorer requires the frozen 54-file manifest, the original one-shot judgments, and the complete set of new answers. Compare `astra-browser-controls.json` with the identically hashed browser run. Missing annotations are ignored.

## Checking the revised release

The revised release and the two combinations follow the [holdback and selection rules](release.md). The release removes changes after inspecting the first comparison. Its primary score is a follow-up estimate. The transfer comparison uses 1,193 additional FSD50K recordings from 660 uploaders. Their labels cover a different mix of sounds. Only 22 of the 44 labels have positives.

Start from the complete `train`, `tune` and `eval` setup, including the metadata in the [training recipe](training.md). The transfer builder checks prior clip IDs, uploader identities and exact PCM fingerprints, then verifies lossless FLAC conversion. It can fetch older benchmark recordings temporarily to check the exclusions.

```sh
python scripts/upload-tags/transfer.py "$W" --download
# In the original benchmark worktree
bash scripts/upload-tags/replay.sh "$W" transfer before --audio-ext .flac
# Repeat in each subsequent worktree with its own run name
bash scripts/upload-tags/replay.sh "$W" transfer release --audio-ext .flac --decide-only
```

To rebuild the tables for the complete local comparison, replay the same controls on every revision. The head checks need the original model directory from the training recipe. The second head check uses the 4 s and 35 s NSynth recordings because FSD50K lacks synthesizer annotations.

```sh
python scripts/upload-tags/report.py "$W" "$W/reports" --runs before phase4 phase5 release \
  --sets eval transfer test-hit test-solo drum-hit bass-hit test-note test-tail test-end test-insert \
  test-phrase test-loop test-repeat songs songs-minus songs-stems music-clips
python scripts/upload-tags/check_heads.py "$W" "$W/original-sound-model" "$W/heads"
python scripts/upload-tags/check_heads.py "$W" "$W/original-sound-model" "$W/synth-heads" --synth-only
```

For a new blind run, prepare separate folders with `astra.py "$W" prepare` followed by one of `--development`, `--transfer`, `--endings` or `--music`. Use the same listening instructions as for the mixed recordings. The ending test mixes field events and instrument inserts without telling the listener which sounds occur, when they start or which labels are scored. The music test assigns each version of a given mix to a different session. These three diagnostic sets have different sparse references. They are reported separately and excluded from the selection rule.

The following commands reproduce this experiment only with the original sealed batches. A new API run uses `--source api` and omits `--selection`. It cannot change the archived verdict. The development selection compares 1,703 clips no longer than 30 seconds with the release local replay. No per-file decisions or model inputs are in the published tables.

```sh
python scripts/upload-tags/astra_selection.py "$W" "$W/reports/selection.json"
for option in '' --transfer; do
  for tool in compare_astra combinations; do
    python "scripts/upload-tags/$tool.py" "$W" "$W/reports" --source agents --runs before phase4 phase5 release \
      --selection "$W/reports/selection.json" $option
  done
done
for option in --one-shots --endings --music; do
  python scripts/upload-tags/compare_astra.py "$W" "$W/reports" --source agents --runs before phase4 phase5 release "$option"
done
python scripts/upload-tags/astra.py "$W" collect --source agents
python scripts/upload-tags/astra.py "$W" collect --source agents --transfer
python scripts/upload-tags/sensitivity.py "$W" "$W/reports"
python scripts/upload-tags/verify_routing.py "$W/reports" --checkout .
```

### Applying blind answers to full browser decisions

After the 36-file import, use the sealed 44-label answers and actual production graph. This replays the consented display decision without sending anything to OpenRouter. It checks both the all-tags and reliable-only local scorecards, then applies the duration gate and the primary display policy to the same files. Empty answers and missing answers are different.

```sh
python scripts/upload-tags/astra.py "$W" collect --source agents
python scripts/upload-tags/astra_single.py "$W" prepare
# For every blind-* folder in astra-single, have a new GPT-6.3 Astra
# listener use prompt.txt, code A0001 and A0001.wav. Save answer.json.
python scripts/upload-tags/astra_single.py "$W" seal
node_modules/.bin/vite-node --script scripts/upload-tags/primary-browser.mjs \
  "$W/browser-set" "$W/browser-after" "$W/astra/agents-predictions.json" "$W/reports/primary-browser.json" \
  "$W/astra-single/agents-predictions.json"
```

The last argument is optional and pins the exact second set of responses. This check compares tag sets regardless of order. It also reports the change in raw Astra results and in the app's displayed results. A later run may differ. Keep new answers separate from the two sealed sets. Neither run measures the live provider.

### More drums and sirens

After preparing the original browser set and the anonymous Astra task for `eval`, run the following in the candidate checkout.

```sh
python scripts/upload-tags/focused_browser.py "$W"
```

Repeat the production import and pairing commands above, replacing `browser-set` with `browser-focused-set` and the run directories with `browser-focused-before` and `browser-focused-after`. Keep the resulting `pair.json` in the latter directory. This second panel uses 20 recordings for each of the two selected tags, plus 40 controls. It excludes clips from the 36-file test. All 20 sirens are included, so three uploaders occur in both panels. The 60 other recordings use different uploaders from the 36-file test and the siren group. Both panels remain part of the larger FSD50K experiment.

```sh
node_modules/.bin/vite-node --script scripts/upload-tags/primary-browser.mjs \
  "$W/browser-focused-set" "$W/browser-focused-after" "$W/astra/agents-predictions.json" "$W/reports/primary-focused.json"
```

### Assisted review diagnostic

Run this test separately in the upstream and candidate checkouts with their own `src`, `public` and matching browser runs. Use the current benchmark scripts and copy `assisted-astra.mjs` and `assisted-astra.lib.mjs` to the upstream measurement worktree after building. The `prepare` command writes one prompt and a 16 kHz WAV per clip. A listener uses each pair together and saves its JSON verdict under the same code. Seal each job before scoring. All commands use new directories or report filenames.

```sh
review() { node_modules/.bin/vite-node scripts/upload-tags/assisted-astra.mjs "$@"; }
review prepare "$SET" "$RUN" "$JOB"
# Save TASK_SHA from prepare and ANSWERS_SHA from seal
review seal "$JOB" "$TASK_SHA"
review score "$SET" "$RUN" "$JOB" "$TASK_SHA" "$ANSWERS_SHA" "$REPORT"
```

The candidate offers 127 eligible additions to the assisted checker, down from 138 upstream. Use fresh listeners for both jobs. Do not carry over answers from another prompt. Repeat with `browser-controls-set` in a separate job. Never compare the assisted review directly with a blinded yes/no pilot or pool either result with the primary experiment.

### Check the browser comparisons without recordings

Run `python scripts/upload-tags/verify_browser.py "$R"` on the published results. The verifier compares the builds and coverage of the two imports in each pair, checks all three frozen manifests, and recalculates the F1 scores. It also checks that the review and direct comparisons use the same local decisions as the matching graph. The [catalog procedure](catalog.md) explains how the 61-reference rows are checked against the 44 original labels.

If `$R/browser/first/` exists, it must contain all three earlier pairs with the v19 policy. The audit checks their baseline builds, browser, hardware, coverage and scores against the second round. It also requires identical fitted classifier files across the two candidates. Report both orders separately. The later v20 display rules can change which one-shot tags reach the main list.

To verify another run, put the three output pairs in `$R/browser/{mixed,controls,focused}.json`. Name the four review summaries `assisted-{before,after}-{mixed,controls}.json` and the two direct comparisons `primary-{mixed,focused}.json` in that directory. The expanded outputs belong in `$R/catalog/browser-{mixed,focused}.json`. Keep the remaining benchmark files private. Only a fresh import can verify the original audio and graph contents.
