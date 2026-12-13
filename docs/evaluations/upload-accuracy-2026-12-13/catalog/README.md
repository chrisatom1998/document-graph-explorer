# How accurate are the 172 sound tags?

[Look up a tag](labels.md) · [All counts by source](tags.csv) · [Reference coverage](coverage.csv) · [Full results and intervals](results.json) · [Browser results](../browser/) · [Release decision](../README.md)

For an interactive comparison, save [the offline explorer](explorer.html) using **Download raw file** on GitHub and open it in a browser. Search by tag or alias, filter by sample support and select a tag to inspect the counts. Open **Instrument and recognition names** to see which of the other names in the app share a correction with a DJ tag. The explorer includes aggregate data and runs without a network connection.

The editor offers **172 distinct tags**. The original listening comparison tested a 44-label subset. The wider test gave GPT-6.3 Astra the complete catalog and reused the audio from that comparison. We used new listeners who had no filenames, reference labels or local suggestions.

**Keep local tagging as the default.** On the primary set, the full catalog prompt found 279 more annotated sounds than the revised local system and produced 1,273 more unmatched tags. The narrower, optional switch for drums and siren gave a better balance. A user who wants to inspect suggestions for the wider range can choose **Full catalog** in Music analysis. That method sends eligible audio after consent and leaves the decision to the listener.

These tables preserve the comparison before the [follow-up on short cymbals and water](../short-clips/). The local scores on both sets of FSD50K recordings are unchanged. Some labels, including phone ring, have prior exposure to FSD50K evaluation data. Treat this as a comparison on the same recordings, with separate controls for generalization.

## What the labels mean

The [inventory](inventory.json) maps the original 216 names to the 172 choices after 44 merges. It includes descriptions, alternate spellings and the lists behind the other editing and recognition features. Search reveals 34 choices hidden from the initial list.

| Group | Choices | In the first experiment | Recorded positives and negatives | Creator tags only |
| --- | ---: | ---: | ---: | ---: |
| Sound sources | 46 | 21 | 45 | 1 |
| Production | 96 | 23 | 63 | 33 |
| Character | 30 | 0 | 12 | 18 |
| **Total** | **172** | **44** | **120** | **52** |

Every tag has a positive test example outside the generated controls. **There is no defensible single accuracy percentage for all 172.** For 120 we have at least one test source with both positive and negative references. The other 52 have positive-only evidence from creators. Even some of the 120 have few recordings, few independent sources or only a narrow definition of the tag. Combining unrelated reference sets would give more weight to labels and sounds that happen to recur.

Of the 120, **99** have at least five positive and five negative examples within one recorded test set. **73** also have five or more source groups with positives in that set. These counts describe sample support. They do not guarantee reliable predictions. The [per-tag table](labels.md) includes the number of groups behind each score.

In the [per-tag table](labels.md), the local release had higher F1 than Astra on **61** of the 120 tags with both kinds of references. Nine tied and Astra led on 50. Local improved on the original classifiers for 28 tags, tied on 82 and lost on ten. Only 68 of the 73 well-supported labels meet the same support rule on the specific source shown in the index. Local led Astra on 43 of those 68, Astra led on 25. The reference choice uses only the annotations. A tag counts once, regardless of how often it occurs in a library.

The full prompt was used in 193 separate listening sessions across 30 panels, covering 3,695 development inputs and 5,078 test inputs. Some panels reuse notes or compositions. The 8,773 inputs include edited and generated probes. We count related comparisons separately in the results below.

- Of 172 labels, **158** have a local model or a rule that derives a parent from model estimates. For example, rain ambience can imply ambience. The only prompts for **dry**, **filtered** and **syncopated** are blocked. The remaining 11 labels comprise nine signal descriptors and two manual categories, **reverse effect** and **distorted**. We asked about all of them in the diagnostic. The app preserves the manual and signal-based rules. A missing local detection for a manual category reflects that policy.
- The instrument vocabulary has 67 names, 32 without an equivalent key in the DJ picker. The broader recognition record tracks 190 entries including roles and vocal labels. Of those, 49 lack a corresponding picker key. These lists overlap. For example, a confirmed harpsichord can remain a separate instrument when the listener saves a DJ change.
- Separate [genre and energy estimates](../../genre-energy-2026-10-06/RESULTS.md), style scores and the untested suggestions list sit outside this test. The 138 choices in the initial picker list and the 127 possible additions in assisted review describe different features. The [decision map](../../../tag-decision-map.md) lists the detectors and restrictions for each tag.

