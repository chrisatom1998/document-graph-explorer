# How this upload-tagging experiment chooses a model

Use this protocol before reading the held-out decisions. The [benchmark](README.md) gives preparation and scoring commands. Training and validation are separate from the following comparisons.

## What counts as a win

Compare the original app decisions, the updated rules with existing weights, and the selected local classifiers. The primary measure is **micro F1 on 1,402 original FSD50K evaluation recordings**, pooled across 44 displayed labels. Count every displayed audio estimate, giving each known recording–label pair equal weight. The primary comparison uses the full scan, with no title, folder, reliable-only filter or listener edits. An empty prediction misses every reference tag. An unprocessed recording invalidates the run.

For GPT-6.3 Astra, score the same sounds, vocabulary and aliases with the same metric. A win requires a strictly higher primary F1 than the strongest local run. In that case, use Astra as the primary tagger for the measured scope where a user enables remote audio analysis. Preserve offline analysis, privacy settings, local-only builds, corrections and tags outside the comparison. A tie keeps the local model. This model choice concerns sound recognition. Text assistants use other inputs.

Show uploader-paired 95% bootstrap intervals and macro F1 alongside the point estimate. Explain uncertainty even if a small point difference picks a winner. Break out precision, recall, false positives, short sounds, multi-label recordings, fast scans, reliable tags and name hints. Each is a separate comparison on matched inputs. A recording with no mapped positive is a useful false-positive control. Counting all absent tags as correct would make an empty tagger look deceptively accurate.

## Local checks

- Use `tune` and `valid-*` only for tuning. Freeze the model and policy files before comparing held-out results. Review individual tag precision and recall along with their support. Test a learned classifier in the display path even when it clears the [standalone screen](training.md).
- Target at least a quarter fewer false positives on the full primary comparison and 15% relative recall improvement on one-shots. For the latter, count all 44 labels on the subset of those same FSD50K recordings lasting at most 2.25 seconds. Report isolated hits, orchestral notes and drum controls separately. Look for higher macro F1 and check for losses on previously strong tags. These are engineering goals. Report misses as well as wins.
- Check new normal-tier tagger rules against the 60% precision and 30% recall convention when there are at least five reference positives. For CLAP classifiers check the separate 50% precision and 50% recall convention for a normal trained head. Distinguish a classifier's standalone development screen from its final combined display results. On negative controls flag false-alarm rates over 1%. Treat weakly supported improvements as tentative. Transformed endings, deliberately repeated phrases and source-separated mixes are stress tests with limited truth. Keep them separate from original recordings.
- Additional isolated-note and drum tests, including the direct Astra comparison, check transfer to sound libraries. Review sparse annotations and individual confusions. A kit may include a kick or snare absent from the annotation. In the drum controls a clap and a snare can be acoustically ambiguous.
- Preserve previous coefficients above 60 seconds and check full mixes and mixes with a stem removed. Do not treat a short window from a song as an isolated clip. If a specific change causes a serious regression, hold it back and report both the frozen candidate and the resulting release. Do not fit new cutoffs to the test data.
- Run the production browser builds on identical blinded uploads under comparable load. Check recognition completeness, asset identity and optional model coverage. Target less than 10% extra import time on the matched FSD sample. The browser uses additional models and is a separate end-to-end check. Never pool its counts with the replay.

FSD50K is an annotated public proxy. Unlisted sounds can be audible, previous models have historical exposure to parts of these corpora, and a hand-picked library can have a different mix of sounds. These tests cannot establish a user's personal accuracy.

## Additional check of the opt-in tag review

While the experiment was running, upstream `6e81267` added an opt-in Astra check. It shows the model existing local suggestions and asks for probabilities and a few additions. This differs from identifying sounds from scratch. The local model files, tagger policy and unassisted decisions are unchanged from the original comparison.

Run a separate diagnostic with the app's review prompt on the two fixed browser sets (36 mixed recordings and 54 controls), using the corresponding local tags and up to the first 30 seconds. Score the resulting displayed labels against each set's original annotations. Keep these figures separate from the primary test. A user who has explicitly enabled the remote review can still use it independently of the choice of default local tagger.

