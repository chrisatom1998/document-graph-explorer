# Evaluating tags on uploaded audio

The benchmark separates the audio-only result from the optional reliable filter, title hints, and the fast scan. All models and recordings stay local. Keep the work directory outside the checkout. The public examples have their own license terms, including restrictions on redistribution and commercial use. Evaluation audio is never a training input.

## Set up

For the baseline use the benchmark-only commit “Check browser model coverage and align upload duration and violin scoring”. It adds the same evaluator and confidence predicate used by the candidate, with the original app decisions. The commands below assume installed Node.js dependencies, FFmpeg, curl, Python 3.12 and NumPy. The optional instrument and drum controls also use soundfile and PyArrow.

```sh
npm ci
npm run models:audio
export W=/absolute/path/to/local-benchmark
python scripts/upload-tags/fsd.py "$W"
bash scripts/upload-tags/replay.sh "$W" tune before
bash scripts/upload-tags/replay.sh "$W" eval before
```

The loader uses [FSD50K](https://huggingface.co/datasets/Fhrozen/FSD50k/tree/ccf1acaff12f3f4a4c10052dddafbb6d22152c9b), the repository's label mapping and its deterministic [set builder](../tag-baseline/build_set.py). It selects up to 55 positives per tag and 550 extra negatives for tuning. The evaluation set uses up to 45 positives per tag and 450 extra negatives. These sets overrepresent uncommon labels. Their precision and recall need not reflect the mix in any particular library.

Use `tune` and `valid-*` for decisions. Keep `eval`, `test-*`, `drum-hit` and the song controls out of training and calibration. The splits exclude shared uploader identities for this experiment. The [old baseline](../tag-baseline/summarize.py) flags earlier exposure of some classifiers to FSD50K eval. Treat these comparisons as paired regression tests. Some earlier datasets used additional private exclusions that a public checkout cannot verify.

## Replay and compare

After switching revisions, keep the work directory and cached audio fixed. Reinstall dependencies if needed. Set the run name to `phase4` for the rule and UI changes and `phase5` for any candidate that includes a new classifier.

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

## Duration and instrument controls

```sh
for split in valid test; do
  curl -fsSL --retry 3 -o "$W/nsynth-$split.tar.gz" \
    "https://storage.googleapis.com/download.magenta.tensorflow.org/datasets/nsynth/nsynth-$split.jsonwav.tar.gz"
  python scripts/upload-tags/notes.py "$W" "$split"
done
python scripts/upload-tags/field.py "$W"
python scripts/upload-tags/instruments.py "$W"
mkdir -p "$W/drumdata"
curl -fsSL --retry 3 -o "$W/drumdata/train.parquet" \
  "https://huggingface.co/datasets/yojul/one-shot-hip-hop-drums/resolve/07be604e729fcf8f7904bca5328d6b09b1ceed7b/data/train-00000-of-00001.parquet"
python scripts/upload-tags/drums.py "$W"
python scripts/upload-tags/songs.py "$W"
```

Run the same `replay.sh` command for each generated set, replacing `eval` with its set name. Keep each set separate from the original recordings.

- NSynth [valid and test](https://magenta.tensorflow.org/datasets/nsynth) use different instruments. The `-hit` probes crop notes to 0.75, 1.5 or 2.25 seconds. The `-note` controls keep four seconds. The `-tail` clips place the target note at the end of a 15 or 25 second recording and omit the backing instrument from scoring. The `-loop` probes repeat a five-second phrase for 35 seconds.
- `valid-end` and `test-end` place real FSD50K samples after 10 or 20 seconds of background. `valid-repeat` and `test-repeat` repeat those samples for 35, 45 or 60 seconds.
- `valid-solo` uses TinySOL fold 2. `test-solo` uses separately recorded URMP parts with published note timings. The latter has no accordion positives. `drum-hit` checks isolated kicks, hats, snares and claps with single-class annotations. The drum source lacks artist groups. The builders record the dataset revisions and limits.
- `songs` uses 75-second MUSDB18 test excerpts. All selected excerpts have both vocal and drum energy. `songs-minus` removes one of those stems at a time. `songs-stems` retains only vocals and drums for a 35–60 second negative control. Stem bleed and incomplete labels are possible.

## Browser check

Run the production build and import the same name-blinded, duration-stratified set in a fresh Chromium context on both revisions. Use a new output directory per run. The optional environment variable suppresses dynamic compression of large local ONNX files in Vite preview. Keep it identical on both runs. The production assets and browser analysis code are unchanged by this setting.

```sh
DGE_MODELS=full npm run build
# Prepare once. Use the identical sealed files on both runs.
node_modules/.bin/vite-node scripts/upload-tags/browser-set.mjs "$W/eval/eval.json" "$W/audio" "$W/browser-set"
export BENCHMARK_UNCOMPRESSED_ONNX=1
node scripts/benchmarks/run.mjs accuracy "$W/browser-set/manifest.json" "$W/browser-before" --timeout=14000
node_modules/.bin/vite-node scripts/benchmarks/score.mjs "$W/browser-set/manifest.json" \
  "$W/browser-before/graph-export.json" "$W/browser-before/scorecard.json"
```

Only compare exports with all analyses complete. Browser wall time includes the file-picker handoff, worker startup, inference, graph persistence and the benchmark's stability wait. Keep model caches, machine load, browser version and hardware comparable.

Copy each build's policy to its run directory before switching revisions. Run the same commands for `browser-after` on the candidate. Use the current benchmark scripts on both checkouts.

```sh
cp src/audio/taggerPolicy.json "$W/browser-before/tagger-policy.json"
# After the second import and scorecard
cp src/audio/taggerPolicy.json "$W/browser-after/tagger-policy.json"
node_modules/.bin/vite-node scripts/upload-tags/browser-report.mjs \
  "$W/browser-before" "$W/browser-after" "$W/paired-browser.json"
```

The pairing check requires full scans, matching hardware, browser and manifest, complete CLAP and AST jobs, and identical availability of other model families per file. It verifies the trained tagger's revision, every expected whole window, output and overlap. The summary uses the same duration cutoffs as the CLI. A kind such as “sample” describes content and does not determine those durations. The orchestral probes credit a displayed violin under the catalog label “violin / fiddle” in both evaluators.