## What changed on the same recordings

FSD50K supplies references for **61** of the 172 labels. The expanded mapping adds 17, including applause, footsteps, typing, doors, thunder, trains and separate vocal labels. Some ambiguous negatives remain unknown. Of the 61 labels, 60 have positives in the primary set and 39 in the additional set. Cat meow has no primary positives. The original 44 are scored on the same reference pairs as before.

The local rows use the audio-only CPU replay. **Two labels** means the local release plus drums and siren from the original direct prompt after explicit opt-in. **Astra alone** means the new 172-label prompt. **Six labels** is the candidate selected from that prompt on 1,703 development clips.

### Primary recordings

There are 1,402 recordings, 744 uploaders and 2,633 positive annotations. The 61 labels cover only part of each model’s output. We could score **2,044 of 6,545** local predictions and **3,596 of 8,316** full-prompt Astra predictions. We omitted the 4,501 and 4,720 unjudged predictions respectively from precision. A prediction without a reference counts as neither correct nor incorrect.

| System | Correct | Extra | Missed | Precision | Recall | Micro F1 | Macro F1 | F1 on original 44 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Before | 1,576 | 691 | 1,057 | 69.52% | 59.86% | 64.33% | 64.40% | 63.73% |
| Local release | 1,620 | 424 | 1,013 | 79.26% | 61.53% | 69.28% | 66.77% | 69.28% |
| **Two labels** | 1,657 | 442 | 976 | 78.94% | 62.93% | **70.03%** | 66.98% | **70.21%** |
| Astra alone | 1,899 | 1,697 | 734 | 52.81% | 72.12% | 60.97% | 64.22% | 59.81% |
| Six labels | 1,624 | 372 | 1,009 | 81.36% | 61.68% | 70.17% | 68.22% | 69.41% |

The new local model recovered 44 additional tags while cutting extra tags by 267, or 38.6%. The F1 increase was 4.95 percentage points, with a 95% paired interval from +3.77 to +6.19. Adding the two opt-in estimates raised F1 by another 0.76 points (+0.35 to +1.23). For Astra alone versus local the interval was −11.48 to −5.25 points.

### Additional uploaders

There are 1,193 recordings, 660 different uploaders and 1,921 positive annotations.

| System | Correct | Extra | Missed | Precision | Recall | Micro F1 | Macro F1 | F1 on original 44 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Before | 1,197 | 480 | 724 | 71.38% | 62.31% | 66.54% | 65.03% | 63.31% |
| Local release | 1,121 | 298 | 800 | 79.00% | 58.36% | 67.13% | 68.60% | 63.53% |
| **Two labels** | 1,124 | 302 | 797 | 78.82% | 58.51% | **67.16%** | 69.25% | 63.60% |
| Astra alone | 1,605 | 1,550 | 316 | 50.87% | 83.55% | 63.24% | 64.47% | 62.51% |
| Six labels | 1,116 | 281 | 805 | 79.89% | 58.09% | 67.27% | 69.63% | 63.56% |

Here, the local release cut extra tags by 182 but also lost 76 correct matches. Its F1 improvement is uncertain (−0.75 to +2.02 points). The two-label change is small (−0.11 to +0.20). The wider Astra prompt trailed local by 3.89 points (−6.46 to −1.37). The [original prompt](../astra-transfer.json) scored 71.04% on its 44 labels, well above the 62.51% the catalog prompt scored on the same 44. The prompt and allowed vocabulary matter.

### When splashes and impacts count

The reference definitions matter. The first 44 labels kept the project's original evaluation rules so we could measure changes on an identical test. The newer [training mappings](../../../../scripts/audio-model/fsd50k_extra.py) also call a splash water ambience and several impacts foley. The app explicitly describes splashing water. We repeated the 61-label calculation with those positives, their merged names and the ambience parent. We kept every prediction fixed and left the 792 unknown pairs unscored.

| 61-label micro F1 with added positives | Before | Local release | Two labels | Astra alone |
| --- | ---: | ---: | ---: | ---: |
| Primary, 53 additions on 39 recordings | 64.81% | 68.63% | **69.38%** | 61.64% |
| Additional, 33 additions on 25 recordings | **66.70%** | 66.59% | 66.63% | 63.89% |