## Follow-up after opening the frozen comparison

The [frozen counts](../../docs/evaluations/upload-accuracy-2026-12-13/frozen/) are the original comparison, including the phase 5 candidate at `d4ffaa9`. Preserve this result. Recheck the same decision with `--extra-run release` after holding back regressions. The revised local model has the advantage of knowing which changes failed. Report both decisions and keep the second comparison separate.

Before scoring the revised release, freeze the following changes. Retain the earlier decisions for spoken phrases and longer kick, hi-hat and clap clips. For hits, use the phase 4 rules with the original drum classifiers. The new agreement requirement cost 34 true positives on 250 separate drum samples. Retain phase 4's tentative foley rule. Downgrade weak standalone voice, animal and bell classifiers and mark the wind rule tentative. Keep the other selected classifiers. No new thresholds are fitted. The release SHA-256 digests are `18e73441f69b20d2b1bc8fae80c42e6adb6ca7fd1a2ce8e4f9ccfe950f8b30ed` (learned), `a0c7246688cbe8e128472a819b3ab6df6e63aa1c3ddf28a6ca2cc5e5b05ebba9` (short clips), and `b8ab05a24968180d53370763d86ca8728736e144edd47ce679f43f46a862719d` (tagger policy).

Check a second cohort of all remaining eligible FSD50K evaluation recordings from previously unused uploaders. Compare the frozen versions, the revised release and Astra. Its label mix differs from the primary cohort. Many instrument tags lack positives. Use the same blind prompt, micro F1 and uploader bootstrap. No further model fitting on these data.

Also report the user option to keep clips under 10 seconds local. This pre-existing duration boundary separates the two shorter groups where phase 5 beat Astra from the 10–30 second group where Astra led. This is an exploratory combination on the original recordings. Check its performance separately on the new cohort before recommending it. Do not use this combination to claim a win for an individual model. Longer recordings remain outside the direct test.

## Separate comparison for choosing a model by sound

The revised local release scored 69.09% on the primary recordings. Astra scored 68.25% and led on half the labels. The aggregate result rules out replacing every local detector. Those observations motivated one more experiment. The transfer answers are sealed, the local transfer run is still in progress and its scores have not been opened.

Choose a single fixed list using only the FSD50K **development** recordings in `tune` at most 30 seconds long. Exclude the one longer song. Keep the 44-label prompt and compare with the full local release at `8f8f89b`. For each tag use Astra only if there are at least five development positives, its precision is at least 60%, its recall is at least 30% and its F1 is strictly higher than the release model's F1. Ties stay local. This uses the existing minimum support and tagger screening criteria. Do not fit cutoffs, exclude individual winners by hand or choose labels from the evaluation results.

Apply this list unchanged to both cohorts. Report it alongside the local, Astra and duration options. For the default after consent, prefer a selected-label combination if it raises micro F1 over local on both cohorts and keeps the original primary goal of at least 25% fewer false positives than the old app. Otherwise prefer the duration option if it raises F1 over local on both. If neither replicates, keep local tagging as the default and give users the option of requesting a direct Astra pass. Keep the original all-label decision and these exploratory combinations distinct. Report precision, recall, false positives and paired uncertainty regardless of outcome.

## Additional check of events near the end

Both approaches could affect a short sound at the end of a longer sample. Keep this diagnostic separate from model selection. Present all 320 recordings from the existing field controls in a single shuffled test using the unchanged 44-label prompt, without disclosing the task or starting times. Compare `test-end` and `test-insert` separately. Count only the annotated decisions in each set. Both sets reuse public evaluation material. They provide stress tests of the duration rules and cannot establish independent generalization.

## One recording per listener

