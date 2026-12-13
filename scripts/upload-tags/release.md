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