The primary gain holds. On the additional recordings the small local gain becomes a **0.12-point decline** using unrounded scores. The revised local system found none of the 21 newly credited water examples, compared with 14 before and 18 for Astra. Each also carries the ambience parent. Of the 44 newly credited foley examples, local found five, the earlier system 15 and Astra 28. These are additional interpretations of known labels on the same recordings. They are not an independent test. [Inspect the counts and checks](fsd-sensitivity.json).

### Why the six-label candidate stayed out

Two of the 1,703 development files have identical audio and labels from the same uploader. Omitting either copy leaves both candidate lists unchanged. We kept the original development counts. The [development screen](selection.json) chose applause, clock, finger snap, thunder, typing and bass guitar. They improved expanded primary F1 by 0.13 points compared with the two-label system. Its interval ran from −0.35 to +0.61. On the additional set the difference was 0.11 points (−0.19 to +0.41). The six-label version also lowered the original primary 44-label score by 0.79 points. That failed the [predefined safeguard](../../../../scripts/upload-tags/catalog.md#choosing-defaults-after-consent). We kept the earlier pair intact.

Before the [one-shot correction](../../../../scripts/upload-tags/release.md#correcting-the-one-shot-holdback), primary F1 on the 61 was 69.08% local, 69.90% with two labels and 69.97% with six. After that correction the scores were 69.19%, 69.95% and 70.08%. The current table includes the [one-shot rain fix](../../../../scripts/upload-tags/release.md#agreement-when-the-second-classifier-cannot-run). Two additional matches and one additional false alarm also counted toward the parent ambience tag. Reapplying the development rules produced the same two lists. The comparison used the same listening answers.

## One-shot recall across sources

The first two rows revisit clips through 2.25 seconds in the cohorts above. The third uses additional short recordings. All rows use the 61 reference labels and show the change from the original to the revised local system. The Astra column uses the full 172-choice prompt. Each 95% interval resamples uploaders. The clusters differ in size and in the types of sounds they contain.

| Source | Clips / uploaders | Recall before → local | Recall change in points, 95% interval | Extras before → local | F1 before → local | Astra F1 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Primary | 72 / 52 | 64/105 → 72/105 | +7.62 (−5.48 to +17.39) | 30 → 14 | 64.32% → 75.39% | 55.07% |
| Additional | 98 / 87 | 68/84 → 57/84 | −13.10 (−22.06 to −6.17) | 31 → 20 | 74.32% → 70.81% | 56.85% |
| Short validation sample | 78 / 72 | 36/50 → 30/50 | −12.00 (−21.74 to −3.77) | 46 → 17 | 54.55% → 61.86% | 42.86% |

Fewer false alarms made F1 rise on the last sample despite worse recall. The original 44-label target was a 15% relative recall gain on primary one-shots. On that subset the measured gain was 15.3%, compared with 12.5% on the expanded 61. Both estimates are uncertain. The declines on the other sets show why a broad claim about one-shot recall would be misleading. [Counts and paired intervals](results.json) include both scopes.

## Additional short recordings

The first two sets differed on short clips. After the model choice, we used the remaining 78 eligible FSD50K validation clips through 2.25 seconds. These come from 72 other uploaders. Foley, animal sounds and field effects dominate. There are 50 positive annotations across 15 of the 61 labels and 40 clips with no mapped positive. Neither drums nor siren has a positive here.

| Scope | Clips | Before | Local release | Astra with the full catalog |
| --- | ---: | ---: | ---: | ---: |
| Expanded 61 | 78 | 54.55% | 61.86% | 42.86% |
| Original 44 | 78 | 50.60% | 52.63% | 38.89% |
| Expanded 61, stricter uploader exclusion | 62 | 46.46% | 58.82% | 40.00% |
| Original 44, stricter uploader exclusion | 62 | 41.27% | 50.00% | 34.15% |

The numbers are micro F1. All four rows use the same 172-tag answers. The last two are a subset of the same test from 56 uploaders absent from the full FSD50K training and evaluation metadata. We kept these counts out of the totals for distinct clips. Older classifiers used this split for validation.

The release recovered 30 of 50 annotations compared with 36 before, and extra tags fell from 46 to 17. Astra found 33 and added 71 extras. The interval for the local F1 change spans −2.58 to +17.96 points. On the original 44, the local release found 15 of 27, down from 21. These results reinforce the need to check recall separately from F1.

## Other recorded and constructed controls

Each row uses its own known decisions. The columns are micro F1. Overlapping notes, simulated edits and repeated performers preclude pooling. The tag counts give the number of labels with at least one positive in each test.

| Source | Clips | Tags | Before | Local | Astra alone |
| --- | ---: | ---: | ---: | ---: | ---: |
| NSynth short note crops | 502 | 13 | 56.65% | 64.74% | 41.45% |
| NSynth full notes | 382 | 17 | 63.88% | 65.12% | 39.57% |
| Drum samples | 250 | 4 | 68.70% | 70.62% | 63.40% |
| Isolated acoustic performances | 100 | 13 | 68.38% | 69.49% | 80.32% |
| MUSDB18 stem edits | 90 | 2 | 44.27% | 71.25% | 97.61% |
| Generated controls | 195 | 76 | 60.41% | 61.21% | 94.40% |

- The short and full notes can share a source. NSynth validation and test contain different notes from overlapping instruments. Training used separate instruments. The four-class drum pack lacks dependable artist grouping and has uncertain clap versus snare negatives.
- The acoustic set covers only four source groups. The oboe comparison used ten oboe recordings with flute and clarinet controls playing the same parts. We left English horn unjudged for oboe. The set also contrasts articulations of bowed strings and percussion. The snare rolls verify a physical roll, without requiring a crescendo. Thirty-two examples use the first 30 seconds.
- The music test measures only drums and voice on three edits of 30 songs. Astra matched all 102 known positive tags and added five against known negatives. It made 1,227 additional suggestions with no reference either way. The score says little about naming instruments or effects beyond those two tags.
- The [generated probes](../../../../scripts/upload-tags/catalog_synthetic.py) reuse designs across five test seeds. The ground truth describes the intended patches and transformations. A creator might describe a sound differently. These results play no part in model selection.
- The [counts](tags.csv) also include local-only IDMT bass notes and URMP solo recordings. Those files stayed out of the remote comparison.

## Recorded comparisons for additional labels

We added 206 recordings from seven comparisons after the first coverage audit. They supplied positive and negative examples for 17 more tags. Four later comparisons added 84 recordings and another 16 tags with both kinds of examples. The last panel added 42 producer recordings and four tags. Each has its own test references. The scores below are micro F1. Groups refer to performers, recordists or collections, so a collection can count as one group even when it contains different instruments. The comparisons did not affect the release choice.

| Source | Clips | Groups | Tags | Before | Local | Astra alone |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Cymbals and hand drums | 36 | 2 | 4 | 48.15% | 48.15% | 35.90% |
| Plucked strings and lamellophones | 45 | 7 | 4 | 40.00% | 40.00% | 51.85% |
| Saxophones and whistling | 40 | 11 | 2 | 77.78% | 77.78% | 83.72% |
| Violin and alto saxophone | 18 | 2 | 2 | 75.86% | 75.86% | 66.67% |
| Steelpan, singing bowls and signals | 35 | 3 | 5 | 78.43% | 78.43% | 42.86% |
| Sung phrases and shushing | 22 | 7 | 3 | 83.33% | 83.33% | 95.00% |
| Vinyl and radio noise | 10 | 3 | 2 | 88.89% | 88.89% | 83.33% |
| Instrument solos | 14 | 8 | 7 | 52.63% | 52.63% | 76.19% |
| Conga and clave | 25 | 1 | 2 | 100.00% | 100.00% | 70.59% |
| Choir and solo voice | 26 | 12 | 4 | 89.36% | 89.36% | 100.00% |
| Guitar and bass effects | 19 | 4 | 4 | 0.00% | 0.00% | 80.00% |
| Producer recordings | 42 | 4 | 4 | 68.75% | 68.75% | 72.73% |

- **Drums and strings.** The local release found seven of nine rides with no extras. It also misidentified 12 of the 15 other cymbal or hat samples as crashes. Neither system found a bongo in nine examples. Astra recovered four of ten banjo samples, while local missed all ten. All banjo notes came from one instrument. Kalimba and jaw harp used different recording setups and short attacks.
- **Winds and melodies.** On matched melodies, Astra identified all ten whistles and local identified seven. Both avoided all ten sung controls. The saxophone comparisons gave different results across registers and pieces. Against lead saxophone, local found all nine violin excerpts and Astra found eight. The comparison has no viola.
- **Steelpan, bowls and signals.** Local found all ten kalimba notes. Both systems missed all ten steel drum notes at the same pitches. Each instrument had one performer. The test includes only two air horn positives.
- **Voices.** The solo phrases and instrument-only parts support both vocal phrase and acapella. They cannot check for the presence of accompaniment under a voice. Shushing has three positives from one person. The comparison sounds vary in duration.
- **Playback noise.** Local found the three vinyl examples with no extras. Astra found all three and called two controls vinyl too. Only two recordings are known positives for static noise. One is a narrow-band receiver recording. Some clips share a recordist with the voice and bowl comparisons.
- **Instrument solos.** Astra found all three bassoon examples and both vibraphones. Local found two bassoons and one vibraphone. Local alone found the mandolin. Both missed the sitar. Each of the seven instruments has just one source group with positives.
- **Conga and clave.** Both systems identified all 12 conga hits. Local found all ten clave hits, while Astra missed all ten. The different strike strengths come from one kit.
- **Choir and solo voice.** Local found 17 of 20 beatbox recordings and two of four choir recordings. Astra found all of them. Both found the chant and hum. These narrow contrasts leave most tag and recording pairs unknown. Separate [experimental classifiers](../vocal/) missed the external hum and shush controls.
- **Guitar and bass effects.** Astra found four of five examples of chorus and three of four of flanging, with no false positives on the matched bypasses. Local missed all nine. Astra also called the reverberant example dry. Repeated performers and gear limit the comparison. Dry has no active local detector.
- **Producer recordings.** Both systems found all nine drum loops and made no errors on the 11 isolated hits. Each recognized one of seven laser effects, and Astra also labeled one of seven other game sounds as a laser. Each found one of two FM synthesizer examples. Local added one false positive on analog sounds. Only Astra found a synth lead, one of the two in the test. Each contrast uses just one creator, with too little independent evidence for an interval or a release decision.

The [control descriptions](../../../../scripts/upload-tags/catalog.md#matched-instrument-and-vocal-controls) explain the permissions, excerpts and matching. Repeated instrument samples do not count as independent evidence about different players or instruments.

## Creator-supplied tags

These checks measure **recall of listed words only**. A missing word in a title or creator tag list cannot establish absence. Output volume helps interpret recall. All counts are within the 172-category picker. A system issuing every possible guess would have perfect recovery here.

| Test set | Clips | Listed positives | Recovered before | Recovered locally | Recovered by Astra | Local suggestions | Astra suggestions |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Freesound creator tags | 393 | 852 | 371 | 367 | 365 | 2,406 | 2,858 |
| Additional creators | 130 | 165 | 51 | 51 | 61 | 702 | 982 |
| Five rare terms | 31 | 31 | 6 | 6 | 8 | 149 | 213 |

The first two sources use 1,082 CC0 or CC BY previews from 598 creators across development and test. There are 226 excerpts from longer recordings. The creator may have described an event outside the excerpt. Historical evaluation and private training exposure limit the independence of the older sources.

The last set was added after a coverage audit. It contributes 31 intact clips from 28 other uploaders, independent of the procedural probes. Some are designed patches. Foghorn bass has a single creator-supplied example, also described as a siren. Neither model recovered it. Of ten synth plucks the local system recovered one and Astra two. This is a reason to seek better references before replacing detectors.

## How to audit these numbers

- [All tags](labels.md) uses a fixed reference preference without inspecting predictions. [All counts](tags.csv) includes every source so a different reference can be inspected. Blank counts denote unmeasured cases. A zero is a measured zero.
- [Coverage](coverage.csv) counts known positives separately by source kind. The recorded columns exclude creator-only tags, local-only material and generated controls. [Results](results.json) include the numbers of predictions on unknown pairs. Native categories that have no picker identity, such as the broader bass label, are outside that accounting.
- [Task digests](sessions.json), [answer digests](answers.json), [source manifest digests](manifests.json), [audio checksums](audio.json) and [scoring instructions](../../../../scripts/upload-tags/catalog.md) let a reviewer distinguish the original collection from a new run. The repository contains aggregate scores and checksums. Audio, credits and per-file decisions stay in the local work directory.
