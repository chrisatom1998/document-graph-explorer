# Accuracy of uploaded sound tags

[All 172 tags](catalog/labels.md) · [Offline explorer](catalog/explorer.html) · [Expanded test](catalog/) · [Browser results](browser/) · [Follow-up on short sounds](short-clips/) · [Scores by scan and duration](scores.csv) · [Reproduction](../../../scripts/upload-tags/README.md)

**Use the updated local classifiers by default.** They made fewer false alarms while finding more of the annotated sounds in the main comparison. After explicit consent, the app can use GPT-6.3 Astra for **drums and siren** on eligible clips. This was the only tested combination that improved both original cohorts while retaining at least a 25% reduction in extra tags on the primary set. The gain on the second cohort was small and uncertain.

The tables below preserve the original two-label comparison. In a [separate short-clip test](short-clips/), we also selected the existing Direct answer for water on complete clips up to 2.25 seconds. This brings the opt-in 61-label result to **70.02%** on the primary set. Local tagging remains the default. A new local hi-hat rule improved F1 from 68.72% to **84.27%** on 156 held-out cymbal hits.

The **172 choices** in the DJ editor cover sources, production and character. The initial benchmark measured 44 of them. A second blind test offered Astra **all 172** and scored each recording only where an annotation was available. FSD50K supports 61 of those labels on the same 1,402 recordings.

| Scope on the primary recordings | Before | Updated local | Local with optional two-label switch | Astra alone |
| --- | ---: | ---: | ---: | ---: |
| Expanded 61 references, full catalog prompt | 64.33% | 69.28% | **70.03%** | 60.97% |
| First 44 references, original prompt | 63.73% | 69.28% | **70.21%** | 68.25% |

Values are micro F1. Both local scores round to 69.28%. The 61-label comparison has 1,620 correct tags and 424 extra tags. The corresponding counts for 44 labels are 1,318 and 287. The local rows use the audio-only replay. The optional switch uses the same two direct answers from the original prompt in both rows. The [expanded comparison](catalog/) includes a six-label alternative that scored 70.17% on 61 labels but fell below the two-label option on the original test. Across all recorded tests, **120 tags** have both positive and negative examples. For the remaining **52**, we report how many creator-supplied tags were recovered. There is no single accuracy figure for all 172.

