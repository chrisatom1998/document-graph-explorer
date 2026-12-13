# Training the upload classifiers

The original experiment fits eight small logistic classifiers on a frozen 512-dimensional CLAP encoder. Two follow-up screens test another 22 labels on the same examples. All three run locally on CPU, with no hosted training job or upload of clips.

## Reproduce the run

Start from the [benchmark setup](README.md) with the pinned audio pack, FFmpeg and a complete CPU validation cache in `$W/cache`. The selector needs `$W/meta/dev.csv` plus both FSD50K metadata files and the trainer reads `$W/tune/tune.json`. Use a work directory outside the checkout. The training run used Python 3.12, NumPy 2.3.5, SciPy 1.17.0 and scikit-learn 1.8.0.

```sh
python scripts/upload-tags/prepare.py "$W/meta" "$W"
python scripts/upload-tags/fsd.py "$W" --train-only
THREADS=1 node scripts/embed-clap.mjs "$W/train/manifest.json" "$W/train/embeddings.jsonl"
git show 0470ead1faa719bd32bbab74557cfc873f837622:public/sound-model/learned.json > "$W/base-learned.json"
OPENBLAS_NUM_THREADS=1 python scripts/upload-tags/train.py "$W" --base "$W/base-learned.json"
OPENBLAS_NUM_THREADS=1 python scripts/upload-tags/train.py "$W" --base "$W/base-learned.json" --secondary
OPENBLAS_NUM_THREADS=1 python scripts/upload-tags/train.py "$W" --base "$W/base-learned.json" --extended
```

The embedder resumes by clip ID. Use a new work directory if the audio, encoder or preprocessing changes. The `git show` step retrieves the original classifier file for comparison. In a shallow checkout, copy that file from the baseline checkout. Omitting `--base` uses the current checkout. Only a compatible CLAP encoder is accepted.

The secondary screen fits drums, bell and clap after weak recall on dev validation. The extended screen adds the remaining 19 distinct mapped labels with at least 15 training positives. Both derive labels from the pinned `dev.csv` through the benchmark's mapping, including individual drum hits. They check the ordered IDs and features against the primary run's digest and leave the original manifest unchanged. They write separate results in `$W/train/secondary` and `$W/train/extended`.

## Selection and labels

