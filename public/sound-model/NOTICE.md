Audio model: Xenova/larger_clap_music_and_speech, converted from laion/larger_clap_music_and_speech (Apache-2.0).
https://huggingface.co/Xenova/larger_clap_music_and_speech
https://huggingface.co/laion/larger_clap_music_and_speech

The upload classifiers in learned.json and short-clip.json use frozen CLAP features. Training sources include the following collections.

* FSD50K by Eduardo Fonseca and colleagues, with recordings contributed by Freesound creators. Only development training recordings licensed under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) or [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/) were used. The [dataset and attribution metadata](https://huggingface.co/datasets/Fhrozen/FSD50k/tree/ccf1acaff12f3f4a4c10052dddafbb6d22152c9b) identify the original contributors. The selection script records the title, contributor, license and Freesound link for each training item.
* [NSynth](https://magenta.tensorflow.org/datasets/nsynth), Google Inc., 2017, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Training used cropped notes and ten-second sequences assembled from the training split.

The upload update distributes fitted coefficients. It includes no new training recordings, example vectors or cluster centers. See `scripts/upload-tags/training.md` for the selection, transformations and validation.

Prompt vectors were generated from the exact strings in prompts.json using ClapTextModelWithProjection, q8, from the revision in manifest.json. The runtime bundles only the audio encoder. Scores are cosine similarities, not probabilities.