One caveat concerns splashes and impacts. [Adding the project's extra references](catalog/#when-splashes-and-impacts-count) kept the primary improvement on 61 labels, with local F1 rising from 64.81% to 68.63%. On the additional 1,193 recordings, that interpretation changed a small gain into a small loss, from 66.70% to 66.59%. The updated local release missed all 21 newly credited water sounds across the two sets.

## Original comparison on 44 tags

Across **1,402 original recordings from 744 uploaders**, the local release found 51 additional annotated sounds and produced 222 fewer unmatched tags than the original. F1 rose **5.54 percentage points**, calculated from the unrounded scores. The revised release is a follow-up. We saw the first comparison before deciding which changes to keep.

| Full scan, audio only | Correct tags | Extra tags | Missed tags | Precision | Recall | Micro F1 | Macro F1 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Before | 1,267 | 509 | 933 | 71.34% | 57.59% | 63.73% | 65.37% |
| After phases 1–4 | 1,249 | 342 | 951 | 78.50% | 56.77% | 65.89% | 65.29% |
| Phase 5, frozen | 1,268 | 259 | 932 | 83.04% | 57.64% | 68.04% | 66.22% |
| Local release | 1,318 | 287 | 882 | 82.12% | 59.91% | 69.28% | 68.49% |
| GPT-6.3 Astra alone | 1,709 | 1,099 | 491 | 60.86% | 77.68% | 68.25% | 68.72% |
| Astra for drums and siren | 1,355 | 305 | 845 | 81.63% | 61.59% | 70.21% | 68.78% |
| Astra for 10–30 seconds | 1,583 | 695 | 617 | 69.49% | 71.95% | 70.70% | 70.40% |

Before restoring two one-shot cutoffs, the local release scored 69.09% and the two-label switch scored 70.09%. The [kick and hi-hat fix](../../../scripts/upload-tags/release.md#correcting-the-one-shot-holdback) raised those to 69.23% and 70.16%. The table includes a further [rain correction](../../../scripts/upload-tags/release.md#agreement-when-the-second-classifier-cannot-run). It restores tentative estimates on short clips where a required second model could never supply an answer.

The first three rows and the direct Astra run were [frozen together](frozen/). Astra led the strongest frozen local model by **0.21 points**. Its 95% paired interval ran from −3.06 to +3.26 points. Against the revised local release, Astra trailed by **1.03 points** with an interval from −4.02 to +1.71. Neither comparison establishes a clear overall advantage for Astra. Its higher recall comes with 812 more unmatched tags than the revised local model.

| Change in micro F1 | Difference in points | Paired 95% interval |
| --- | ---: | ---: |
| Phases 1–4 vs before | +2.16 | +0.86 to +3.46 |
| Frozen phase 5 vs before | +4.31 | +2.84 to +5.92 |
| Local release vs before | +5.54 | +4.20 to +6.91 |
| Astra for drums and siren vs local release | +0.93 | +0.44 to +1.49 |
| Astra for 10–30 seconds vs local release | +1.42 | −0.60 to +3.37 |

The last two strategies are exploratory. The duration option uses the existing 10-second boundary. For the other option, a [fixed screen](selection.json) selected two labels on 1,703 separate development recordings. Each needed at least five positives, 60% precision, 30% recall and higher F1 than the local release. On the primary evaluation, Astra improved **drums** from 69.41% to 86.64% F1, but **siren** fell from 74.29% to 69.77% with just 20 positives. We kept the selected pair intact for the second comparison.

### Duration and whole-list accuracy

| Duration | Clips | Before | Phases 1–4 | Frozen phase 5 | Local release | Astra alone |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Up to 2.25 s | 72 | 65.56% | 74.71% | 78.31% | 77.71% | 68.39% |
| Over 2.25 to under 10 s | 710 | 68.32% | 69.40% | 72.51% | 74.20% | 69.01% |
| 10 to 30 s | 620 | 58.79% | 61.33% | 62.30% | 63.17% | 67.49% |

All entries are micro F1. On the 72 primary one-shots, **recall rose 15.3% relative**, just above the 15% target. The original found 59 of 96 annotated sounds. Phases 1–4 and the frozen phase 5 each found 65 (+10.2% relative). The previous local release found 66 (+11.9%) with 10 extra tags. Restoring tentative rain estimates brought the total to 68 of 96 with 11 extra tags, down from 25. That is an increase from 61.46% to 70.83% recall. Just two recovered rain annotations made the difference, and the gain did not repeat on the second set. The paired 95% interval on the primary recall change spans −4.26 to +19.15 percentage points. With 61 reference labels the gain was 12.5% relative, below the original target. See the [short-clip comparison](catalog/#one-shot-recall-across-sources).

Across all durations, the **43.6% drop in extra tags** beat the 25% goal. Macro F1 improved in phase 5. Under the fast scan, F1 went from 63.37% to 68.48%. With reliable tags only it went from 62.62% to 67.26%. Allowing original name hints gave 65.58% to 70.77%. These are separate runs.

| What the entire tag list got right | Before | Phases 1–4 | Frozen phase 5 | Local release | Astra alone |
| --- | ---: | ---: | ---: | ---: | ---: |
| Exact set of measured labels, 1,402 clips | 658 | 747 | 791 | 796 | 545 |
| Exact set with multiple labels, 567 clips | 123 | 141 | 161 | 171 | 187 |
| All annotated tags recovered, allowing extras, 201 clips with multiple families | 7 | 14 | 8 | 8 | 95 |
| At least one extra tag on 450 clips with no mapped positives | 169 | 90 | 66 | 72 | 346 |

Exact matches rose from 46.93% to 56.78% for the local release. Astra scored 38.87%. On recordings with several kinds of sound, Astra recovered more complete sets. The [combination counts](combinations.json) group related tags, such as drums and individual kit pieces, to distinguish several sounds from several descriptions of one sound.

Of the 44 measured labels, 23 improved in F1, 13 tied and eight declined for the release. Voice gained 31 correct tags. Foley removed 74 false alarms at the cost of five misses. The largest losses were snare (47.76% to 43.08%), gong (80.60% to 76.06%) and vocal laugh (72.50% to 68.49%). [Per-label counts](tags.csv) show the tradeoffs for all scan modes. [Astra counts](astra-tags.csv) compare each local revision with the same blind answers.

## Additional uploaders

Astra performed better on **1,193 other recordings from 660 uploaders**. Only 22 of the original 44 labels have positive examples here. Astra recovered 473 more annotations than the local release and added 616 more unmatched tags. Its F1 advantage was 7.51 points (+4.39 to +10.56). Differences between the two groups of recordings mean that neither result alone can choose a model for every sample library.

| Full scan, audio only | Correct tags | Extra tags | Missed tags | Precision | Recall | Micro F1 | Macro F1 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Before | 798 | 336 | 589 | 70.37% | 57.53% | 63.31% | 56.47% |
| After phases 1–4 | 747 | 210 | 640 | 78.06% | 53.86% | 63.74% | 60.59% |
| Phase 5, frozen | 734 | 159 | 653 | 82.19% | 52.92% | 64.39% | 63.77% |
| Local release | 729 | 179 | 658 | 80.29% | 52.56% | 63.53% | 62.72% |
| GPT-6.3 Astra alone | 1,202 | 795 | 185 | 60.19% | 86.66% | 71.04% | 67.62% |
| Astra for drums and siren | 732 | 183 | 655 | 80.00% | 52.78% | 63.60% | 63.88% |
| Astra for 10–30 seconds | 1,007 | 541 | 380 | 65.05% | 72.60% | 68.62% | 68.01% |

The local change from the original was +0.22 points (−1.55 to +2.06) and the two-label switch added just +0.07 points over local (−0.14 to +0.31). There were seven drum positives and no siren positives. The duration option helped on these recordings, but missed the false positive goal on the primary set.

**Short clips remain a risk.** On the 98 additional one-shots, local recall fell from 40/55 to 29/55, with 13 extra tags instead of 22. The stricter Foley rule accounts for ten of those eleven net misses. It found 16 of 33 Foley annotations, down from 26, and cut false alarms from eight to two. Direct Astra recovered 40 across the 44 labels but added 40. Eight of the 44 tags had positive examples. We checked a [third short sample](catalog/#additional-short-recordings) separately. [Full counts](astra-transfer.json) · [per tag](astra-transfer-tags.csv) · [multiple sounds](combinations-transfer.json)

![Paired changes in micro F1 for three uses of Astra on the two groups of recordings](paired-f1.svg)

### Sensitivity to previously used recordings and overlapping labels

Older experiments used 674 of the 1,402 primary recordings. Dropping every uploader associated with those experiments left 409 clips from 315 uploaders. F1 was 60.98% before, 67.70% for the release and 64.55% for Astra. Dropping 18 labels with historical exposure instead gave 60.76%, 67.16% and 67.78%. This second check removes both labels in the optional switch.

All 42 bass guitar references on the primary set also carry the guitar label. Counting every predicted bass guitar as a guitar too raised local F1 to 69.37% and Astra to 69.21%. These [exploratory checks](sensitivity.json) show how the sample and the reference conventions can affect the ranking. They did not change the app defaults.

## Hits, loops and endings

These are separate checks with their own reference labels. F1 counts only known decisions. A dash means the comparison was outside that test. Some sets use the same underlying audio. Their counts must stay separate.

| Control | Clips | Before | Phases 1–4 | Frozen phase 5 | Local release | Astra alone |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| NSynth note crops | 502 | 56.30% | 65.04% | 66.37% | 66.37% | 39.09% |
| URMP isolated instrument passages | 312 | 52.24% | 60.10% | 60.10% | 60.10% | — |
| yojul drum samples | 250 | 68.70% | 70.62% | 60.21% | 70.62% | 67.40% |
| IDMT bass notes | 262 | 46.29% | 59.97% | 55.39% | 55.39% | — |
| NSynth four-second notes | 382 | 68.84% | 69.54% | 71.35% | 71.35% | — |
| NSynth changed instrument near the end | 192 | 29.00% | 35.66% | 35.08% | 35.08% | — |
| Late field events | 159 | 24.43% | 45.19% | 46.75% | 47.26% | 62.34% |
| Late instrument or vocal events | 161 | 36.09% | 54.76% | 54.44% | 54.44% | 64.92% |
| 10–25 s note sequences | 192 | 66.50% | 69.00% | 68.80% | 68.25% | — |
| 35–60 s note loops | 192 | 50.53% | 60.09% | 67.98% | 67.98% | — |
| 35–60 s repeated field events | 159 | 52.21% | 73.33% | 76.53% | 76.53% | — |
| 75 s MUSDB18 songs | 20 | 46.15% | 46.15% | 46.15% | 46.15% | — |
| 75 s mixes missing a stem | 40 | 60.87% | 60.87% | 60.87% | 60.87% | — |
| 10–30 s mixes with and without stems | 90 | 44.27% | 45.45% | 71.25% | 71.25% | 95.77% |

Astra had particular trouble with isolated instrument notes. On the NSynth crops it found 215 reference tags and added 383 others, compared with 296 and 94 locally. The note and drum listening tests used a 47-label vocabulary. We added flute, synthesizer and synth bass. Very short hits received trailing silence for the listening interface. The drum pack has no reliable artist grouping. Its labels leave ambiguous clap and snare negatives unscored.

For the late events, we put real 0.6–10 second sources or field events after 10 or 20 seconds of unrelated background. Listeners received no information about timing. On the field set, Astra found 120 annotated sounds and added 102 others, versus 56 and 18 locally. The difference in F1 favored Astra by 15.08 points (paired interval +6.99 to +23.93). For instruments and vocals the counts were 62 and 28 versus 46 and 22, a 10.48 point difference (+1.18 to +19.90). These constructed checks reuse public material and some backgrounds.

### Isolated hi-hats and other cymbals

The hip-hop pack gave the local system 95.8% precision and only 23% recall for hi-hat. On other recordings the risk ran in the opposite direction. We checked 528 single hits from nine other creator groups with a new blind 172-tag listening test. The [source and scoring protocol](../../../scripts/upload-tags/release.md#extra-test-for-isolated-hi-hats) was set before scoring. The tag for cymbal here means a ride, crash or splash. In the original FSD50K mapping it is also a parent of hi-hat, so those scores are not equivalent.

| Hi-hat reference | Before F1 | Local F1 | Extra tentative rule F1 | Astra F1 |
| --- | ---: | ---: | ---: | ---: |
| 144 hats and 288 other acoustic hits | **77.53%** | 72.18% | 71.64% | 65.56% |
| 25 hats and 71 other electronic hits | 61.29% | 69.70% | 69.70% | **84.21%** |

**The additional rule failed.** Allowing the existing one-shot classifier to suggest a hi-hat when the tagger strongly disagreed added no correct tags and three false alarms on other cymbals. The release does not include this change. Its 129 false alarms included 125 other cymbals, three shakers and one tambourine. The [full comparison](hi-hat.json) separates the nine sources, the counts for each system, and the results for kick, snare and other cymbals.

On acoustic recordings the local release found all 144 hats but added 111 others, compared with 138 correct and 74 extra before. Astra had 79 correct and 18 extra. On electronic recordings the local release had 23 correct and 18 extra versus Astra’s 24 and eight. These sources share instruments and repeated velocity layers. The number of independent recording projects is too small to infer a general advantage for Astra or to switch based on a presumed kit type.

In a [later, separate test](short-clips/) we checked whether strong evidence for another cymbal could remove false hi-hat tags. This approach raised F1 from 68.72% to 84.27% on two reserved kits. It also recovered acoustic F1 on the original diagnostic to 83.81%. The earlier table describes the experiment before this change.

### Where the classifiers are still weak

- The [standalone classifier results](heads.csv) and [synthesizer checks](synth-heads.csv) are separate from the combined display. All newly selected normal CLAP classifiers reached 50% precision and recall on the corresponding overall checks. The synthesizer classifier improved from 62.55% to 79.40% F1 on four-second notes and from 67.23% to 78.95% on loops.
- Some combined decisions missed the 60% precision or 30% recall convention. On the mixed recordings, piano precision was 55.2% and clap recall 26.7%. On the isolated drum controls, hi-hat precision was 95.8% with 23% recall. On cropped NSynth notes, mallet precision was 52.4%. Horn and clarinet remain tentative.
- On 867 [likely negatives](negatives.csv), synthesizer alerts fell from 142 to 15 (1.73%). Horn stayed at 16 (1.85%). Both exceeded the 1% goal. These data cannot establish synthesizer recall. The IDMT control counts generic guitar as absent on bass notes. Bass detections rose from 131 to 185, but generic guitar false alarms also increased from 168 to 219. FSD50K often gives electric bass both labels.
- On the 75-second song checks the local counts stayed unchanged. The replay detected only one drum part out of 20 in the full excerpts. The browser can use additional full-mix evidence. In a separate negative control with just drums and voice at 35–60 seconds, the release added one bass guitar tag in 20 clips. The original added none. Energy and stem removal are imperfect proxies and can leave audible bleed.

## Additional vocal training

We trained separate [humming and shushing classifiers](vocal/) on public vocal recordings and proxy negatives. Their internal vocal F1 scores were 91.23% and 90.91%. On other sources they missed the matched humming example and all three shush examples. Neither classifier is included in the release.

## What changed

1. **Measurement.** We replayed the same recordings and annotations through each revision. We checked content digests, coverage, aliases and displayed decisions. The [benchmark instructions](../../../scripts/upload-tags/README.md) pin the inputs and commands.
2. **Short and late sounds.** One-shots use separate cutoffs. A validated overlapping window can add selected events that start near the end. Repeated evidence can help on 30–60 second loops. The loop rules stop at 60 seconds.
3. **Agreement.** Each label has its own rule. For example, a detected door or footstep can support a weaker foley score. A keyboard estimate needs independent evidence in ambiguous short clips. The [decision map](../../tag-decision-map.md) lists the tests.
4. **Corrections and filtering.** Listener choices outrank detections. The inspector distinguishes confirmations, likely and possible sounds and name hints. A reliable-only filter omits weak suggestions. In a separate [simulation](feedback.json) on 1,141 development recordings from 703 uploaders, matching simulated corrections from other uploaders added ten true and two false positives. This optimistic exercise did not use anyone's private corrections or train the live app.
5. **Training.** The release includes 15 learned classifiers and three one-shot classifiers on the existing CLAP encoder. CPU training used 2,809 eligible FSD50K development clips, 1,470 NSynth training note crops and 914 rendered phrases. The [training recipe](../../../scripts/upload-tags/training.md) explains the individual fits, validation splits and licenses. No user recordings went into training. Reassembling the selected coefficients from the fits reproduced the app's assets byte for byte.

The frozen candidate missed too many drum hits and spoken phrases. We kept the earlier kick, clap and hi-hat classifiers, retained the earlier phrase rule, dropped the experimental foley example bank and marked weaker evidence as tentative. An audit found that two one-shot cutoffs still suppressed kick and hi-hat evidence from the restored classifiers. Restoring those cutoffs for supported one-shots added four matches on two primary clips without changing the extra tag count. A later audit found the coverage problem on short rain sounds. The restored rule found two of the three development examples and produced no false alarms on 408 negatives. The water rule stays conservative because its earlier cutoff produced four false alarms with no positives in that same set. The [follow-up protocol](../../../scripts/upload-tags/release.md) records the changes before scoring that revision. We did not fit any new cutoffs on the evaluation files.

## How to interpret the tests

- A correct tag matches a published label or its mapped alias. An extra tag is a false positive under that mapping, even if the sound is audible. A missed label is a false negative. Precision is the fraction of predictions that matched. Recall is the fraction of reference tags found. Micro F1 is twice the correct count divided by the sum of predicted and reference counts. Macro F1 averages per-label F1 across tags with positive support.
- The primary FSD50K sample overrepresents rare sounds. It has 2,200 positive annotations across 44 labels. We scored all known pairs, including empty answers. A model that guessed nothing would look good on a metric dominated by absent labels. F1 gives no credit for these true negatives.
- The large local runs use the file's audio in a CPU replay of CLAP and the trained tagger, with the app's display rules. This excludes AST, Jamendo, fusion, full-mix classifiers, additional event windows and fast drop selection. We tested the [full production pipeline](browser/) in Chromium separately.
- The blind comparison used GPT-6.3 Astra with medium reasoning and anonymous, metadata-free audio. The 1,402 primary clips went to 29 independent sessions and the second cohort to 26. Sessions received batches of up to five clips with a fixed vocabulary. They received no file names, annotations or local predictions. The primary test used 44.1 kHz mono WAV. The app sends one eligible clip per request. These are model listening sessions, with a separate mocked OpenRouter integration test. They cannot establish provider reliability, price or latency.
- Intervals resample matched uploaders or artists 2,000 times with seed 1729. They reflect sample variability conditional on the recorded decisions. They do not include model randomness, shared listening context or selection effects. Fewer than 20 independent groups means no interval. Controls that reuse a recording, backing track or instrument stay separate.
- The new training, development and evaluation sets exclude shared uploader identities and matching waveforms across partitions. Older classifiers have historical exposure to some public data. The [sensitivity check](routing.json) removes 18 affected labels, including drums and siren. These public results cannot predict accuracy for a particular sample library.
