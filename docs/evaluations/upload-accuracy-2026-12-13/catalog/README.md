# How accurate are the 172 sound tags?

[Look up a tag](labels.md) · [All counts by source](tags.csv) · [Reference coverage](coverage.csv) · [Full results and intervals](results.json) · [Release decision](../README.md)

The editor offers **172 distinct tags**. The original listening comparison tested a 44-label subset. The wider test gave GPT-6.3 Astra the complete catalog and reused the audio from that comparison. We used new listeners who had no filenames, reference labels or local suggestions.

**Keep local tagging as the default.** On the primary set, the full catalog prompt found 283 more annotated sounds than the revised local system and produced 1,275 more unmatched tags. The narrower, optional switch for drums and siren gave a better balance. A user who wants to inspect suggestions for the wider range can choose **Full catalog** in Music analysis. That method sends eligible audio after consent and leaves the decision to the listener.

## What the labels mean

The [inventory](inventory.json) maps the original 216 names to the 172 choices after 44 merges. It includes descriptions, alternate spellings and the lists behind the other editing and recognition features. Search reveals 34 choices hidden from the initial list.

| Group | Choices | In the first experiment | Recorded positives and negatives | Creator tags only |
| --- | ---: | ---: | ---: | ---: |
| Sound sources | 46 | 21 | 29 | 17 |
| Production | 96 | 23 | 45 | 51 |
| Character | 30 | 0 | 9 | 21 |
| **Total** | **172** | **44** | **83** | **89** |

Every tag has a positive test example outside the generated controls. **There is no defensible single accuracy percentage for all 172.** For 83 we have at least one test source with both positive and negative references. The other 89 have positive-only evidence from creators. Even some of the 83 have few recordings, few independent sources or only a narrow definition of the tag. Combining unrelated reference sets would give more weight to labels and sounds that happen to recur.

- The 172 include 161 potential model labels, nine descriptors computed from the signal, and two manual categories, **reverse effect** and **distorted**. We asked about all of them in the diagnostic. The app preserves the manual and signal-based rules. A missing local detection for a manual category reflects that policy.
- The editor for instruments has 67 names, 33 without an equivalent key in the DJ picker. The broader recognition record tracks 190 entries including roles and vocal labels. Of those, 51 lack a corresponding picker key. These lists overlap. For example, a confirmed harpsichord can remain a separate instrument when the listener saves a DJ change.
- The 138 choices in the initial picker list and the 127 possible additions in assisted review describe different features. The [decision map](../../../tag-decision-map.md) lists the detectors and restrictions for each tag.

## What changed on the same recordings

FSD50K supplies references for **61** of the 172 labels. The expanded mapping adds 17, including applause, footsteps, typing, doors, thunder, trains and separate vocal labels. Some ambiguous negatives remain unknown. Of the 61 labels, 60 have positives in the primary set and 39 in the additional set. Cat meow has no primary positives. The original 44 are scored on the same reference pairs as before.

The local rows use the audio-only CPU replay. **Two labels** means the local release plus drums and siren from the original direct prompt after explicit opt-in. **Astra alone** means the new 172-label prompt. **Six labels** is the candidate selected from that prompt on 1,703 development clips.

### Primary recordings

There are 1,402 recordings, 744 uploaders and 2,633 positive annotations.

| System | Correct | Extra | Missed | Precision | Recall | Micro F1 | Macro F1 | F1 on original 44 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Before | 1,576 | 691 | 1,057 | 69.52% | 59.86% | 64.33% | 64.40% | 63.73% |
| Local release | 1,616 | 422 | 1,017 | 79.29% | 61.37% | 69.19% | 66.72% | 69.23% |
| **Two labels** | 1,653 | 440 | 980 | 78.98% | 62.78% | **69.95%** | 66.93% | **70.16%** |
| Astra alone | 1,899 | 1,697 | 734 | 52.81% | 72.12% | 60.97% | 64.22% | 59.81% |
| Six labels | 1,620 | 370 | 1,013 | 81.41% | 61.53% | 70.08% | 68.17% | 69.36% |

The new local model recovered 40 additional tags while cutting extra tags by 269, or 38.9%. The F1 increase was 4.86 percentage points, with a 95% paired interval from +3.65 to +6.13. Adding the two opt-in estimates raised F1 by another 0.76 points (+0.35 to +1.23). For Astra alone versus local the interval was −11.41 to −5.16 points.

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

### Why the six-label candidate stayed out

The [development screen](selection.json) chose applause, clock, finger snap, thunder, typing and bass guitar. They improved expanded primary F1 by 0.13 points compared with the two-label system. Its interval ran from −0.35 to +0.61. On the additional set the difference was 0.11 points (−0.19 to +0.41). The six-label version also lowered the original primary 44-label score by 0.79 points. That failed the [predefined safeguard](../../../../scripts/upload-tags/catalog.md#choosing-defaults-after-consent). We kept the earlier pair intact.

Before the [one-shot correction](../../../../scripts/upload-tags/release.md#correcting-the-one-shot-holdback), primary F1 on the 61 was 69.08% local, 69.90% with two labels and 69.97% with six. Reapplying the development rules produced the same two lists. The comparison used the same listening answers.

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
- [Task digests](sessions.json), [answer digests](answers.json), [source manifest digests](manifests.json) and [scoring instructions](../../../../scripts/upload-tags/catalog.md) let a reviewer distinguish the original collection from a new run. The repository contains aggregate scores and checksums. Audio, credits and per-file decisions stay in the local work directory.
