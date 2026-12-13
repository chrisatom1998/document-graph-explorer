# Which model should label short cymbals and water?

The new hi-hat rule passed both kit checks. The proposed local water cutoff failed. In opt-in Direct listening, use the existing Astra water answer on complete clips up to 2.25 seconds. This changes the scope of one existing request without adding any extra calls.

These are [separate decisions](../../../../scripts/upload-tags/release.md#selection-before-scoring-the-separate-kits) after the [original comparison](../) and the [full 172-choice study](../catalog/). Here, **previous update** means the revised local tagger immediately before these two follow-ups. Only the specified sound is scored in each table. F1 balances precision and recall.

## Hi-hat vs other cymbals

We fitted a logistic classifier to three scores from the existing network on 383 recordings and compared it with a simple rule. On 109 validation examples the rule removed 14 false tags from three projects without removing any correct tags. The fitted candidates lost supported tags on development controls. We selected the simple rule before evaluating two held-out kits.

On a complete one-shot, skip the hi-hat estimate when the crash score reaches 0.50, exceeds hi-hat, and the cymbal score reaches 0.09. This uses the model’s existing scores. A listener confirmation takes precedence. When the detectors disagree about which cymbal they heard, preserve their evidence for the broader drums tag.

| Hi-hat on 156 held-out hits | Found out of 78 | Extra out of 78 | Precision | Recall | F1 |
|---|---:|---:|---:|---:|---:|
| Original local | 69 | 66 | 51.11% | 88.46% | 64.79% |
| Previous update | 78 | 71 | 52.35% | 100% | 68.72% |
| **Local with crash check** | **75** | **25** | **75.00%** | **96.15%** | **84.27%** |
| Blind GPT-6.3 Astra, 172 choices | 44 | 0 | 100% | 56.41% | 72.13% |

Both held-out kits improved. F1 rose from 67.42% to 86.76% on the Alexander Holm recordings and from 73.47% to 76.19% on the Sam Greene recordings. The latter kit was smaller and Astra scored 80% there. Repeated takes within a kit limit the strength of this evidence.

The earlier 528-hit diagnostic gave acoustic F1 of 77.53% originally, 72.18% after the first revision and 83.81% after this check. Electronic F1 went from 61.29% to 69.70% and stayed there. Replaying the TypeScript app decisions over all 684 hits exactly reproduced the selected hi-hat changes and preserved the other tags. The comparison uses cached CLAP and tagger outputs. It does not exercise decoding or UI behavior. See [the full scores and checks](hi-hat.json) and [the recording manifest tool](../../../../scripts/upload-tags/cymbal_panel.py).

## Water in short recordings

The earlier validation labels excluded many splashes. We therefore tested 21 water recordings and 30 confusing dry sounds by 51 different uploaders. No filename or title hints were supplied. Before each trial we fixed its acceptance criteria. The second Astra prompt was tested with three fresh blind sessions on the same 51 clips and 78 previously inspected validation recordings. Those are new decisions on existing audio.

| Water on 51 recordings | Found out of 21 | Extra out of 30 | Precision | Recall | F1 |
|---|---:|---:|---:|---:|---:|
| Original local | 12 | 2 | 85.71% | 57.14% | 68.57% |
| Previous update | 0 | 0 | — | 0% | 0% |
| Local 0.80 cutoff, rejected | 3 | 0 | 100% | 14.29% | 25.00% |
| Astra, 172 choices | 11 | 0 | 100% | 52.38% | 68.75% |
| **Astra, existing 44-choice direct prompt** | **10** | **0** | **100%** | **47.62%** | **64.52%** |

The revised local detector abstains on these hits. Returning a tentative tag above 0.80 did not meet the minimum of five correct additions and 30% recall. Direct listening recovered five of eleven splashes, one of four drops and four of six flows. It beat the current local abstention. Its F1 was lower than the original local rule on these 51 files. Ten positive predictions are limited evidence for precision.

On the 78 short validation recordings the direct prompt found five of ten water positives under [broader references](../catalog/#when-splashes-and-impacts-count), with no false positives. Across validation and the two earlier short subsets it found six of twelve, with no extras. On the original instrument controls, which add three instrument choices to the prompt, it returned water on zero of 250 drum samples and one of 502 short instrument samples.

On the original 61-label comparison, enabling the water exception changes the previous drums-and-siren F1 from 70.034% to 70.019% on the primary set and leaves 67.165% on additional uploaders unchanged. The primary set counts one extra tag. With splashes explicitly credited, the same answer counts as correct and the primary comparison moves from 69.383% to 69.411%. This is a targeted improvement with a small, reference-dependent change to aggregate accuracy.

The local default, the optional full-catalog review, the longer-clip rules, and the setting to keep clips under ten seconds local are unchanged by this decision. Direct-only tags are tentative unless supported by reliable local evidence. [All water counts](water.json) · [Water sources](../../../../scripts/upload-tags/water_panel.py) · [Fixed direct test](../../../../scripts/upload-tags/release.md#conditional-astra-substitution-for-short-water-sounds)

## Checking the original decisions

The [runtime replay](replay.json) compares 9,348 recording entries across 34 cohorts using the same saved inputs before and after the local hi-hat change. One extra tag disappeared on the development set. The 1,402 primary and 1,193 additional recordings had identical local decisions. The entries include repeated material across experiments. The [verification script](../../../../scripts/upload-tags/release_replay.py) checks the decisions and model digests separately from browser timing.