The large blind comparison used batches of up to five clips. The app sends one clip per request. To check how much the result varies, repeat the 36 mixed browser clips with a fresh Astra listener per recording, the same prompt and the app's single code `A0001`. Use all answers, including empty arrays. The ordered inputs have SHA-256 `f7719414c68894c6d25c3f4053fcc3e3754380a65b339c42c3c59684c5fdf217`. Report agreement and F1 beside the first judgments. This is a sensitivity check on the same recordings and does not change the model choice. It cannot test provider latency or billing.

## Short musical mixes

The second FSD50K cohort has just seven drum positives. Check how both systems handle real music using the other 30 MUSDB18 test songs, separate from the 20 long controls. Compare the same passage in three versions with a common gain and backing. Use the complete mix, a version without the drum stem and one without the vocal stem. Rotate durations of 10, 15, 20, 25 and 30 seconds. Use the original stem energy criteria, omit ambiguous references and check the two annotated labels only. Keep the full 44-label prompt. Each listener hears just one version of any given song and a mix of all three conditions. Report precision and recall, false alarms by tag and paired uncertainty by artist. These controls are correlated and stem separation may be imperfect. This diagnostic cannot select the default.

## Correcting the one-shot holdback

An audit after the first release comparison found an implementation error. Revision `8f8f89b` restored the original drum classifiers and the phase 4 cutoffs for isolated hits. It omitted the two phase 4 rules for weaker kick and hi-hat scores accompanied by an independent, reliable estimate of the same sound.

Restore exactly those two rules from `b21ab93` for recordings up to and including 2.25 seconds. The thresholds are 0.10 for kick and 0.02 for hi-hat when the second detector agrees. Keep independent detections at 0.60 and 0.20 respectively. Keep all longer recordings unchanged. Apply the duration boundary consistently to name-hint vetoes. Do not fit new weights or cutoffs.

The development audit found 30 additional matches across 11 uploaders with no added false positives on 411 FSD50K validation clips. Some matches are parent labels of the same kit sounds. Recovery of kicks on the 90 development drum clips rose from four to 19 of 24. Use the change if reproduced through the app decision code, with no material regression on the original controls. Run all four modes again. Recheck the previous two selection rules, without changing the recorded blind answers or any reference. Retain the original evidence in version history and report both the previous and corrected counts. This is a follow-up based on development data and a review of the implementation. The evaluation recordings have already been used for comparisons.

## Agreement when the second classifier cannot run