- [FSD50K](https://huggingface.co/datasets/Fhrozen/FSD50k/tree/ccf1acaff12f3f4a4c10052dddafbb6d22152c9b) dev train provides the examples. Selection excludes eval IDs and uploaders, every dev validation uploader, and the repository's public reserved clip and uploader families. It accepts only CC0 1.0 and CC BY 3.0 clips. Keep the local attribution record in `train/items.json` with the run.
- In a fixed hash order, each of the initial eight targets draws up to 260 positives, followed by up to 85 positives per competing label and 1,100 other examples. Multi-label clips contribute to multiple counts. Each pass draws at most six clips per uploader. The final fill can include positives.
- Classifier groups come from the app catalog. Sighs and gasps count as breath. Acoustic and electric guitar count as guitar. The trainer checks the resolved display labels from the validation cache against the mapped FSD50K annotations.
- Only FSD50K dev validation selects the cutoffs. Eval labels and predictions never enter the trainer. This guarantees separation for these fits. Historical classifiers have used other data and splits, and this public procedure cannot check the separate private exclusion list used in some earlier experiments.

## Scoring and release checks

The encoder is [Xenova/larger_clap_music_and_speech](https://huggingface.co/Xenova/larger_clap_music_and_speech/tree/e9fd5ac1dbf3280936a7fc3ec8a020453ff184db), using the same q8 weights as the app. Training uses the first 10 seconds of each clip decoded to 48 kHz mono. The trainer independently checks any missing embedding against the embedder's duration and silence conditions. Other missing vectors, duplicate clip IDs and matching training and validation vectors fail the run.

Fit balanced L2 logistic regression on unit vectors at C = 1, 10 and 100. Score the rounded coefficients on every audible validation window, normally taking the highest score per clip. Voice, organ, rain and water retain the app's sustained-sound rule. For clips with two to five scheduled windows, the second-highest score must clear the cutoff. Silent validation clips remain in the denominator. Search thresholds from 0.50 through 0.99 in increments of 0.01, then 0.995 and 0.999.

A classifier must reach 70% precision and 30% recall, with at least eight true positives across three uploaders. One-shot routing requires the same rates on clips up to 2.25 seconds and at least three true positives across two uploaders. Without that support, short positives count as missed. Choose the best eligible F1. Preserve existing tentative status and mark candidates with less than 50% recall as tentative.

| Local output in `$W/train` | Meaning |
| --- | --- |
| `results.json` | Prior single-head results when available, all trials and the best passing trial per label |
| `provenance.json` | Dataset and encoder versions, hashes, support, exclusions and package versions |
| `candidates.json` | Coefficients of passing candidates |
| `learned.json` | Complete local candidate model for the benchmark's `--decide-only --learned "$W/train/learned.json"` replay |

These validation scores describe the classifier in isolation. The app combines several detectors, applies duration and agreement rules and merges aliases. Replay candidates through the full decision chain on validation, freeze the proposed changes, then check held-out clips and instrument negatives. A candidate passing this screen alone does not qualify for release. The trainer never edits the shipped assets.

## Results on dev validation

All three screens used the same feature vectors. Of 2,810 selected clips by 979 uploaders, one had a silent first window. The fits used 2,809 clips by 978 uploaders. Validation covered all 1,704 clips by 1,065 other uploaders. Two validation IDs share a waveform and uploader. No identical waveform crossed between training, validation or evaluation. Repeating the fits on the same machine reproduced all 12 files byte for byte.

All scores below are percentages on the clips used to select cutoffs. Each row compares the original classifier from `0470ead` with the corresponding new classifier in isolation. A dash means no comparable original classifier or no qualifying candidate. The positive counts show training and validation support. The reports include false positives and misses.

### Primary screen

| Label | Positives, train / val | Original F1 | New F1 | Precision | Recall | C | Cutoff | One-shot |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| bird ambience | 129 / 32 | 62.0 | 56.0 | 77.8 | 43.8 | 1 | 0.83 | No |
| crowd ambience | 149 / 55 | 65.1 | 91.1 | 89.5 | 92.7 | 1 | 0.78 | No |
| foley | 268 / 55 | — | — | — | — | — | — | — |
| wind ambience | 82 / 39 | — | 56.2 | 72.0 | 46.2 | 1 | 0.93 | No |
| vocal laugh | 184 / 32 | 67.4 | 91.5 | 100.0 | 84.4 | 1 | 0.90 | Yes |
| vocal breath | 128 / 22 | 31.1 | 73.2 | 78.9 | 68.2 | 100 | 0.88 | Yes |
| spoken phrase | 151 / 55 | 49.1 | 52.9 | 71.9 | 41.8 | 1 | 0.91 | Yes |
| snare | 63 / 52 | 37.0 | 71.8 | 72.5 | 71.2 | 100 | 0.95 | Yes |

Seven of the eight classifiers passed the screening floors. Foley failed. Bird ambience lost F1 despite meeting those floors. Spoken phrase lost recall, and crowd ambience lost one-shot eligibility. These tradeoffs need separate review through the app.

### Secondary screen

| Label | Positives, train / val | Original F1 | New F1 | Precision | Recall | C | Cutoff | One-shot |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| drums | 161 / 174 | 41.7 | 92.4 | 93.5 | 91.4 | 100 | 0.74 | Yes |
| bell | 33 / 55 | 51.1 | 80.4 | 92.9 | 70.9 | 100 | 0.83 | Yes |
| clap | 85 / 49 | 28.6 | 85.7 | 92.9 | 79.6 | 1 | 0.87 | Yes |

The drums classifier alone fired on 14 of the 512 NSynth validation note crops in `valid-hit`. Only one of those notes also reached 0.80 on the drum tagger. On FSD50K validation, every false positive for snare carried both the drums and percussion labels. Four false positives for breath carried the whisper label. Agreement rules, incomplete annotations and differences between isolated notes and full uploads all matter when reading these results.

### Extended screen

| Label | Positives, train / val | Original F1 | New F1 | Precision | Recall | C | Cutoff | One-shot |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| voice | 430 / 150 | 40.4 | 85.7 | 89.8 | 82.0 | 10 | 0.74 | Yes |
| animal sound | 257 / 55 | — | 69.7 | 91.2 | 56.4 | 100 | 0.98 | Yes |
| environmental sound | 238 / 134 | — | 82.4 | 79.3 | 85.8 | 100 | 0.88 | No |
| percussion | 200 / 240 | — | 88.1 | 89.7 | 86.7 | 100 | 0.56 | Yes |
| guitar | 88 / 107 | — | 92.0 | 92.5 | 91.6 | 10 | 0.74 | Yes |
| piano | 94 / 55 | 75.2 | 83.5 | 89.6 | 78.2 | 1 | 0.89 | Yes |
| water ambience | 85 / 55 | 59.4 | 87.0 | 83.3 | 90.9 | 10 | 0.80 | No |
| rain ambience | 88 / 55 | 69.5 | 87.3 | 87.3 | 87.3 | 100 | 0.95 | No |
| kick | 48 / 30 | 0.0 | 69.1 | 76.0 | 63.3 | 10 | 0.83 | Yes |
| cymbal | 37 / 68 | — | 91.9 | 92.5 | 91.2 | 1 | 0.59 | Yes |
| hi-hat | 19 / 43 | — | 83.1 | 94.1 | 74.4 | 10 | 0.57 | Yes |
| machine ambience | 85 / 55 | — | 49.4 | 70.0 | 38.2 | 1 | 0.98 | No |
| vocal shout | 85 / 55 | 47.1 | 86.0 | 88.5 | 83.6 | 10 | 0.83 | Yes |
| vocal scream | 24 / 33 | — | 95.2 | 100.0 | 90.9 | 10 | 0.64 | Yes |
| whisper | 17 / 22 | 39.5 | 87.8 | 94.7 | 81.8 | 1 | 0.58 | Yes |
| bass guitar | 18 / 32 | — | 85.2 | 89.7 | 81.2 | 1 | 0.65 | Yes |
| crash cymbal | 17 / 26 | 65.4 | 80.0 | 83.3 | 76.9 | 1 | 0.90 | Yes |
| mallet instrument | 17 / 22 | 79.1 | 81.1 | 100.0 | 68.2 | 1 | 0.85 | No |
| organ | 25 / 39 | 61.3 | 75.9 | 75.0 | 76.9 | 100 | 0.56 | Yes |

All 19 passed the standalone validation thresholds. Machine ambience reached the 70% precision floor exactly. Organ lost precision and mallet instrument lost recall compared with the original classifiers. Several labels have fewer than 25 training positives, which makes the independent checks especially important.

The NSynth validation controls show why the standalone scores cannot establish performance on an instrument library. On 512 cropped notes, guitar produced 25 true positives and 51 false positives. Organ produced 16 and 57, bass guitar 25 and 23, and piano 9 and 11. Percussion fired on 31 of 480 known negatives. On 192 repeated riffs, guitar produced 8 true positives and 14 false positives, and organ 11 and 22. These counts precede the app's agreement rules.

## Isolated instruments

The second experiment trains the app's one-shot classifiers on the same frozen encoder. Follow the duration-control setup to create the NSynth validation notes, then score `valid-hit` in addition to `tune`. The FSD loader checks WAV lengths, hashes decoded samples for cross-split duplicates and saves durations for selecting negatives. Use the original short-clip coefficients as the comparison.

```sh
python scripts/upload-tags/note_training_data.py "$W"
THREADS=1 node scripts/embed-clap.mjs "$W/train-notes/manifest.json" "$W/train-notes/embeddings.jsonl"
git show 0470ead1faa719bd32bbab74557cfc873f837622:public/sound-model/short-clip.json > "$W/base-short.json"
OPENBLAS_NUM_THREADS=1 python scripts/upload-tags/short_instruments.py "$W" --base "$W/base-short.json"
```

[NSynth](https://magenta.tensorflow.org/datasets/nsynth) by Google Inc. (2017), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), supplied 1,470 training notes from 685 instruments. The loader checks a pinned 768 MiB prefix of the training archive, excludes reserved instrument families and gives each note one duration of 0.75, 1.5 or 2.25 seconds with a 10 ms fade at the cut. The bounded selection and the small number of distinct bass guitars limit generalization. Keep the attribution in `train-notes/items.json` with the clips.

Use only the training split for fitting. Among 937 short FSD50K training clips the negative filter excludes music and ambiguous sources except for isolated percussion. The voice filter also excludes vocal sounds. The classifier uses the existing feature normalization. Its class-balanced logistic fits use C values 0.003, 0.03, 0.3 and 1. The cutoff search checks 512 validation notes from separate instruments, along with the short FSD validation clips. Each candidate needs at least 75% note precision, 30% recall, eight correct detections and coverage of two instruments when available. It must preserve true positives in aggregate and stay within 1% false alarms on known non-target FSD examples. The screen also checks the merged bass-hit alias. The resulting `train-notes/short-clip.json` is a candidate for display replay.

## Sustained synthesizer

Use the NSynth training prefix and one-shot embeddings above, plus the FSD50K training vectors. Prepare the [duration controls](README.md#duration-and-instrument-controls) for the validation split and complete the CPU replays for `tune`, `valid-note`, `valid-phrase`, `valid-loop` and `valid-tail`. Then run the following from the repository root.

```sh
python scripts/upload-tags/phrase_training.py prepare "$W"
THREADS=1 node scripts/embed-clap.mjs "$W/train-phrases/manifest.json" "$W/train-phrases/embeddings.jsonl"
OPENBLAS_NUM_THREADS=1 python scripts/upload-tags/phrase_training.py fit "$W" --base "$W/base-learned.json"
```

The generator rendered 914 ten-second phrases from 628 NSynth instruments. Each instrument contributed one solo. The 143 paired examples each used the same six seconds of backing for two different endings, one with a synthesizer and one without. Notes last one or two seconds with a 10 ms fade. The [source mapping](../audio-model/labelmap.py) counts synthetic sounds and synth leads as synthesizers. Electronic organs provide difficult negatives. The generated manifest records the source hashes and CC BY 4.0 attribution for NSynth, Google Inc. (2017).

The selected fit used 3,994 vectors including the phrases, 1,470 note crops and 1,610 likely negatives from FSD50K dev train. Of these, 617 were positive. The 685 training instruments were disjoint from the 53 validation instruments. The script checks source identities and rejects identical training and validation vectors.

Fifteen logistic fits varied regularization, note augmentation, positive family weights and the weight of field recordings. The screen required 60% precision, 50% recall and hits on at least two instruments for both the classifier alone and agreement with the tagger on notes and loops. It also required a standalone false-positive rate of at most 1% in each FSD50K control group. The best eligible mean F1 was 82.3% with C = 1, a 0.64 cutoff, extra weight for rare positive families and field recordings weighted at 0.25 before normalization. Changing the old cutoff alone failed the screen.

The table reports **development** results from `train-phrases/results.json`. Each cell gives correct detections / false alarms. Agreement requires the tagger to reach 0.5495, with an extra row for the 0.75 loop rule. These comparisons isolate the two scores before the app applies display and coverage rules.

| Validation clips | Positives / clips | Old head | New head | Old with agreement | New with agreement |
| --- | ---: | ---: | ---: | ---: | ---: |
| 4 s notes | 96 / 384 | 77 / 75 | 78 / 28 | 72 / 9 | 72 / 7 |
| 35 s loops | 48 / 192 | 41 / 34 | 44 / 13 | 41 / 11 | 43 / 9 |
| Same loops at 0.75 | 48 / 192 | 41 / 34 | 44 / 13 | 39 / 6 | 41 / 5 |
| 10–25 s phrase prefixes | 48 / 192 | 41 / 34 | 44 / 13 | 41 / 11 | 43 / 9 |
| Changed instrument at the end | 48 / 192 | 48 / 143 | 48 / 138 | 44 / 98 | 44 / 98 |
| FSD50K, over 2.25 s to under 10 s | 0 / 437 | 0 / 5 | 0 / 0 | 0 / 2 | 0 / 0 |
| FSD50K, 10–30 s | 0 / 438 | 0 / 9 | 0 / 2 | 0 / 5 | 0 / 2 |

The FSD50K rows use proxy negatives. Their annotations cannot establish synthesizer recall. The phrase prefixes reuse loop audio. They and the changing-instrument endings were diagnostic only. Endings remain difficult, especially when the backing is an electronic organ. The selected classifier applies above 2.25 seconds through 60 seconds. The earlier classifier remains active on one-shots and songs.

## Foley experiment

The frozen experiment also tried a bank of foley examples. To reproduce it, use the existing FSD50K features and CPU `tune` cache.

```sh
OPENBLAS_NUM_THREADS=1 python scripts/upload-tags/foley_training.py "$W" --base "$W/base-learned.json"
```

The fitter grouped 268 foley positives into 83 centers with at least three recordings each, then quantized the centers to signed bytes. Each window needed a mean cosine similarity of at least 0.70 to its two closest centers. The agreement rule also required a tagger score of at least 0.15 on clips up to 30 seconds. The script rejects near-duplicate training positives and validation windows at cosine similarity of 0.995 or higher.

On 1,704 dev validation clips from 1,065 uploaders with 55 foley positives, the tagger alone at 0.60 had 22 correct detections and 24 false alarms. The centers alone had 30 correct detections and 14 false alarms. Agreement gave 29 correct detections and nine false alarms, or 76.3% precision, 52.7% recall and 62.4% F1. Just seven one-shots were positive, with five detected. These are development scores from `train-foley/results.json`. The frozen classifier failed the later release check. The release omits the bank and keeps the tentative foley rule, including support from a reliable door, knock or footsteps detection.

## Assemble the release

[selection.json](selection.json) selects 15 learned classifiers and three one-shot classifiers. The `maybe` list changes the standalone tier for voice, bell and animal sound while preserving the original song coefficients and tiers. Kick, clap and hi-hat retain their original classifiers. The [decision map](../../docs/tag-decision-map.md) lists the independent tagger rules.

Use the same checkout and completed training outputs to build a staging directory without modifying the app. The assembler checks the original files, the encoder identity and the hashes of the selected candidate files.

```sh
mkdir -p "$W/original-sound-model"
for file in learned.json short-clip.json manifest.json; do
  git show "0470ead:public/sound-model/$file" > "$W/original-sound-model/$file"
done
python scripts/upload-tags/assemble.py "$W" "$W/original-sound-model" "$W/stageRelease"
for file in learned.json short-clip.json manifest.json; do
  cmp "$W/stageRelease/$file" "public/sound-model/$file"
done
for file in calibratedLabels.json sampleOnlyCalibration.json; do
  cmp "$W/stageRelease/$file" "src/audio/$file"
done
```

To reproduce the earlier stages, retain the foley experiment outputs and use the corresponding selection. The tagger policy is a separate file in each revision. Use that revision's app code and policy for replay.

```sh
python scripts/upload-tags/assemble.py "$W" "$W/original-sound-model" "$W/stage4" --phase4
git show d4ffaa9:scripts/upload-tags/selection.json > "$W/frozen-selection.json"
python scripts/upload-tags/assemble.py "$W" "$W/original-sound-model" "$W/stage5" --selection "$W/frozen-selection.json"
```

## Additional one-shot vocal experiments

The complete catalog review identified two vocal effects currently handled by text prompts on longer clips. Explore dedicated CLAP classifiers for **vocal shush** and **vocal hum**. These development experiments leave the frozen browser builds and the prior selection unchanged. There are too few independent positive groups outside the new training collection to qualify either head as a replacement.

Use the clean, single-take CNVVE v1.0 files, with no raw duplicates. The [CC BY 4.0 collection](https://doi.org/10.18419/DARUS-3898) by Ramin Hedeshy, Raphael Menges and Steffen Staab contains 921 recordings. The [preparation](cnvve_data.py) keeps the 48 distinct participant codes in a fixed 32/8/8 split for fitting, calibration and internal validation. The authors report 42 participants, so we can verify code separation only. A request for quiet is positive for vocal shush. A continuous hum is positive for vocal hum. Leave spoken assent and dissent sounds unknown for hum. All calibration and validation recordings are at most 2.25 seconds.

Use environmental and everyday sounds from the existing FSD50K training subset as additional negative examples. Exclude labeled voice, speech, singing, music and breath. Assign uploaders consistently to fit, calibration and internal validation with a fixed hash and 60/20/20 proportions. These are proxy negatives. Apply the same logistic fits, threshold grid, support floors and one-shot restrictions as above, using calibration only for parameter selection. Report internal held-out counts separately for vocal confusions and these additional negatives. No threshold may be chosen on external comparisons. Keep selected candidate weights outside the application model pack. Use the additional vocal controls and new creator examples only to check transfer, respecting their sparse references.

For the proxy subset, exclude vocal, respiratory, crowd, speech and music categories using the explicit [list in the trainer](cnvve_train.py). The Musical Instrument category also implies Music in this subset. The remaining environmental and everyday sounds may contain unlabeled voices. For each uploader take SHA-256 of `dge-cn-proxies-v1|UPLOADER` and reduce the integer modulo five. Use 0–2 for training, 3 for calibration and 4 for validation. Use the same first ten seconds as the original embedding job. All vocal recordings fit in that interval. Stop if group codes overlap or features repeat.

```bash
# Assumes the FSD50K training inputs and embeddings from the initial run
P=scripts/upload-tags
python "$P/cnvve_data.py" "$W/cnvve" --download
THREADS=1 node scripts/embed-clap.mjs "$W/cnvve/manifest.json" "$W/cnvve/vectors-0.jsonl"
OPENBLAS_NUM_THREADS=1 python "$P/cnvve_train.py" "$W"

# Only after fitting, with the extra, voices and ensemble catalog CPU replays available
digest=$(sha256sum "$W/cnvve/candidates.json" | cut -d' ' -f1)
OPENBLAS_NUM_THREADS=1 python "$P/cnvve_train.py" "$W" --transfer "$digest"
```

The fit writes a single private checkpoint for both labels before scoring internal validation. Each classifier sees only its known targets. The transfer step checks that checkpoint against the fit report and uses the highest score across audible windows. `fit.json` and `transfer.json` contain aggregate counts. Treat the test as a comparison of isolated classifier outputs. The app applies additional rules for existing tags, duration and corroboration.

Include the `ensemble-test` references in the transfer check. The humming example comes from one performer. Four unvoiced beatbox recordings give narrow negative controls. Do not infer additional negatives from choir, chanting or the absence of a creator tag.

See [internal validation and transfer results](../../docs/evaluations/upload-accuracy-2026-12-13/vocal/). Both candidates missed all matched external positives, so neither is in the released model pack.
