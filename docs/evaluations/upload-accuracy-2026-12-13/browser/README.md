# Browser uploads and import time

[Main comparison](../README.md) · [All 172 DJ tags](../catalog/) · [Reproduction](../../../../scripts/upload-tags/README.md#browser-check)

The app imported each file through the production workers in Chromium 156 on Linux. We used full local analysis without a provider, name hints or saved corrections. Every file completed. We then scored the exported graph with the display rules for the corresponding build. This includes the instrument, timbre, CLAP, tagger, Jamendo, fusion and full-mix paths where eligible. The larger [audio replay](../README.md) has fewer models. The recordings overlap across experiments. Keep the comparisons separate.

## Did the updated tags help?

**On the 36 mixed recordings, local micro F1 rose from 67.92% to 74.75% across 61 reference labels.** Of the 50 known positives, the original found 36 and the candidate 37. Unmatched guesses fell from 20 to 12. The optional drums and siren answers found one more correct tag and removed one extra tag. Using the entire Astra catalog found the same 38 correct answers but added 40 unmatched guesses.

| References and group | Before | Local | Local with drums and siren from Astra | Astra alone |
| --- | ---: | ---: | ---: | ---: |
| [61 on mixed recordings](../catalog/browser-mixed.json), 36 files | 67.92% | 74.75% | **76.77%** | 59.38% |
| [61 on recordings selected around drums and sirens](../catalog/browser-focused.json), 80 files | 59.66% | 63.37% | 65.69% | **69.22%** |
| [Original 44 on mixed recordings](primary-mixed.json), 36 files | 65.85% | 72.73% | **75.32%** | 70.71% |
| [Original 44 on recordings selected around drums and sirens](primary-focused.json), 80 files | 60.28% | 64.59% | 67.22% | **74.23%** |
| [Instrument, drum, ending, loop and mix controls](controls.json), 54 files | 52.80% | **61.29%** | — | [49.66%](../astra-browser-controls.json) |

Each cell is micro F1 on the annotated decisions. A dash means we did not measure that combination. Astra alone uses the full 172 choices on the 61-label rows, the original 44 choices on those rows, and 47 choices on the controls. The two-label switch always uses the original prompt. The control set has 71 positive and 630 negative references. Both local systems scored 68.49% on its 36 one-shots. The improvements came from the longer samples.

The 80-file comparison includes 20 examples each of drums and siren plus 40 controls. These files come from the larger evaluation and exclude all 36 mixed recordings. Three uploaders occur in both panels. On the 61-label task Astra alone recovered 172 positives and added 93 unmatched tags, compared with 128 and 44 locally. With **reliable only** enabled, the two-label switch on the 44-label task scored 62.97% versus 63.37% locally. An Astra answer without reliable local support remains tentative. The gains on the enriched set cannot determine the best model for an upload library.

### How prompting changed the result

The direct model judgments were blind listening sessions with GPT-6.3 Astra. The identical audio and answers were reused across the browser and replay comparisons. On the 36 mixed files, a [second 44-label pass](primary-mixed.json) presented each recording separately, as in the app. Exactly 27 lists matched the original batched answers. Six guesses were added and five removed. The two-label F1 went from 75.32% to 74.36%, and Astra alone from 70.71% to 68.00%. We did not make paid provider requests. This test measures the returned label decisions. It cannot establish service availability, price or latency.

We also asked Astra to check suggestions from the app. That task exposes local guesses and permits additional suggestions. On [the 36 mixed recordings](assisted-after-mixed.json) it added eight matches and removed one, while adding 34 extra guesses and removing six. F1 fell from 72.73% to 62.50%. On [the controls](assisted-after-controls.json) it fell from 61.29% to 54.67%. The upstream review scores were [64.15%](assisted-before-mixed.json) and [50.35%](assisted-before-controls.json). Only identical audio and review requests reused earlier judgments. This supports keeping assisted review separate from the blind two-label switch.

## How long did import take?

The primary check was the 36-file mixed panel. The target was less than 10% additional time. Each number is elapsed time in seconds for a cold browser profile. We imported the same files in the same sequence. The order column indicates which build ran first.

| Panel | First build in pair | Original | Candidate | Change |
| --- | --- | ---: | ---: | ---: |
| [36 mixed](mixed.json) | Candidate v20 | 580.68 | 574.33 | −1.09% |
| [54 controls](controls.json) | Candidate v20 | 974.33 | 972.65 | −0.17% |
| [80 focused](focused.json) | Candidate v20 | 1,359.58 | 1,408.52 | +3.60% |
| [36 mixed, earlier run](first/mixed.json) | Original | 833.49 | 655.82 | −21.32% |
| [54 controls, earlier run](first/controls.json) | Original | 1,366.05 | 948.91 | −30.54% |
| [80 focused, earlier run](first/focused.json) | Original | 1,569.26 | 1,483.03 | −5.49% |

One [additional control pair](rejected-controls.json) failed the clean-run requirement. The v20 build logged a failed background warm-up after 20.58 seconds. It completed all 54 files in 1,213.69 seconds versus 877.97 seconds for the original, **38.24% slower**. Their F1 scores matched the clean pair. We repeated both builds and kept the failed attempt here to show the timing variability. The failure record does not identify a cause. Other activity competed for CPU during the first mixed baseline, so its large apparent speedup is especially uncertain.

**The primary panel met the timing target.** These are observations from one machine. There are too few repetitions to estimate tail latency or claim a general speedup. Browser inputs used anonymous local audio, identical model packs except for the two updated classifier files, and uncompressed ONNX delivery on both builds. The runs exclude any optional remote review time.

## What was verified

The original app was built at `6e81267`. The first candidate was built at `f308159` with v19 display decisions. The second used `9d83be5` and v20, which included the later rain fix. The two candidates had the same learned classifier files. We checked all displayed counts in both tiers and duration slices. The scores and model coverage repeated on the three panels. No panel supplied a new tuning set.

| Panel | Completed | Tagger windows | Clips with an extra ending | Full-mix clips | Fusion clips | Jamendo clips |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Mixed | 36 | 43 | 12 | 12 | 25 | 25 |
| Controls | 54 | 78 | 8 | 18 | 25 | 25 |
| Focused | 80 | 97 | 34 | 34 | 75 | 75 |

The [offline verifier](../../../../scripts/upload-tags/verify_browser.py) checks the shared browser, graph and classifier identities, coverage, counts, archived baseline and elapsed-time ratios. Source manifests and per-file decisions remain outside the repository. The [instructions](../../../../scripts/upload-tags/README.md#check-the-browser-comparisons-without-recordings) explain how to check the public summaries and how to reproduce a run.

## Additional upload timing, partial run

The first four panels of a separate 775-file browser study finished before we stopped the run. These measurements compare the v16 baseline with v20, before the later short-clip changes. We alternated which build ran first and included every completed pair. The incomplete fifth panel is excluded.

| Panel | Paired files | Before, seconds | Updated, seconds | Change |
| --- | ---: | ---: | ---: | ---: |
| 1 | 20 | 179.90 | 178.47 | -0.80% |
| 2 | 45 | 849.73 | 862.69 | +1.53% |
| 3 | 45 | 858.98 | 858.07 | -0.11% |
| 4 | 15 | 344.23 | 512.19 | +48.80% |
| Total | 125 | 2,232.84 | 2,411.42 | +8.00% |

The last panel accounts for most of the extra time. We did not repeat it in reverse order. These results cannot establish that the final build meets the 10% overhead target for all uploads.