Reviewing one-shot errors exposed two tags that were reachable at 2.25 seconds before phase 5 and unreachable after it, even at a tagger score of 0.999. Both rain and water now require agreement with an independent classifier whose validation excludes one-shots. The [previous results](https://github.com/chrisatom1998/document-graph-explorer/tree/2168527b538e2804ba3ff74f0c151fed66dd4e7f/docs/evaluations/upload-accuracy-2026-12-13) include the resulting misses. This is a follow-up on previously examined test sets.

Check the phase 4 rules on the 411 development one-shots. The unchanged rain cutoff of 0.4504 recovered two of three annotations from different uploaders with zero false alarms. Water at 0.80 produced four false alarms with no annotated positives. Keep the abstention for water. For rain only, allow the phase 4 detector to show a **tentative** result through 2.25 seconds. It cannot veto a filename, count as reliable or corroborate a different detection. Do not fall back on longer recordings, on a failed model run or on any other label. Fit no new thresholds. Verify the development counts in the display path, keep every longer determination fixed and rerun the comparisons on the same audio and Astra answers.

## Extra test for isolated hi-hats

An existing hip-hop drum pack had 23% hi-hat recall despite 95.8% precision. Before examining new drum recordings, we checked whether fitting another CLAP head behind the same gate could help. On the 411 development one-shots, the current one-shot head at its shipped 0.867 cutoff found all 33 reference hi-hats. Four had tagger scores below 0.02, which exclude even a perfect second classifier. The two false positives already qualified under the tagger alone. On the hardware and handclap validation the head found 21 of 24 hats. Two other hats passed the tagger cutoff. No head false alarms occurred on the other 66 drum examples or the 512 note controls. The original one-shot training used FSD50K development audio, so we need other recordings.

Compare the frozen local release with one additional **possible** tag under these conditions only.

- The recording lasts up to and including 2.25 seconds. The app has a valid tagger decision below 0.02 and an existing, tested one-shot production head for hi-hat at or above 0.867. Apply no extra inference or learned weights.
- The main list has no hi-hat for this decision. Preserve listener choices, hidden labels, the reliable filter, the other kit tags and the drums and percussion totals. A disputed hi-hat cannot count as support for another tag. Do not relax any other cutoff.

Use independent licensed acoustic and electronic kits. Use one microphone per take and include open and closed hats, other cymbals or related high-frequency sounds, and other drum hits. Cap longer hits at 2.25 seconds with a short fade. Keep the kit, common creator and presence of edits visible in reporting. Repeated velocities are dependent. Freeze source hashes, selection and references before inference. Evaluate these kits only once for this decision. Keep the historical controls separate. Do not fit on these new files or tune to the observed errors.

Keep the extra rule only if it recovers at least eight additional correct entries from at least two independent sources in the new kits, at least 80% of the newly added tags are correct, and neither acoustic nor electronic F1 declines. Also check the original instrument negatives, isolated hip-hop drums and both expanded FSD50K sets. Require no drop in their aggregate F1 where measured and at most a 1% additional false positive rate on the note negatives. Check that every added tag comes from the intended exact evidence, with no changes to any other label or to reliable-only decisions. Recheck the actual browser path before releasing a change. Otherwise keep the existing rule and publish the result, including any failure to generalize.

### Frozen kit selection

The [source ledger](hi-hat-sources.json) pins 528 individual Git blobs and their labels. [Preparation](hi_hat_panel.py) verifies the file, kit and creator counts and every decoded sample. Use the same 172-choice prompt and anonymous listening protocol as in the [catalog test](catalog.md). Keep this experiment separate from the original 34 cohorts.

- Six acoustic kits from three sampling projects contribute 432 hits. Each kit supplies 24 hats, 24 ride, crash or splash cymbals, 12 kick drums and 12 snares. Choose one microphone per take. Use the named instrument and articulation, or the SFZ key and microphone mapping when filenames are opaque. Exclude controllers, choke effects, secondary microphone copies and silent placeholders. Drum samples provided by DrumGizmo.org for DRS and Muldjord. The remaining kits are from Karoryfer and Wilkinson Audio.
- Six electronic sources contribute 96 hits including 25 hats, 18 other cymbals and 53 other percussion sounds. Keep presets grouped by creator. Include only the synthesized electronic kits from Zerkit. This project uses the MIT license. The other five sources use CC0. A FreePats contributor has credits on an earlier, different percussion diagnostic. A Karoryfer bass instrument occurs in earlier training work. No evidence was found that these drum banks trained the app heads. Encoder pretraining exposure is unknown.
- There are 319 intact hits and 209 cropped to 2.25 seconds. Convert all to mono 44.1 kHz and apply a 10 ms fade to cropped ends. Preserve the originals, source links and license information locally. No audio is distributed. Treat kick, snare and other cymbal labels as secondary checks. Omit uncertain snare negatives on claps and rimshots. The primary comparison is hi-hat versus the other hits.
- The input manifest SHA-256 is `b511e1608d26b8d160d348da69b9f63912a61c4f56834998aa8d1d8b748d6354`. The nine blind sessions use task SHA-256 `5188c17b16d921bd6d7545c460912106cfe50f79d80cca7ff3f4ca900442232e`. The tentative rule uses policy SHA-256 `444ebb7733a1923457f646ea992a88e5bb9ac0fe2ca422ec864c29541b8cfef4`.

Use `python scripts/upload-tags/hi_hat_panel.py "$W" --fetch`, then repeat with `--prepare` and finally without a flag. Use `hats-test` as the standalone cohort for `catalog_listen.py`. The model receives no indication that the examples are percussion.

### Checking the isolated hi-hat result

The [result](../../docs/evaluations/upload-accuracy-2026-12-13/hi-hat.json) records a rejected trial. The nine blind sessions supplied answers with SHA-256 `5c851999cb758c2d5381f95a315cdc0a4a78f683bafa3876aefe7495a510f482`. A fresh listening run can produce different decisions. Check the published arithmetic without audio with the first command. For the paired replay, prepare the frozen local files and listening tasks first. Use the original full-precision sources and the same audio path in both worktrees. The local release in this test is `6009390`. The baseline uses the original decisions in `5f86805`.

```bash
python scripts/upload-tags/hi_hat_report.py docs/evaluations/upload-accuracy-2026-12-13/hi-hat.json --verify
# Work in the candidate checkout with absolute paths W and BASELINE.
mkdir -p "$W/hat-comparisons"
cp "$W/catalog-hats/test.json" "$W/hat-comparisons/hats-test.json"
for arm in before release; do
  (
    set -e
    if [ "$arm" = before ]; then cd "$BASELINE"; fi
    out=$W/hat-comparisons
    node_modules/.bin/vite-node scripts/eval-tag.ts --set "$out/hats-test.json" \
      --audio-dir "$W/catalog-hats/audio" --audio-ext .flac --tag hi-hat,cymbal,kick,snare \
      --cache "$W/cache" --threads 1 --no-sweep --with-fast \
      --out "$out/$arm.json" --decisions "$out/$arm-labels.json"
  ) || exit 1
done
python scripts/upload-tags/hi_hat_report.py "$W/hi-hat.json" --work "$W"
```

The scorer recomputes the disputed cases on the complete one-shot windows from their verified cache. On these 528 files it gave the same three additions as an isolated copy of the TypeScript display code. We checked the reliable-only lists in that copy byte for byte. The raw one-shot score alone cannot identify a valid display decision on a user’s file with missing models or corrections. The app retains its existing behavior.

## Distinguishing one-shot hi-hats from other cymbals

The 528-hit check exposed 125 other cymbals mistaken for hats. This separate experiment tests whether the release can remove some of those mistakes without losing real hi-hats. Preserve the underlying encoder, tagger and head scores. Change only whether a one-shot hi-hat that the existing policy would display passes a final comparison with an already detected crash. The direct drum and percussion evidence, filename veto, other labels, listener decisions and Astra modes keep their existing rules.

[Prepare the comparison](cymbal_panel.py) outside the checkout after the 528-hit and catalog checks. Keep source titles, audio, individual forecasts and licenses local. FSD50K source IDs in the derived manifest point back to the titles, authors and licenses in `meta/dev_clips_info_FSD50K.json`. The [other recordings](cymbal-sources.json) use pinned Git blobs or checksummed CC0 previews. All samples use the same mono conversion and 2.25-second maximum as the first hit test. The sources below were selected without tag predictions.

- **Fit.** Include only CC0 and CC BY 3.0 FSD50K training recordings with either hi-hat or crash cymbal, excluding their intersection, drum kits, snares, bass drums, reserved families and earlier validation or test uploaders. This yields 278 hats and 105 crashes from six uploaders. Thirty-six recordings also served as training data for the previous experiment. One uploader supplies 341 of the 383 examples. The existing tagger may have seen these training clips.
- **Validation.** Use enoe, DanVGC++, a separate VCSL selection and 36 electronic samples from seven Freesound accounts. These 109 examples include 48 hats and 61 other cymbals. The VCSL selection excludes the earlier Clash Cymbals 2 bank. It shares a publisher with earlier evaluation material and stays out of training. Also check the existing short development recordings, hardware drum and note controls.
- **Test.** Sam Greene and Alexander Holm supply 78 hi-hats and 78 other cymbals. These two recording projects contain related takes. They carry CC BY-SA licenses and are reserved exclusively for testing. Three new blind GPT-6.3 Astra sessions used the unchanged 172-label prompt. The listening manifest SHA-256 is `962090201197794c8f54153ce1e28ab2cbbbead63ef57dc496bb1b3aa4892416`. We sealed the responses as `58424779be922847bf33078b04cf17d4ea92e69b79f523b2e9c3f9e150342843` before comparing scores.

```bash
python scripts/upload-tags/cymbal_panel.py "$W" --fetch
python scripts/upload-tags/cymbal_panel.py "$W" --prepare
python scripts/upload-tags/cymbal_panel.py "$W"
mkdir "$W/catalog-metal"
ln -s ../hat-fitting/audio "$W/catalog-metal/audio"
ln -s ../hat-fitting/metal-test.json "$W/catalog-metal/test.json"
python scripts/upload-tags/catalog_listen.py "$W" prepare metal-test
```

### Selection before scoring the separate kits

Use complete single windows through 2.25 seconds with finite scores in range. For a veto, require at least 0.15 on crash and 0.09 on cymbal, the existing one-shot cutoffs. Compare two rules.

1. Require a crash score of at least 0.50 and higher than hi-hat.
2. Fit logistic regression to the three tagger logits for hi-hat, crash cymbal and cymbal. Clip probabilities to the interval from 0.0001 to 0.9999 before taking logits. Use L2 regularization, C = 1, an intercept and inverse square root weights for each uploader and class cell. Rescale to equal total class weight and mean weight one. Test cutoffs from 0.05 to 0.50 in increments of 0.05 on the fitted hi-hat probability. Veto only below the cutoff.

Keep the rule removing the most false hi-hats from the 109 validation clips with no loss of correct hats there or on the existing development controls. Require a reduction on two or more validation projects, including an acoustic kit. Prefer the simple rule on a tie, then the smaller cutoff. If no rule qualifies, stop the trial.

On the separate 156 recordings require at least 25% fewer false hi-hats, at most five points of lost recall, higher overall F1 and no decline in either kit's F1. Also require recovery to at least the original acoustic F1 on the 528-hit diagnostic, no decline in the updated electronic F1, and no loss of correctly tagged hats on the original FSD50K and hip-hop drum comparisons. Do not use a failed test to choose another cutoff.

## One-shot splashes

The [reference sensitivity check](../../docs/evaluations/upload-accuracy-2026-12-13/catalog/#when-splashes-and-impacts-count) changes the interpretation of the earlier water decision. The app's water description explicitly includes splashing. With those positives counted, the existing 0.80 phase 4 rule finds three of six short development examples. One of the four firings remains unmatched. With only the original mapping all four count as false positives.

Check just that existing cutoff through 2.25 seconds as a tentative fallback where a second model is ineligible. Keep the longer recording and reliable-only behavior. Evaluate both original and expanded references, and compare independently on short public recordings of water and other impacts. Require at least five correct additions from at least three creators, 60% precision and 30% recall on fresh short water examples with matched controls and higher F1 with the expanded water references. Require no new reliable-only tags, no loss of the 25% reduction in extra tags on the primary comparison and no material F1 regression on the original 61-label recordings. For this trial use 0.5 percentage points as the maximum tolerated decline on either cohort. Keep the existing release if these checks fail.

### Separate water controls

Before scoring, we selected **51 intact recordings by 51 creators** on Freesound. The [manifest](water_panel.py) records the original public IDs. It includes 11 splashes or sloshes, four individual droplet impacts and six flow sounds. The 30 contrast recordings contain keys, gravel, coins, claps, paper, glass, foliage, metal or a shaker. These are explicit descriptions of other sounds. We never treated a missing creator tag alone as a negative. The two median durations both round to 1.23 seconds. The clips range from 0.25 to 2.1331 seconds. No crops or constructed examples are included.

All recordings arrived after the 554,850-row Freesound metadata snapshot and have different uploader names from that snapshot, FSD50K and the other catalog sources. This reduces the risk of training overlap. Public metadata cannot completely rule out earlier exposure or related recordings. We checked the 36 CC0 and 15 CC BY 4.0 permissions on individual source pages. Keep the local credits alongside the mono FLAC conversions of the previews.

```bash
python scripts/upload-tags/water_panel.py "$W" --download
python scripts/upload-tags/water_panel.py "$W"
python scripts/upload-tags/catalog_listen.py "$W" prepare water-test
```

The recording manifest SHA-256 is `2a882b3b5f6759e6ed0375eff53e3bf75bf8b930cfc5ce08dee9cd7f7703c42d`. A separate GPT-6.3 Astra session processed the anonymous recordings with all 172 choices in 11 batches. It received no information about the target. The task SHA-256 is `b8b4372bca0b33ab1000376ad7a3322671f91b5a1c84b95a820c84e191991ad0` and the sealed answer SHA-256 is `0f1c9f1d089deaab1be35ffa8a4312f67df9532a057c2e2c2f53e8096c56181e`. The single-rule trial uses tagger policy SHA-256 `ee2ba1ed7dcd7ed73e6774763743d1f9a7f425b8de33c5b3a25d1ea174fc54e8`.

### Conditional Astra substitution for short water sounds

The full catalog test exposed a gap for short water sounds. Its prompt mentions splashes. The existing direct prompt mentions streams, trickles, ocean or surf instead. A win under the first prompt cannot establish how the second behaves.

Before obtaining any direct answers on the water controls or 78 validation clips, fix the candidate to **water ambience only**, through 2.25 seconds inclusive, in the existing opt-in by-sound mode. Use the identical 44-choice direct prompt, one new GPT-6.3 Astra session per part of each existing blind listening task, at medium effort. Reuse the 51 plus 78 anonymous waveforms, order and batches exactly. Record hashes for the prompts, batches and predictions. Do not tell the listeners the hypothesis or scores. This tests a choice within the existing direct call. It does not modify the vocabulary of the full 172-choice study.

Require all of the following before changing the opt-in recommendation.

- On the 51 fresh examples, require improved F1 over the release, at least five correct from at least three creators, at least 60% precision and 30% recall.
- Require a separate gain in F1 on the 78 short validation recordings under the broader positive references, and at least 60% precision and 30% recall across those recordings and the 170 short primary and transfer clips combined. These older sets are corroboration. We already inspected the original primary and transfer answers.
- On the 250 earlier isolated instrument and drum controls allow no more than 1% false water tags. This is a specificity check using the slightly longer instrument vocabulary.
- Retain the 25% reduction in extra tags on the primary local comparison and tolerate no more than a 0.5 percentage point F1 decline for either original 61-label cohort in the opt-in comparison. Preserve listener decisions, the reliable-only rule, offline behavior and the existing audio-sharing settings. Do not fall back to another threshold or prompt if this fails.

### Replaying the checks

Keep the release output from the earlier comparisons. In the cymbal directory use the same exact set and audio names as the [manifest tool](cymbal_panel.py). Replay the hi-hat output with one complete cached window per file on all three partitions. The reports use the stems `fit-release`, `valid-release`, `test-release` and `test-before`. The selected rule is applied only after validation. Output the app decisions again under `test-veto` and, on the earlier 528 recordings, `veto`. The verifier requires that the app change precisely the allowed hi-hat decisions with every other tag intact.

The [water scorer](water_trial.py) uses the original release artifacts plus the single-rule trial. Match the same cohorts, reference files and modes with the `splash` prefix. For the fresh controls put reports in `$W/water-comparisons` under `before`, `release`, and `trial`. Each full replay includes the corresponding `-labels.json` decisions. Preserve the original full-catalog questions and answers. The extra direct sessions reuse the recordings after an independent listener has already scored the full catalog. These are separate prompt checks on the same recordings.

```bash
python scripts/upload-tags/cymbal_trial.py "$W" --runtime
python scripts/upload-tags/water_direct.py "$W" --prepare
# Supply separate blind listening answers in each new directory, one batch-N.json per batch.
python scripts/upload-tags/water_direct.py "$W"
python scripts/upload-tags/water_trial.py "$W"
```

The aggregate [short-clip report](../../docs/evaluations/upload-accuracy-2026-12-13/short-clips/) documents the decisions. Neither score file contains waveforms or individual predictions.
