# Browser audio runtime validation

## Short sound imports on December 13, 2026

On devices that can keep the model workers in memory, opening a local sound
library or using a sound import control starts loading the models. New folder
imports can start that work after reading the first sound. The library shows
the original files as soon as their rows are available. Playback, favorites
and crates work during tagging.

The browser can decode a clip of up to 10 seconds once for the 16, 32, 44.1 and
48 kHz inputs. It checks the decoded length at the boundary so a small amount
of MP3 padding does not turn a 10-second clip into two windows. The pending
audio buffer stays bounded at 27 MB and 32 clips. If a clip leaves that buffer
before its scan, the app can open it again. Each import can keep two clean
FFmpeg workers idle for up to 15 seconds. Each worker retires after 50
decodes. Failed cleanup, cancellation and oversized inputs prevent reuse.

When Quick mode will continue to Full, one window gets a single complete
scan. Standalone Quick requests and longer tracks keep their existing plans.
The separate event check needs two matches to add a track tag. A sample
up to 10 seconds gets at most one window, so the app skips that extra check.
For samples over 2.25 seconds and up to 10 seconds, this also drops a
possible isolated vinyl-scratch observation from the evidence panel.
The dedicated whole-clip detector still runs on samples up to 2.25 seconds.
Longer recordings over 10 seconds retain individual event observations.

With shared memory, at least 12 logical processors and at least 8 GB of
reported memory, the tagger gets a dedicated four-thread worker. Jamendo
keeps its single-thread settings. The key and tempo checks can then run in
parallel. On hosts with at least 16 logical processors and 16 GB of reported
memory, pitch and key run separately from the next clip's preview. Other
devices retain the shared tagger or low-memory path.

On its first analysis request, each retained worker receives the model hashes
the app already checked for that import. This avoids a second manifest request
that can time out while large models load. A worker without verified hashes
still checks the manifest itself before it can reuse saved features.

When deciding whether there is enough pitch information for the key
network, the app stops scanning as soon as it finds a nonempty chroma
frame after the existing pitch checks. The full profile remains available
if the network fails. Running just this check twice on each of the 100
generated clips, alternating order, took 0.45 seconds versus 4.60 seconds.
The 200 eligibility decisions and all 74 eligible fallback profiles matched.
Blocking the key model in Chrome also produced the same fallback key and
confidence as the original build on four generated clips.

### Local measurements

Compared `00c9cd00` and the final production build on the same Apple M5
Max with 36 GB of memory, 18 logical processors and Chrome 158. Each build
ran twice in fresh browser sessions using its local static server.
The complete model pack was already on disk. Timings run
from file selection to a saved graph with completed Full analyses. They
include decoding, inference and saving. Model downloads over the internet
and optional cloud features are outside this measurement.

| Import | Original | Optimized |
| --- | ---: | ---: |
| First 10-second WAV, two runs | 7.78–9.73 s | 5.67–6.84 s |
| New clips after loading, median of 18 | 2.88 s | 1.40 s |
| Ten files together after loading, median of two folders | 24.51 s | 11.46 s |
| Repeated import from the saved library, median of two | 0.37 s | 0.17 s |

Each run used the same 20 distinct generated sounds, from 0.48 to 10 seconds,
across WAV, MP3, FLAC and Ogg. All saved musical results matched across
builds after excluding run identifiers, timestamps and the configuration
marker for the omitted event pass. This comparison checks consistency on
these inputs. It does not measure recognition accuracy against human labels.

To verify the model inputs directly, a separate browser test compared the
first 10 seconds or the entire clip if shorter at 16, 32, 44.1 and 48 kHz.
All 136 decoded buffers matched in length and SHA-256 checksum across
10 WAV, 8 FLAC, 8 MP3 and 8 Ogg files.

In a separate folder test, the final production build imported **100
distinct WAV files in 108.71 seconds**. The same folder took **222.43
seconds** at `00c9cd00`. That is 51% less elapsed time, averaging 1.09
seconds per file with startup and saving included. The first library row
appeared after 0.45 seconds and the first completed result was saved at
6.42 seconds. The files varied in tempo, pitch and length (0.42–10 seconds).
All 100 completed with matching musical results. Decoder starts fell from
200 to 4. The bounded buffer still required some files to be decoded again,
with 164 decoder calls in total, down from 358.

