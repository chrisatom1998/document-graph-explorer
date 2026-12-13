# Do dedicated classifiers help with humming and shushing?

**Keep both classifiers out of the app.** The internal scores looked promising, but neither classifier found a positive example on the matched external recordings. The small external sample limits conclusions about other performers.

We trained two logistic classifiers on embeddings from the existing quantized CLAP model. The [training protocol](../../../../scripts/upload-tags/training.md#additional-one-shot-vocal-experiments) uses the 921 clean [CNVVE recordings](https://doi.org/10.18419/DARUS-3898) by Ramin Hedeshy, Raphael Menges and Steffen Staab, licensed under CC BY 4.0. We kept the 48 source codes together and assigned 575 recordings to training, 180 to calibration and 166 to validation. The paper reports 42 participants. The code split cannot guarantee performer independence.

## Internal validation

| Target | Positive | Negative | Found | False positives | Missed | Precision | Recall | F1 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Humming | 31 | 73 | 26 | 0 | 5 | 100.00% | 83.87% | 91.23% |
| Shushing | 28 | 138 | 25 | 2 | 3 | 92.59% | 89.29% | 90.91% |

These vocal recordings are all one-shots. Humming excludes 62 ambiguous confirmations or declines from the validation counts. Both mistaken shush detections were examples of “psst.” We also used 997 environmental recordings from the FSD50K training split in fitting, 333 in calibration and 291 in validation. These are proxy negatives that can contain unlisted sounds. On the 291, humming fired zero times and shushing twice. The [fit report](fit.json) shows the combined and separate counts.

## Transfer to other sources

We fixed the thresholds at 0.88 for hum and 0.73 for shush on calibration data. Both allow one-shots. We saved a single checkpoint before scoring validation and verified its checksum again for [external testing](transfer.json).

| Target | Source | Positive | Negative | Found | False positives |
| --- | --- | ---: | ---: | ---: | ---: |
| Humming | Stylized hum and unvoiced beatboxing | 1 | 4 | 0 | 0 |
| Humming | Creator tags | 5 | — | 0 | — |
| Shushing | Voice controls | 3 | 3 | 0 | 0 |
| Shushing | Creator tags | 1 | — | 1 | — |

Each matched test has one source group with positives. The creator examples come from two groups for humming and one for shushing. Creator tags only support recovery of the listed positives. The matched tests score only their specified contrasts. These counts cover the standalone classifiers on the cached upload windows. The [full picker results](../catalog/labels.md) measure the app’s decisions separately.