In a separate run, focusing **Add your sounds** gave the models 5.06 seconds
to load before file selection. The first 10-second WAV appeared in the
library 0.23 seconds after selection and finished Full analysis in 3.48
seconds. The Chrome playback test also held back the analysis workers until
the player, favorite and crate controls had all worked.

Vite preview previously compressed the ONNX files on every request. Serving
the weights as binary files and using the new analysis path reduced a fresh
Quick-to-Full import of a 10-second WAV from 35.83 to 7.09 seconds in one
pair of local preview runs. This extra speedup applies specifically to Vite
preview. Hardware, browser load, network speed and recording length affect
the timings.

Compatibility checks also completed with shared memory disabled and with
Chrome reporting 8 GB or 4 GB to the scheduler. These runs exercised the
fallback paths on the same Mac. A device reporting 4 GB uses one model
worker at a time and can take over 10 seconds even on a short sample.

For repeatable measurements with a labeled development set, follow the
[folder import benchmark](benchmarks/dj-and-import.md#3-run-folder-sized-imports).

## Earlier validation

The decoder and worker-lifetime changes are implemented in commit `b61acdacb26e70ceee0c27d30fcb73c90176834b` on draft PR86. They preserve the existing detection policy; no learned accuracy head is enabled by this change.

## Behavior

- Bounded decoding requests one second of lookahead, then crops to the requested sample count. This fixes compressed clips whose decoder tail previously produced a short buffer and caused recognition to fail. The preprocessing identity was revised so previous cached results are not reused under the new decoder.
- On browsers reporting at least 16 GiB through `navigator.deviceMemory`, retain up to four model-family workers while serializing inference. Lower or unknown reported memory retains one worker. Model identity changes, cancellation, worker errors and five-minute idle cleanup release the appropriate workers.
- An outer cleanup handler restores idle cleanup even if reading a file or opening its decoder fails early.

## Same-input detection checks

Twelve real, rights-cleared 10-second OpenMIC development excerpts produce exactly the same 7,428 raw sound scores and 12 auxiliary music scores as the qualified corrected browser reference: maximum absolute difference 0 across 7,440 numeric values. Six paired original-worker/candidate runs also preserve final instruments, sound profile, tempo/key, pitch, notes and coverage. This proves output parity for these inputs, not improved classification accuracy or universal parity.

## Timings

Apple M5 Max, 18 logical CPUs, 36 GiB physical memory; Chrome 154.0.8037.93 reports 32 GiB through `navigator.deviceMemory`. Full `analyzeMusic` mode includes fingerprinting, preview, three sound-model families, tempo/key, aggregation and cache writes. These measurements exclude the file picker, graph rendering and other caller work. Model files were already on local disk; a cold browser cache does not measure internet download time.

| Path | Samples | Median | Observed p95 |
| --- | ---: | ---: | ---: |
| Candidate warm, unseen 10-second excerpts | 10 | 9.895 s | 12.920 s |
| Paired original single-worker warm baseline | 5 | 15.061 s | 18.096 s |
| Candidate cold browser/model cache | 1 | 26.021 s | Not estimated |
| Candidate fresh sessions, cached assets | 1 | 19.553 s | Not estimated |
| Candidate saved-result cache | 12 | 6.45 ms | 10.20 ms |

The candidate median on the same five paired inputs is 10.326 seconds, with each pair improving 31–36%. The observed p95 uses nearest rank and equals the maximum at these small sample sizes. All ten warm unseen excerpts finished below 16 seconds; cold runs did not. These findings do not establish a 16-second whole-song bound.

The timed build used an 8 GiB worker-retention predicate. The final 16 GiB predicate and later outer-cleanup change were qualified separately; this Mac reports 32 GiB, so both predicates select the same four-worker branch. The published source is not being represented as a separately repeated full timing sample.

The sampled browser/driver process-tree RSS peaked at 4.259 GiB versus 2.484 GiB for the baseline. Summed RSS can count shared pages more than once; these are approximate process-tree measurements, not unique memory footprints. Final capability-guard qualification observed four new workers on the first clip and zero on the next unseen clip, with exact raw-score parity. Lifecycle checks cover cancellation and early decoder failure.

## Validation and limits

At the published runtime commit: full lint and app/E2E TypeScript pass; 1,946 tests pass with one skipped. The actual production build and runtime/model/bundle checks pass, and all 67 linked public asset hashes remain unchanged. The final cleanup fix was also exercised through the actual browser module and a complete analysis/cache smoke. GitHub Actions run `37092856583` at this exact commit passed build/test, Docker and all 17 browser E2E tests.

No locked accuracy-test labels were used to select this runtime change. The larger browser-trained recognition policy remains a separate validation task. A previous 153-second synthetic composite took 427.894 seconds on the baseline under concurrent workloads, mostly in AST inference; it is not a real-song accuracy result or a candidate timing. An exploratory WebGPU path changed scores and was not adopted.

## Additional real UI upload check

The final runtime build was also exercised through the actual Add files UI on the same Mac and Chrome. Completion was measured when complete recognition was persisted; graph-ready rendering time was not measured separately. An isolated baseline harness called the prior scheduling implementation directly, so these UI/harness spans are not identical benchmark boundaries.

| Same audio | Updated UI upload to persisted completion | Baseline analyzer call |
| --- | ---: | ---: |
| 10-second CC BY 4.0 OpenMIC development excerpt, fresh context | 13.564 s | 14.084 s |
| 36.571-second continuous CC0 recording, warm unseen input | 43.001 s | 47.901 s |

The longer recording is “The Torrent” by Stereo Surgeon, [Freesound 327722](https://freesound.org/people/Stereo%20Surgeon/sounds/327722/), declared CC0 1.0 in the published FSLD 1.0 metadata. It is a real continuous FX/loop recording, not a full-song benchmark. Its SHA-256 is `0b2caee535ed361bd446b8611d3378b8b614f7668833f65bc22f0df5969af765`.

All seven planned windows completed for AST, Jamendo and CLAP, covering the full 36.571 seconds with no gaps. All 4,333 instrument/sound scores and final instrument decisions, sound profile/evidence and key outputs matched exactly. Tempo remained 140.1 BPM; its confidence differed by 0.0009840726852416992 (candidate 0.644690195719401, baseline 0.6456742684046427). Therefore this is exact sound-detection parity, not bit-for-bit equality of every analysis field. The short upload matched all compared outputs apart from run timestamps.

UI reanalysis of the longer recording completed in 2.189 seconds using cached results where available; some analysis-family requests still occurred. Approximate peak process-tree RSS was 3.997 GiB for the UI test and 2.436 GiB for the baseline. No application page errors or external requests occurred.

The 16-second target applies to tested short excerpts. Longer recordings are allowed to exceed it while preserving coverage. These two examples are not a p50/p95 sample and do not replace the earlier ten-clip warm benchmark.

The additional full-mode UI cancellation attempt did not qualify cancellation: the test waited for a background-only Stop analysis control. This is a test-selector limitation, not evidence of a product failure. Source cancellation tests and the separately recorded real-module lifecycle checks pass; a targeted visible UI cancellation check remains separate.

## Combined speed and trained source release

The measurements above describe the published b61 runtime. They are preserved as baseline evidence and do not measure the staged combined candidate below.

Audio analysis uses the existing local models and serialized model jobs. On a cross-origin isolated host with SharedArrayBuffer, ONNX WASM is configured for up to four threads, capped to reported hardware concurrency when below four. Other hosts use one thread. This does not enable WebGPU or send audio to a service.

Vite dev/preview, Vercel, nginx and the shared desktop/local static server send `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` on both pages and workers. Models and runtime resources remain same-origin. Custom hosts can omit isolation and retain one-thread inference. Cross-origin embedded resources must satisfy CORS/CORP, and opener relationships are isolated; validate optional integrations under the deployment's actual headers. Existing CSP remains in force.

Known recordings of at most thirty seconds share one FFmpeg decode at 16, 44.1 and 48 kHz. Each requested window receives its own copy so transferring a buffer cannot detach retained PCM. Retained sample arrays are bounded to about 12.4 MiB per decoder (additional FFmpeg/output copies exist). One second of decode lookahead preserves delayed codec/resampler tails; results are never padded. Unexpected output beyond thirty seconds falls back to bounded section reads. Long or unknown-duration recordings continue using bounded section reads. Close/abort clears retained PCM.

Whole-stream resampling followed by slicing can differ from separately seeking/resampling each window. Decoder configuration and thread identity therefore invalidate old result caches. Native caches also include the thread identity; PCM hashes remain part of their keys. Model worker result envelopes expose `runtime.backend`, `runtime.configuredInferenceThreads` and `runtime.identity`. These describe configuration, not proof that a cache hit executed inference.

Before promoting a model or reporting performance for this variant, bind the actual source/build/runtime assets and verify the real app's PCM, raw scores, decisions, full window coverage, cancellation and cache paths. Report cold, warm unseen and cache-hit timings separately with duration, hardware, memory and sample count. Repeated same-audio runs with native cache hits do not measure uncached warm inference. This change alone does not establish an accuracy or latency guarantee.


The combined production release now uses the independently frozen learned source policy after all 256 untouched held-out clips completed and passed the predeclared 75% micro-F1 target. It retains the classic dark graph interface requested for this local build.

| Same 256 clips, sparse observed truth | Precision | Recall | F1 |
| --- | ---: | ---: | ---: |
| Original frozen binary baseline | 88.89% | 47.71% | 62.09% |
| Combined frozen source policy | 72.86% | 89.91% | 80.49% |

The candidate has TP196, FP73, FN22 and TN239, with zero failed clips. Only 530 of 5120 class labels are observed (10.35% annotation coverage); 4590 are unknown and unscored. There are 783 positive predictions on unknown truth, which cannot be called correct or false. Definitive decision coverage is91.51% on observed truth and87.11% across all labels. A connected-component bootstrap over 49 groups (1000 resamples, seed20261003) yields an F1 interval of76.55–85.39%. Per-class performance and support vary; this is not an80% accuracy guarantee for every source or arbitrary audio.

Fourteen classes use learned heads and six retain guarded binary fallback decisions: accordion, guitar, piano, saxophone, trombone and violin. The policy is qualified only for complete ten-second OGG full-analysis inputs under `wasm-threads-4-jamendo-1-v2`. Other durations, modes, formats and runtimes remain explicitly outside this release's input qualification. OpenMIC does not validate tempo, key or DJ effects.

Qualification kept AST/CLAP at four WASM threads and Jamendo at one. Four-thread Jamendo aggregation changed 38 of 40 values in the first DEV example by at most 6.95e-8, with no decision change; it was not silently accepted as exact parity. The selected runtime's eight DEV app comparisons preserved 9904 PCM/raw numeric values exactly and 320 source heads within 1.81e-16 with exact states. A separately bound driver DEV run also passed before the locked test. Held-out browser/Node decisions match exactly, with maximum head difference 2.23e-16. No thresholds were tuned on held-out outcomes.

The user requested a read-only live label/score view after the frozen run had started. That reporting amendment changed no policy, model, input selection, retries, stopping rule or inference. The final result is the sealed all 256 evaluation, not a running subset or calibration result.

Final combined production build, app/E2E types and lint pass; 1981 unit tests pass with one skipped. The repeated 20-clip actual Mac UI and longer-recording checks are still being completed. Earlier timing tables remain evidence for their stated builds and boundaries; they are not measurements of the newly activated combined GUI.

Local restart without retraining or downloads:

```sh
cd /Users/chrisjohnson/Documents/Codex/2026-10-02/task-9/audio-combined
npm --ignore-scripts run build
npm run preview -- --host 127.0.0.1 --port 4250 --strictPort
```

The application is served at `http://127.0.0.1:4250/`.

## Preloaded models and side-by-side families (2026-10-04)

The sections above describe serialized inference. This change keeps the same models, thread counts and runtime identity (`wasm-threads-4-jamendo-1-v2`), so saved results stay valid.

- **Preload.** When audio is added, or older tracks are reanalyzed, all four family workers start and load their weights at once instead of one after another on first use. Hosts that retain one worker skip this.
- **Side by side.** On hosts that retain four workers and report at least 8 logical CPUs, AST, CLAP, Jamendo and Essentia run at the same time. Each worker still takes one request at a time. Outputs are applied in the previous fixed order, so results do not depend on which model answers first. Section reads on the single FFmpeg instance are queued. Other hosts keep one serialized queue.
- **Shared workers across Quick and Full.** The worker fingerprint no longer includes the analysis mode, so interleaved Quick and Full requests reuse loaded models instead of discarding them.

Apple M5 Max, 18 logical CPUs, Chrome reporting 32 GiB, Vite dev server, full mode, one sample per row. Saved per-clip results were cleared before each run and every model request executed inference.

| Input | Before | After |
| --- | ---: | ---: |
| First 8-second clip after page load, no preload vs preload (two runs each) | 29.9 s, 23.4 s | 7.4 s, 10.4 s |
| 8-second flute WAV, models warm | 8.8 s | 3.8 s |
| 20-second synthetic WAV, models warm | 14.4 s | 9.6 s |
| 45-second synthetic WAV, models warm | 38.4 s | 21.6 s |

For the three warm rows, the complete analysis JSON (all scores, evidence, tempo, key and notes; run id and timestamps excluded) is byte-identical between the serialized and side-by-side paths. Unit tests cover the same equality with out-of-order completion, including a failing family. Peak memory, batch throughput on large folders and the built app were not measured.

## Pipelined folder ingestion

On hosts that retain four model-family workers and report at least eight logical CPUs, the two-slot decoder queue now lets a ready deeper analysis start while the remaining files receive previews. Previously, every queued Jamendo preview had to finish before any deeper analysis started, leaving the heavier model workers idle during that first pass. Once deeper analysis occupies a slot, pending previews get the other slot; when previews finish, both slots can process deeper analyses. Other hosts keep the existing preview-first scheduling.

The change applies to both Quick and Full analysis through the shared audio ingestion path. Model requests, inference thread counts, preprocessing, output aggregation, coverage and cache identities are unchanged. It removes the initial scheduling barrier; it does not make an individual model invocation faster.

Regression tests cover 100-file Quick and Full imports with mixed filename extensions and mocked decoding/inference. They hold AST and CLAP work pending, verify that both start before all previews finish, verify that all 100 previews still finish, and then verify complete ledgers with exactly one request per model family per three-second file. Queue tests also cover cancellation, failure recovery, the two-slot limit and the serialized fallback. These are scheduling checks, not real-audio throughput measurements; no new latency or speedup percentage has been measured on the user's machine.

## Audio processing work reduction

Tempo and key analysis now share their exact decoded 44.1 kHz excerpts. This reduces the decoder reads for those two jobs from two to one for recordings up to 60 seconds, and from six to three for longer recordings. Retention is bounded to 60 seconds of mono PCM (about 10.6 MB per active analysis). Rhythm receives its own transferable copies; key receives the retained originals. Incomplete decodes are never reused, so key can still retry if rhythm's preparation fails.

On hosts already running model families concurrently, the trained tagger starts alongside AST and CLAP instead of after the sound passes. It still queues behind other work in the existing single-request Jamendo worker. Its results and failure notes are applied in the previous order, preserving intermediate previews and final aggregation. The existing Jamendo warmup now also loads the tagger's session. Other hosts keep sequential inference.

Audio regression tests compare complete results between serial and concurrent execution, including tagger failure; check cancellation with a pending tagger; verify exact PCM hashes after real buffer transfers; and check decoder counts and retry behavior. These changes retain the same models, preprocessing, windows and cache identities. Wall-clock improvements with real model inference have not been measured here.

## Instrument model on the graphics card for full analyses (2026-10-09)

Full analyses now ask for full-precision AST on WebGPU, as quick scans already did; the worker falls back to q8 WASM where WebGPU is missing or fails. AST was about 62% of a full analysis (203 of 327 s for a 4-minute MP3 in headless Chromium on 4 cores), and full-precision AST on WebGPU took 0.4 s a window against 2-3 s for q8 WASM on an Apple Silicon Mac. The instruments worker warms the GPU model first and loads q8 only if the GPU fails.

The trained source policy reads AST scores and was qualified on q8. To judge the change, PR #168 temporarily ran the same fp32 weights on WASM (CI runners have no GPU) through the held-out gate against main. Fast slice (150 Jamendo, 318 MTG key) and full set (500 Jamendo, 318 MTG key) both passed with no number outside its allowed drop. Full set: voice recall 0.934 to 0.947, guitar recall 0.773 to 0.782, violin precision 0.196 to 0.182 (allowed 0.029), voice precision 0.286 to 0.281; drums, synthesizer, piano, bass, trumpet, saxophone, cello recall and tempo/key unchanged. WebGPU kernels can differ from WASM fp32 by float rounding, far below the fp32 vs q8 differences measured here. The policy's qualification statement above (`wasm-threads-4-jamendo-1-v2`) still names the WASM thread configuration; AST's own precision is now fp32 where WebGPU works.
