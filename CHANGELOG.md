# Changelog

All notable changes to Document Graph Explorer are documented here.

This project follows the Keep a Changelog format.

## [Unreleased]

### Breaking
- **New Resonance workspace.** The floating toolbar workspace is replaced by a dark three-column layout (Graph / Library / Export tabs, a filter sidebar and a "Why they're connected" inspector). The View/Analyze/Data toolbar, floating filter bar and graph navigator are gone, and a fresh profile now opens in 2D. The README was rewritten to match ([#137](https://github.com/chrisatom1998/document-graph-explorer/pull/137), [#143](https://github.com/chrisatom1998/document-graph-explorer/pull/143), [#173](https://github.com/chrisatom1998/document-graph-explorer/pull/173), [#247](https://github.com/chrisatom1998/document-graph-explorer/pull/247)).
- **Some sound tags were merged or renamed.** noise, vocal breath and synth stab were merged ([#197](https://github.com/chrisatom1998/document-graph-explorer/pull/197)); seven look-alike DJ tags now use their common names ([#224](https://github.com/chrisatom1998/document-graph-explorer/pull/224)); turntable shows as vinyl scratch ([#213](https://github.com/chrisatom1998/document-graph-explorer/pull/213)), vocal harmony as choir ([#214](https://github.com/chrisatom1998/document-graph-explorer/pull/214)), acid bass as acid synth ([#215](https://github.com/chrisatom1998/document-graph-explorer/pull/215)), foley hit as foley ([#225](https://github.com/chrisatom1998/document-graph-explorer/pull/225)), and downlifter as falling ([#205](https://github.com/chrisatom1998/document-graph-explorer/pull/205)). Saved filters or tag corrections that use the old names may no longer match.
- **Fewer tags in the tag picker.** Rarely used tags are hidden until you search for them ([#218](https://github.com/chrisatom1998/document-graph-explorer/pull/218), [#229](https://github.com/chrisatom1998/document-graph-explorer/pull/229); eleven came back in [#223](https://github.com/chrisatom1998/document-graph-explorer/pull/223)), and the distorted and reverse effect tags are hidden until they pass testing on real clips ([#200](https://github.com/chrisatom1998/document-graph-explorer/pull/200)).
- **Saved audio analyses are recomputed.** Tagger updates bump the audio analysis revision (for example [#251](https://github.com/chrisatom1998/document-graph-explorer/pull/251), [#262](https://github.com/chrisatom1998/document-graph-explorer/pull/262), [#267](https://github.com/chrisatom1998/document-graph-explorer/pull/267)), so previously saved analyses refresh the next time the library loads.
- **AI settings migration.** The AI plumbing refactor migrates saved AI settings to the new shape ([#24](https://github.com/chrisatom1998/document-graph-explorer/pull/24)).

### Added
- **Load audio demo** on the welcome screen. It builds eight short clips in the browser (kick, snare, hat, shaker, two bass loops, a pad and a pluck) and ingests them on this device, so the sound graph can be tried without a sample pack.
- Gemini 3.7 Flash (`google/gemini-3.7-flash`) in the OpenRouter chat and enrichment model pickers. Chat lists it with the other fast-tier options; enrichment lists it next to Gemini 3.1 Flash Lite so corpus runs can use the latest Flash without leaving the cheap tier. ([#75](https://github.com/chrisatom1998/document-graph-explorer/pull/75))
- Additional curated OpenRouter models that fill provider gaps: enrichment adds GPT-5.6 Luna, DeepSeek V4 Flash, and MiniMax M3; chat adds GPT-5.6 Sol, Grok 4.6, DeepSeek V4 Pro, and Luna. Defaults stay Claude Sonnet 5 (chat) and Gemini 3.1 Flash Lite (enrichment).
- **Add a folder** (Google Drive-style folder ingest): a first-class picker on the welcome screen and toolbar that selects a directory once and ingests every relevant file inside it, subfolders included — no drilling into subfolders or drag-and-drop required. Uses `window.showDirectoryPicker()` where available, falling back to a `webkitdirectory` folder-upload picker elsewhere; both paths run the same relevance filters as a folder drop (`.gitignore`, ignored dirs, lockfiles, dotfiles, size caps, ignored-tray routing). One-shot import — live syncing stays with the corpus switcher's "Watch a folder". ([#16](https://github.com/chrisatom1998/document-graph-explorer/pull/16))
- Source-code and repository ingest: dropping a project folder (or picking `.ts`/`.py`/`.go`/`.rs` and similar files) parses them as graph documents. Relative imports, includes, and `mod` declarations become high-confidence reference edges, resolved against the importing file's path (including extensionless specifiers and `index.ts` / `__init__.py`). Folder walks honor `.gitignore`, skip lockfiles and minified bundles, and ignore additional build trees (`vendor`, `target`, `coverage`, …). ([#15](https://github.com/chrisatom1998/document-graph-explorer/pull/15))
- Visual snapshot compare: **Compare** in the snapshots drawer paints added (green) and updated (amber) documents on the live graph, lists titles that exist only in the snapshot, and frames the changed set. ([#15](https://github.com/chrisatom1998/document-graph-explorer/pull/15))
- Graph filter facets for connection kind (links / similar / keywords / entities) and recency (any time / 30d / 90d / 1y). Search results and scene emphasis intersect the active filter (search ∩ filter). ([#15](https://github.com/chrisatom1998/document-graph-explorer/pull/15))
- Settings **About** shows this origin's IndexedDB usage vs quota, with a warning toast when ingest starts and storage is ≥90% full. ([#15](https://github.com/chrisatom1998/document-graph-explorer/pull/15))
- Selective cache eviction: uncheck **Cache embeddings for instant reload**, or **Clear embeddings** / **Clear original files**, without wiping the graph. ([#15](https://github.com/chrisatom1998/document-graph-explorer/pull/15))
- Recognition settings: scanned-PDF OCR language (English bundled; extra Tesseract packs drop into `public/ocr/lang/`) and page cap (10/20/40/80). Semantic search can skip BGE's English instruction prefix for mixed-language queries. ([#15](https://github.com/chrisatom1998/document-graph-explorer/pull/15))
- Installable web app: `manifest.webmanifest` plus theme-color / apple-touch metadata (no service worker — keeps the air-gap CSP). Linux AppImage target via `npm run dist:linux`. ([#15](https://github.com/chrisatom1998/document-graph-explorer/pull/15))
- Security headers on all deployment targets: `Permissions-Policy` (camera/microphone/geolocation/payment/usb/serial disabled) and `Strict-Transport-Security` (`max-age=63072000; includeSubDomains`) in `vercel.json`, Docker nginx headers, and the `DEPLOYMENT.md` nginx example. Vite dev headers get `Permissions-Policy` only (no HSTS on plain HTTP). ([#12](https://github.com/chrisatom1998/document-graph-explorer/pull/12))
- usd-agent (`tools/usd_pipeline/usd_agent.py`): an LLM agent whose tools are OpenUSD stage operations — ask natural-language questions about an exported corpus stage (clusters, documents, connections with evidence, view variants) and it answers by querying prims via `usd-core`, never by guessing. Providers: OpenRouter (cloud), Ollama (local), or a network-free mock used by its `selftest` mode, which exercises every tool plus the full agent loop against a real stage.
- Performance benchmarks (`docs/benchmarks.md`): measured ingest throughput (~11 docs/s end-to-end on the 100-PDF demo corpus), layout convergence from 100 to 2,000 nodes (under 6 s to settle at 2,000 via the production worker driven headless by `npm run bench:layout`), render frame rate (holds the 120 Hz display cap through 2,000 nodes / 8,400 edges), and OpenUSD export build time (linear, 19 ms at 2,000 nodes), with methodology and caveats.
- OpenUSD export: **Data → Export OpenUSD scene** serializes the graph as a composed `.usda` stage — document/topic nodes as Sphere prims carrying a `docGraph:` custom-attribute schema (title, topics, entities, keywords, status), edges as one BasisCurves prim per kind with parallel weight/evidence arrays, translucent cluster hulls, and a `graphView` variantSet switching detailed vs summary views. Validated against stock `usdchecker`. A new Python pipeline CLI (`tools/usd_pipeline/usd_pipeline.py`, Pixar `usd-core`) re-validates every schema invariant, exercises the variants through composition, and packages `.usdz`; see `docs/openusd-pipeline.md`.
- Explore a local audio library: import clips or a whole folder of sounds and see which ones sound alike on the map ([#81](https://github.com/chrisatom1998/document-graph-explorer/pull/81), [#86](https://github.com/chrisatom1998/document-graph-explorer/pull/86), [#137](https://github.com/chrisatom1998/document-graph-explorer/pull/137)).
- Music mode shows BPM, key with Camelot notation, estimated genre and energy, and the closest tracks with reasons ([#88](https://github.com/chrisatom1998/document-graph-explorer/pull/88), [#128](https://github.com/chrisatom1998/document-graph-explorer/pull/128), [#151](https://github.com/chrisatom1998/document-graph-explorer/pull/151)).
- Mix points find intros, drops, breakdowns and outros ([#135](https://github.com/chrisatom1998/document-graph-explorer/pull/135)), and "Mix with" is fast on large libraries ([#126](https://github.com/chrisatom1998/document-graph-explorer/pull/126)).
- Duplicates and remixes are grouped together as versions ([#130](https://github.com/chrisatom1998/document-graph-explorer/pull/130)).
- Export BPM, key and sound tags to Rekordbox ([#127](https://github.com/chrisatom1998/document-graph-explorer/pull/127)).
- Built-in sound tagger for instruments and DJ sounds ([#129](https://github.com/chrisatom1998/document-graph-explorer/pull/129)), trained on SoundCloud tracks, DJ effect clips and FSD50K labels ([#141](https://github.com/chrisatom1998/document-graph-explorer/pull/141), [#195](https://github.com/chrisatom1998/document-graph-explorer/pull/195)), with short-clip one-shot detectors and more DJ heads ([#91](https://github.com/chrisatom1998/document-graph-explorer/pull/91), [#94](https://github.com/chrisatom1998/document-graph-explorer/pull/94), [#108](https://github.com/chrisatom1998/document-graph-explorer/pull/108), [#110](https://github.com/chrisatom1998/document-graph-explorer/pull/110)).
- The tagger now covers dozens more tags, including kalimba, djembe, hand and tuned percussion, bell, bass guitar, hi-hat, crash cymbal, whisper, voice, kick, clap, organ, gong, laser, riser, conga, acid synth, synth lead, vocoder vocal, record stop, glitch effect, choir, rimshot and staccato ([#188](https://github.com/chrisatom1998/document-graph-explorer/pull/188), [#199](https://github.com/chrisatom1998/document-graph-explorer/pull/199), [#206](https://github.com/chrisatom1998/document-graph-explorer/pull/206), [#207](https://github.com/chrisatom1998/document-graph-explorer/pull/207), [#208](https://github.com/chrisatom1998/document-graph-explorer/pull/208), [#234](https://github.com/chrisatom1998/document-graph-explorer/pull/234), [#236](https://github.com/chrisatom1998/document-graph-explorer/pull/236), [#241](https://github.com/chrisatom1998/document-graph-explorer/pull/241), [#242](https://github.com/chrisatom1998/document-graph-explorer/pull/242), [#244](https://github.com/chrisatom1998/document-graph-explorer/pull/244), [#245](https://github.com/chrisatom1998/document-graph-explorer/pull/245), [#246](https://github.com/chrisatom1998/document-graph-explorer/pull/246), [#248](https://github.com/chrisatom1998/document-graph-explorer/pull/248), [#258](https://github.com/chrisatom1998/document-graph-explorer/pull/258), [#262](https://github.com/chrisatom1998/document-graph-explorer/pull/262), [#267](https://github.com/chrisatom1998/document-graph-explorer/pull/267)).
- Clave, drum fill, spoken phrase, tom and vocal laugh are now tagged on short clips too ([#251](https://github.com/chrisatom1998/document-graph-explorer/pull/251)).
- Descriptive sound words such as warm, airy and metallic, from measured sound rules ([#189](https://github.com/chrisatom1998/document-graph-explorer/pull/189)).
- Sound-alike links are explained by shared tags and picked by fingerprint plus music style; generic tags no longer link tracks on their own ([#103](https://github.com/chrisatom1998/document-graph-explorer/pull/103), [#112](https://github.com/chrisatom1998/document-graph-explorer/pull/112), [#115](https://github.com/chrisatom1998/document-graph-explorer/pull/115), [#165](https://github.com/chrisatom1998/document-graph-explorer/pull/165)).
- New filters: detected sound ([#157](https://github.com/chrisatom1998/document-graph-explorer/pull/157)), Loop or one-shot ([#219](https://github.com/chrisatom1998/document-graph-explorer/pull/219)), Part (drums, bass, vocals or melody) ([#220](https://github.com/chrisatom1998/document-graph-explorer/pull/220)), and several file types at once ([#176](https://github.com/chrisatom1998/document-graph-explorer/pull/176)).
- Faster library work: unchanged files are skipped when a folder is re-read ([#144](https://github.com/chrisatom1998/document-graph-explorer/pull/144)), only newly added sounds are analyzed ([#192](https://github.com/chrisatom1998/document-graph-explorer/pull/192)), and audio processing is faster overall ([#164](https://github.com/chrisatom1998/document-graph-explorer/pull/164), [#168](https://github.com/chrisatom1998/document-graph-explorer/pull/168)).
- Smarter audio model downloads: models preload when the app opens ([#118](https://github.com/chrisatom1998/document-graph-explorer/pull/118)) but are skipped for people who don't use audio ([#131](https://github.com/chrisatom1998/document-graph-explorer/pull/131)), and phones and data saver keep the small instrument model ([#182](https://github.com/chrisatom1998/document-graph-explorer/pull/182)).
- Simpler clip panel and first-run screens, with the welcome screen leading with audio ([#170](https://github.com/chrisatom1998/document-graph-explorer/pull/170), [#173](https://github.com/chrisatom1998/document-graph-explorer/pull/173)).
- Ingest 100+ document and code formats ([#29](https://github.com/chrisatom1998/document-graph-explorer/pull/29)).
- Side-by-side document comparison ([#72](https://github.com/chrisatom1998/document-graph-explorer/pull/72)).
- Chat across all your documents, not just the top 8 passages ([#76](https://github.com/chrisatom1998/document-graph-explorer/pull/76)).
- Search, chat and similar documents are connected to the reader ([#38](https://github.com/chrisatom1998/document-graph-explorer/pull/38)), insights are connected to search and chat ([#39](https://github.com/chrisatom1998/document-graph-explorer/pull/39)), and insights rank hubs and show cluster stats ([#14](https://github.com/chrisatom1998/document-graph-explorer/pull/14)).
- More accurate links and search: path/symbol mentions, wikilinks and test↔source pairs ([#18](https://github.com/chrisatom1998/document-graph-explorer/pull/18)), better link and match accuracy ([#96](https://github.com/chrisatom1998/document-graph-explorer/pull/96)), and spelling variants like Postgres/PostgreSQL merged ([#122](https://github.com/chrisatom1998/document-graph-explorer/pull/122)). Search now says "no match" for off-topic queries ([#93](https://github.com/chrisatom1998/document-graph-explorer/pull/93)).
- Larger graphs: the 4,096-node cap is gone and PDF parsing moved off the main thread ([#78](https://github.com/chrisatom1998/document-graph-explorer/pull/78)).
- Live collaboration sessions with follow mode ([#26](https://github.com/chrisatom1998/document-graph-explorer/pull/26), [#28](https://github.com/chrisatom1998/document-graph-explorer/pull/28)).
- Better 2D map: drag to pan, a toolbar toggle and a remembered mode ([#57](https://github.com/chrisatom1998/document-graph-explorer/pull/57), [#67](https://github.com/chrisatom1998/document-graph-explorer/pull/67), [#68](https://github.com/chrisatom1998/document-graph-explorer/pull/68), [#69](https://github.com/chrisatom1998/document-graph-explorer/pull/69)).
- Reader-first side panel ([#70](https://github.com/chrisatom1998/document-graph-explorer/pull/70)), a wider reader with path glow ([#60](https://github.com/chrisatom1998/document-graph-explorer/pull/60)), a fly-in animation as documents load ([#59](https://github.com/chrisatom1998/document-graph-explorer/pull/59), [#71](https://github.com/chrisatom1998/document-graph-explorer/pull/71)), and the code language shown on selected documents ([#23](https://github.com/chrisatom1998/document-graph-explorer/pull/23)).
- A slimmer default layout focused on the core document-graph loop ([#19](https://github.com/chrisatom1998/document-graph-explorer/pull/19)), plus UI polish for search failures, demo-load feedback and accessibility labels ([#13](https://github.com/chrisatom1998/document-graph-explorer/pull/13), [#53](https://github.com/chrisatom1998/document-graph-explorer/pull/53), [#79](https://github.com/chrisatom1998/document-graph-explorer/pull/79)).
- Visual cleanup of the welcome screen, graph workspace, side panels and dialogs: consistent buttons, readable 13–14px labels and text that meets contrast requirements ([#263](https://github.com/chrisatom1998/document-graph-explorer/pull/263), [#265](https://github.com/chrisatom1998/document-graph-explorer/pull/265)).

### Changed
- **Astra sign-in is in Settings too** (under Music analysis), not only inside a sound's details panel.
- **Astra tags up to six files at once** instead of one at a time, so a library is tagged about six times faster at the same cost per file. If OpenAI says it is busy, the app sends smaller groups instead of stopping.
- **Vocal laugh is found more often.** The vocal laugh tag now comes from the trained tagger (round 32, trained with extra VocalSound laughs) at cutoff 0.9483 instead of the sound-model head. On BBC crowd recordings with laughter it finds 3 of 6 instead of 1; on FSD50K eval 87% of its calls are right and it finds 56% (was 90% and 55%). The model was picked on practice clips by a rule written before the test was graded ([#344](https://github.com/chrisatom1998/document-graph-explorer/pull/344)).
- **Thunder tags are more reliable and no longer shown faded.** Thunder now comes from the trained tagger (round 33, which added a thunder output taught by FSD50K's human-labelled thunder clips) at cutoff 0.0834 instead of the faded "maybe" sound-model head. On FSD50K eval 71% of its calls are right and it finds 80% (was 56% and 100%); on a fresh BBC + ESC-50 effects set 82% are right and it finds 50% (was 63% and 75%). Explosion got the same treatment but did not pass and still uses the old head.
- **Synth bass now shows on longer clips.** The synth bass tag comes from the trained tagger (round 31, trained with synth bass and bass-guitar examples) at cutoff 0.7261 instead of being held back on clips over 2.25 s. On NSynth test 82% of its calls are right and it finds 53%; on bass-guitar recordings it wrongly fires on 1.6%, inside the 2% false-alarm cap. These test figures were also used to pick this model, so expect a little less on new audio ([#340](https://github.com/chrisatom1998/document-graph-explorer/pull/340)).
- **Vocal shout is much more accurate.** The tagger's vocal shout output now comes from round 31, trained with screams and cheering as shouts, at cutoff 0.7752. On FSD50K eval (screams and cheers counted as shouts) it finds 61% of shouts with 74% of calls right, up from 32% found; on practice clips 67% found, 74% right ([#339](https://github.com/chrisatom1998/document-graph-explorer/pull/339)).
- **Vocal shout counts screams, cheers and crowd shouts, and fires on fewer plain voices.** Following the owner's rule (screams, cheers and crowd shouts are shouts), the vocal shout cutoff moves from 0.03 to 0.07. On FSD50K eval relabelled that way, precision rises from .577 to .659 and recall drops from .451 to .330, so loud talking is tagged as a shout less often ([#336](https://github.com/chrisatom1998/document-graph-explorer/pull/336)).
- **Drums tags are far more precise, and single drum hits no longer add "drums".** The drums tag now needs the trained tagger's drums detector (cutoff 0.80, chosen on practice clips only) at every clip length, and a kick, snare or clap tag no longer adds "drums" on its own. On FSD50K eval its precision rises from .07 to .78 and recall goes from .98 to .72; on bass-guitar notes it no longer fires (12.9% before). One-shot drum hits keep their own tag (kick, snare...) but mostly lose the extra "drums" tag, and on recordings of 20 s or more drums need at least two of the tagger's 10 s windows at 0.3 (picked on a full-song practice set; on held-out songs drums recall falls from .91 to .84 and precision moves from .42 to .43), so drums heard in only one part of a 25 s+ clip, or only at the very start or end of a long song, are no longer tagged. ([#348](https://github.com/chrisatom1998/document-graph-explorer/pull/348))
- **Cymbal tags are more precise but less frequent.** The cymbal tag now reads the FSD50K-trained cymbal detector at cutoff 0.09 (chosen on practice clips only). On FSD50K eval its precision rises from .549 to .721 and recall drops from .902 to .739, so you will see fewer cymbal tags and fewer wrong ones. On cymbal-free music clips it fires slightly less often than before ([#334](https://github.com/chrisatom1998/document-graph-explorer/pull/334)).
- Welcome start actions put **Add files**, **Load demo corpus** and **Load audio demo** first. **Add a folder** and **Import a graph** are quieter links, and the workspace tool list starts collapsed.
- Welcome screen matches the Resonance workspace. The headline covers sounds and documents, the demo is labeled as 100 sample documents, and the card lists the real workspace tools (graph, library, sample assistant, search, filters, insights, export) with working entry points for adding files, opening a folder, loading the demo, importing a graph, Settings and Help. The hero is the lime node-network render (`design/hero/`), with the headline on the open left field. ([#254](https://github.com/chrisatom1998/document-graph-explorer/pull/254))
- Roadmaps and SECURITY.md now match the shipped BGE-small embedding model (leftover unused `all-MiniLM-L6-v2` tokenizer files removed).
- OpenRouter chat and enrichment LLM clients honour the `Retry-After` response header on 429/502/503 (shared `parseRetryAfter` helper, capped at 60s) before falling back to exponential backoff. ([#12](https://github.com/chrisatom1998/document-graph-explorer/pull/12))
- Node 24 is the declared runtime: `.nvmrc`, `engines.node` (`>=22`), and the release workflow now agree with CI and the Docker image (the release workflow previously built on Node 22). The release workflow also checks that the tag matches `package.json` **before** spending minutes on builds instead of after. ([#87](https://github.com/chrisatom1998/document-graph-explorer/pull/87))
- Removed four orphaned modules that nothing imported: `WorkspaceChrome`, `ThemeToggle`, `ClusterAtmosphere`, and `NebulaClouds`. (`audio/evaluationSignals` stays: it is a documented helper library for the evaluation workflow in `docs/audio-evaluation-infrastructure.md`, not dead code.) ([#87](https://github.com/chrisatom1998/document-graph-explorer/pull/87))
- `scripts/sanitize-airgap.mjs` now also neutralizes `signaling.yjs.dev` in the air-gapped bundle and documents which attribution-link hostnames it deliberately leaves alone. ([#87](https://github.com/chrisatom1998/document-graph-explorer/pull/87))
- README and AGENTS.md state that the first `npm run dev` / `npm run build` needs network access for the ~190 MB audio-model download, and that `npm run setup:music` pre-fetches it for offline work. ([#87](https://github.com/chrisatom1998/document-graph-explorer/pull/87))
- The portable Windows runtime (`npm run build:exe`) is now a Node **Single Executable Application** built by `scripts/build-win-exe.mjs`: esbuild bundles the launcher, `node --experimental-sea-config` writes the blob, the official Windows `node.exe` of the same Node version is downloaded and SHA-256-verified against `SHASUMS256.txt`, and `postject` injects the blob. A `--self-test` boots a host-platform SEA against `dist/` and checks it serves the app and refuses path traversal; `scripts/verify-win-exe.mjs` gates the final exe (x64 PE, SEA fuse on, `NODE_SEA_BLOB` resource, icon). This drops `pkg` (archived upstream, unfixable GHSA-22r3-9w55-cj54, Node 18-only) and ships a current Node runtime instead of end-of-life Node 18. The exe is larger (~80 MB vs ~40 MB) because it is an unstripped official build. ([#87](https://github.com/chrisatom1998/document-graph-explorer/pull/87))

### Fixed
- Shared and imported graphs show a document's summary in the reader and the pop-out viewer instead of "text unavailable", since share links carry summaries but never full text.
- The web-app manifest declares `launch_handler` (`navigate-existing`), so opening a share link from the home screen reuses the installed app window instead of opening a second one.
- The version-links unit test no longer depends on a 10-second wall-clock budget, which a loaded CI runner could exceed and fail the suite with no code change.
- Follow mode now maps presenter selection and camera onto the follower's local documents by title/hash (not disk path), delivers a hung layout-settle camera after 8s, and labels collaboration as "You + N others" instead of counting the local client as a peer. ([#33](https://github.com/chrisatom1998/document-graph-explorer/pull/33))
- Collaboration invite hashes ask before joining; notes/tags stay local unless opted in; public STUN is disabled (host ICE only); share-link summaries can be up to 2000 characters (connection evidence is capped at 200). ([#37](https://github.com/chrisatom1998/document-graph-explorer/pull/37))
- Batch enrichment now sends each document's **full stored text** to the provider. Previously only the first 1,200 characters were included, so summaries and topics were written from a stub. Enormous files are truncated only as a last resort at `DOCUMENT_AI_MAX_CONTEXT_CHARS` (240,000 characters); batches split when that would overflow a typical model context window. Settings, SECURITY.md, and the user guide disclose the full-text send. ([#17](https://github.com/chrisatom1998/document-graph-explorer/pull/17))
- Fixed flicker in the UI, the graph and the home screen ([#58](https://github.com/chrisatom1998/document-graph-explorer/pull/58), [#62](https://github.com/chrisatom1998/document-graph-explorer/pull/62), [#65](https://github.com/chrisatom1998/document-graph-explorer/pull/65)).
- Fixed camera freezes and an unresponsive graph after closing a node panel ([#41](https://github.com/chrisatom1998/document-graph-explorer/pull/41), [#49](https://github.com/chrisatom1998/document-graph-explorer/pull/49), [#50](https://github.com/chrisatom1998/document-graph-explorer/pull/50)), and follow-mode camera sync ([#30](https://github.com/chrisatom1998/document-graph-explorer/pull/30), [#31](https://github.com/chrisatom1998/document-graph-explorer/pull/31), [#35](https://github.com/chrisatom1998/document-graph-explorer/pull/35)).
- Ingestion recovers after failures, and stale note recovery no longer overwrites newer edits or deleted shared notes ([#80](https://github.com/chrisatom1998/document-graph-explorer/pull/80), [#83](https://github.com/chrisatom1998/document-graph-explorer/pull/83), [#84](https://github.com/chrisatom1998/document-graph-explorer/pull/84)).
- Fixed folder-ingest wikilinks, same-name link jumps, the enrichment queue, ingest cancel and search invalidation ([#20](https://github.com/chrisatom1998/document-graph-explorer/pull/20), [#22](https://github.com/chrisatom1998/document-graph-explorer/pull/22)).
- The first-run guide now shows after loading the demo corpus ([#54](https://github.com/chrisatom1998/document-graph-explorer/pull/54)).
- Audio analysis is no longer blocked by the production security policy ([#82](https://github.com/chrisatom1998/document-graph-explorer/pull/82)).
- Fixed audio playback and waveform failures ([#160](https://github.com/chrisatom1998/document-graph-explorer/pull/160)), audio model recovery ([#161](https://github.com/chrisatom1998/document-graph-explorer/pull/161), [#174](https://github.com/chrisatom1998/document-graph-explorer/pull/174)), and the FFmpeg decoder running out of memory or starting after close ([#102](https://github.com/chrisatom1998/document-graph-explorer/pull/102), [#107](https://github.com/chrisatom1998/document-graph-explorer/pull/107)).
- Key detection no longer calls minor tracks major, and the trained key model is used for song keys ([#123](https://github.com/chrisatom1998/document-graph-explorer/pull/123), [#140](https://github.com/chrisatom1998/document-graph-explorer/pull/140)).
- Fixed half-time and triplet tempo errors and timed short and seamless loops with the learned tempo model ([#116](https://github.com/chrisatom1998/document-graph-explorer/pull/116), [#139](https://github.com/chrisatom1998/document-graph-explorer/pull/139), [#147](https://github.com/chrisatom1998/document-graph-explorer/pull/147), [#169](https://github.com/chrisatom1998/document-graph-explorer/pull/169)).
- Clip lengths under one second show in tenths ([#109](https://github.com/chrisatom1998/document-graph-explorer/pull/109)), and short-clip timbre measurements and saved character corrections are fixed ([#190](https://github.com/chrisatom1998/document-graph-explorer/pull/190)).
- Fixed audio evidence, graph filters and shared workspace navigation ([#158](https://github.com/chrisatom1998/document-graph-explorer/pull/158)), and saved audio filters, warnings and analysis notes survive the clip-panel redesign ([#179](https://github.com/chrisatom1998/document-graph-explorer/pull/179)).
- Production fixes: real 404 pages, asset caching, reload after deploys and the phone welcome card ([#181](https://github.com/chrisatom1998/document-graph-explorer/pull/181)). The 2D/3D toggle no longer reads as one merged button ([#159](https://github.com/chrisatom1998/document-graph-explorer/pull/159)).
- A new run's preview can replace a cancelled analysis, so the panel no longer sticks on "Analysis: cancelled" ([#257](https://github.com/chrisatom1998/document-graph-explorer/pull/257)).
- Fixed a synthesizer event tag and stale single-thread fallback found in review ([#100](https://github.com/chrisatom1998/document-graph-explorer/pull/100)).
- Fewer wrong sound tags: instruments that play in only part of a song are kept ([#97](https://github.com/chrisatom1998/document-graph-explorer/pull/97)), tested tags stay visible over untested ones ([#106](https://github.com/chrisatom1998/document-graph-explorer/pull/106)), synth and drum tags show on dubstep and electro house ([#113](https://github.com/chrisatom1998/document-graph-explorer/pull/113)), pads are no longer tagged as voice ([#136](https://github.com/chrisatom1998/document-graph-explorer/pull/136)), false cello and trumpet tags are cut ([#132](https://github.com/chrisatom1998/document-graph-explorer/pull/132)), and threshold handling is fixed ([#163](https://github.com/chrisatom1998/document-graph-explorer/pull/163)).
- Sound tags are more accurate after retrains and blends: full-mix OpenMIC instrument heads ([#134](https://github.com/chrisatom1998/document-graph-explorer/pull/134)), retrained DJ effect heads ([#167](https://github.com/chrisatom1998/document-graph-explorer/pull/167)), best-run blends and newer tagger rounds ([#175](https://github.com/chrisatom1998/document-graph-explorer/pull/175), [#216](https://github.com/chrisatom1998/document-graph-explorer/pull/216), [#228](https://github.com/chrisatom1998/document-graph-explorer/pull/228)), calibrated heads ([#191](https://github.com/chrisatom1998/document-graph-explorer/pull/191)), 12 clean-retrained detectors ([#232](https://github.com/chrisatom1998/document-graph-explorer/pull/232)), a refit trumpet head ([#250](https://github.com/chrisatom1998/document-graph-explorer/pull/250)), and electric guitar and piano checked by the tagger on short notes ([#259](https://github.com/chrisatom1998/document-graph-explorer/pull/259)).
- Tag cutoffs tuned so tags show when they should: every tag clearing 50% precision and recall shows normally ([#193](https://github.com/chrisatom1998/document-graph-explorer/pull/193)), percussion shows more often ([#227](https://github.com/chrisatom1998/document-graph-explorer/pull/227)), and trumpet, downlifter and voice show only when the tagger is sure ([#231](https://github.com/chrisatom1998/document-graph-explorer/pull/231), [#233](https://github.com/chrisatom1998/document-graph-explorer/pull/233), [#243](https://github.com/chrisatom1998/document-graph-explorer/pull/243)).
- The trained instrument detector runs on songs again, and AST runs on the graphics card where no validated scorer reads its scores ([#104](https://github.com/chrisatom1998/document-graph-explorer/pull/104), [#105](https://github.com/chrisatom1998/document-graph-explorer/pull/105)).

### Security
- **Astra sound tagging no longer keeps an API key where page scripts can read it.** Astra (OpenAI `gpt-6.3-astra`) runs only through a server route (`/api/astra`, a Vercel Function). You sign in with your own OpenAI API key: the route checks it with OpenAI and returns it sealed (AES-256-GCM) in an HttpOnly, SameSite=Strict cookie, so it is never in localStorage and the server stores nothing. Each browser has a daily file limit, and usage is billed to your own OpenAI account. Sound tags come from the on-device models by default, and the earlier path that sent audio straight from the browser with a saved OpenRouter key is removed. See `DEPLOYMENT.md` for the one Vercel setting that switches it on.
- Updated `electron` to 43.8.4 (exact pin). Includes the GHSA-jr5w-w6x2-84p9 mitigation for compromised eMudhra intermediate certificates, plus the 43.8.4 File System Access blocklist fixes and the ICU tzdata 2026e update. ([#253](https://github.com/chrisatom1998/document-graph-explorer/pull/253))
- Dev-only lockfile patches, staying on the same major the parents already allow: `undici` 7.30.0 → 7.30.1 and the nested `node-gyp` copy 6.29.0 → 6.29.1, `brace-expansion` 1.1.15 → 1.1.21, `fast-uri` 3.1.8 → 3.1.9, and `vitest` / `@vitest/mocker` 4.1.11 → 4.1.12. ([#253](https://github.com/chrisatom1998/document-graph-explorer/pull/253))
- Updated `pdfjs-dist` to 6.4.299 (fixes GHSA-hq66-cqwq-w95j, arbitrary JavaScript execution when opening a malicious PDF), `electron` to 43.7.7 (sandbox-inheritance and protocol-handler advisories), and `vitest` to 4.1.11 (`@vitest/mocker` path traversal). ([#87](https://github.com/chrisatom1998/document-graph-explorer/pull/87))
- `@huggingface/transformers` 4.2.0 → 4.3.0 together with its coupled `onnxruntime-web` pin (1.26.0-dev → 1.31.0-dev.20260914); the two must move as a pair or the bundle ends up with two ONNX runtimes. Pulls in patched `sharp` 0.35 and `onnxruntime-node` 1.30 (clears the libvips/libheif and adm-zip advisories). Verified end to end in the browser: demo-corpus embeddings and local audio inference both run on the new runtime, and the air-gap sanitizer still finds zero external hosts. ([#87](https://github.com/chrisatom1998/document-graph-explorer/pull/87))
- `openai` is now a devDependency: it is used only by the dev-server-only DJ assistant plugins and no longer sits in the production dependency tree. ([#87](https://github.com/chrisatom1998/document-graph-explorer/pull/87))
- `.dockerignore` excludes `.env*` so a local `OPENAI_API_KEY` can never be copied into a Docker build layer. ([#87](https://github.com/chrisatom1998/document-graph-explorer/pull/87))
- SECURITY.md documents the `npm run dev`-only OpenAI side channel (sound search, voice transcription, sample review) and the local Python reviewer it spawns, and clarifies that no built artifact includes it. ([#87](https://github.com/chrisatom1998/document-graph-explorer/pull/87))
- Hardened enrichment and subagent guards ([#25](https://github.com/chrisatom1998/document-graph-explorer/pull/25)), and annotation records are size-limited where they cross trust boundaries ([#40](https://github.com/chrisatom1998/document-graph-explorer/pull/40)).

### Internal
- Dependabot: GitHub Actions `actions/checkout` and `actions/setup-node` 4 → 7 ([#42](https://github.com/chrisatom1998/document-graph-explorer/pull/42), [#43](https://github.com/chrisatom1998/document-graph-explorer/pull/43)).
- Dependabot: dev tooling, including the dev-dependencies group, `jsdom` 29 → 30, `vite-node` 3 → 6 and `@eslint/js` 9 → 10 ([#44](https://github.com/chrisatom1998/document-graph-explorer/pull/44), [#46](https://github.com/chrisatom1998/document-graph-explorer/pull/46), [#47](https://github.com/chrisatom1998/document-graph-explorer/pull/47), [#48](https://github.com/chrisatom1998/document-graph-explorer/pull/48)).
- Dependabot: production minor and patch group, 7 updates ([#45](https://github.com/chrisatom1998/document-graph-explorer/pull/45)).
- Took the remaining three Dependabot updates with the fixes they needed ([#212](https://github.com/chrisatom1998/document-graph-explorer/pull/212)).
- CI: e2e tests get a 60s action budget and run as four parallel jobs ([#98](https://github.com/chrisatom1998/document-graph-explorer/pull/98), [#133](https://github.com/chrisatom1998/document-graph-explorer/pull/133)), every push to main is tested and the Docker image builds from cached weights ([#166](https://github.com/chrisatom1998/document-graph-explorer/pull/166)), the slow graph-accuracy test runs on its own machine ([#203](https://github.com/chrisatom1998/document-graph-explorer/pull/203)), docs- or Python-only PRs skip browser tests and Docker ([#204](https://github.com/chrisatom1998/document-graph-explorer/pull/204)), and CodeRabbit reviews every target branch ([#177](https://github.com/chrisatom1998/document-graph-explorer/pull/177)).
- Accuracy gate so held-out tag, tempo and key numbers can't drop ([#124](https://github.com/chrisatom1998/document-graph-explorer/pull/124)), checked one merge at a time on main with one 18-job round per PR ([#202](https://github.com/chrisatom1998/document-graph-explorer/pull/202)), kept up through Jamendo CDN 503s ([#256](https://github.com/chrisatom1998/document-graph-explorer/pull/256)), and with held-out audio kept out of public run artifacts ([#261](https://github.com/chrisatom1998/document-graph-explorer/pull/261)).
- Tests: UI coverage and code-quality pass ([#27](https://github.com/chrisatom1998/document-graph-explorer/pull/27)), lint fixes after the rollback ([#51](https://github.com/chrisatom1998/document-graph-explorer/pull/51)), focus-race, ingest, viewport-camera and persistence regression tests ([#52](https://github.com/chrisatom1998/document-graph-explorer/pull/52), [#55](https://github.com/chrisatom1998/document-graph-explorer/pull/55), [#56](https://github.com/chrisatom1998/document-graph-explorer/pull/56)), and e2e suites updated for the redesigned sound panel and the Resonance workspace ([#95](https://github.com/chrisatom1998/document-graph-explorer/pull/95), [#143](https://github.com/chrisatom1998/document-graph-explorer/pull/143), [#145](https://github.com/chrisatom1998/document-graph-explorer/pull/145)).
- Evaluation infrastructure: auditable audio recognition ([#85](https://github.com/chrisatom1998/document-graph-explorer/pull/85)), a graph accuracy eval ([#92](https://github.com/chrisatom1998/document-graph-explorer/pull/92)), per-label tag comparison across runs ([#89](https://github.com/chrisatom1998/document-graph-explorer/pull/89)), a held-out audio test set ([#121](https://github.com/chrisatom1998/document-graph-explorer/pull/121)), a 61-PEP graph test ([#122](https://github.com/chrisatom1998/document-graph-explorer/pull/122)), and a retrieval MRR@10 tie-break fix ([#99](https://github.com/chrisatom1998/document-graph-explorer/pull/99)).
- DJ accuracy and benchmark tooling: clip rounds, key accuracy, sample packs, older-app reruns, every-tag Jamendo results, folder-import benchmarks and short-clip pilots ([#114](https://github.com/chrisatom1998/document-graph-explorer/pull/114), [#116](https://github.com/chrisatom1998/document-graph-explorer/pull/116), [#119](https://github.com/chrisatom1998/document-graph-explorer/pull/119), [#125](https://github.com/chrisatom1998/document-graph-explorer/pull/125), [#149](https://github.com/chrisatom1998/document-graph-explorer/pull/149), [#155](https://github.com/chrisatom1998/document-graph-explorer/pull/155), [#162](https://github.com/chrisatom1998/document-graph-explorer/pull/162), [#178](https://github.com/chrisatom1998/document-graph-explorer/pull/178)).
- Hugging Face Jobs for long accuracy runs and training: Jamendo byte-range fetch, gate tasks, DJ clip and loop runs, rescoring, export retention, download retries and training-script fixes ([#142](https://github.com/chrisatom1998/document-graph-explorer/pull/142), [#146](https://github.com/chrisatom1998/document-graph-explorer/pull/146), [#148](https://github.com/chrisatom1998/document-graph-explorer/pull/148), [#150](https://github.com/chrisatom1998/document-graph-explorer/pull/150), [#152](https://github.com/chrisatom1998/document-graph-explorer/pull/152), [#153](https://github.com/chrisatom1998/document-graph-explorer/pull/153), [#154](https://github.com/chrisatom1998/document-graph-explorer/pull/154), [#156](https://github.com/chrisatom1998/document-graph-explorer/pull/156)).
- Tagger research and training tooling: a licensed-audio pilot ([#196](https://github.com/chrisatom1998/document-graph-explorer/pull/196)), live training charts ([#198](https://github.com/chrisatom1998/document-graph-explorer/pull/198), [#201](https://github.com/chrisatom1998/document-graph-explorer/pull/201)), a per-source prep cache and round 9–13 training code ([#211](https://github.com/chrisatom1998/document-graph-explorer/pull/211), [#222](https://github.com/chrisatom1998/document-graph-explorer/pull/222)), coverage mining and effect-pair practice audio ([#217](https://github.com/chrisatom1998/document-graph-explorer/pull/217), [#221](https://github.com/chrisatom1998/document-graph-explorer/pull/221), [#226](https://github.com/chrisatom1998/document-graph-explorer/pull/226)), a tag-to-model map with a local evaluator ([#235](https://github.com/chrisatom1998/document-graph-explorer/pull/235)), the recall-push run record ([#249](https://github.com/chrisatom1998/document-graph-explorer/pull/249)), and synth arpeggio training clips ([#268](https://github.com/chrisatom1998/document-graph-explorer/pull/268)).
- Experimental vinyl crackle and vocal shout example-matching heads were added and then undone ([#237](https://github.com/chrisatom1998/document-graph-explorer/pull/237), [#238](https://github.com/chrisatom1998/document-graph-explorer/pull/238)), crash cymbal, vocal laugh, whisper and whoosh went back to their pre-[#232](https://github.com/chrisatom1998/document-graph-explorer/pull/232) detectors ([#240](https://github.com/chrisatom1998/document-graph-explorer/pull/240)), and main was rolled back to the [#30](https://github.com/chrisatom1998/document-graph-explorer/pull/30) state once ([#34](https://github.com/chrisatom1998/document-graph-explorer/pull/34)).
- Docs: local-first architecture on Vercel ([#36](https://github.com/chrisatom1998/document-graph-explorer/pull/36)), a product-first landing page ([#73](https://github.com/chrisatom1998/document-graph-explorer/pull/73)), the README rewritten around Resonance ([#247](https://github.com/chrisatom1998/document-graph-explorer/pull/247)), and the Resonance README hero image ([#255](https://github.com/chrisatom1998/document-graph-explorer/pull/255)).
- Removed committed local tooling artifacts ([#74](https://github.com/chrisatom1998/document-graph-explorer/pull/74)).

## [1.1.14] - 2026-07-29

### Added
- Chat now picks its own model, independent of enrichment. The two workloads pull in opposite directions — chat is one request per question, so quality is affordable; enrichment is one request per 15 documents corpus-wide, where a large reasoning model turns minutes into hours — so each gets its own curated shortlist. Chat leads with flagship models (Claude Sonnet 5, GPT-5.4, Gemini 3.1 Pro) and defaults to Claude Sonnet 5; enrichment keeps the fast tier and defaults to Gemini 3.1 Flash Lite. Models are stored per provider, so switching providers back and forth keeps each choice, and a pre-split saved model carries into both.
- Inter-cluster bridge filaments in the 3D scene: sparse luminous ribbons spanning cluster centroids so topic neighborhoods stay visually connected without drawing every cross-cluster document edge.

### Changed
- AI enrichment, per-document AI, and chat no longer use Google Gemini. They now run through a user-selected provider — OpenRouter (cloud, user's API key) or a local Ollama server.
- Model selection is a curated dropdown rather than a free-text model ID. Enrichment's list is fast-tier only (Gemini 3.1/3.5 Flash Lite, Claude Haiku 4.5, GPT-5 mini, Mistral Small 3.2, Qwen3.7 Flash, GLM 4.7 Flash), each with at least a 200k context window for per-document AI. Lists are validated against OpenRouter's live catalog, and a previously-saved model stays selectable. Ollama's picker lists the models installed on your server, with a **Recheck installed models** button.
- Settings: replaced the Gemini API key fields with separate chat and enrichment provider selectors; the OpenRouter key (session-only by default) is shared, the model choices are not.
- Demo corpus is now 100 documents (36 committed sample PDFs + 64 generated records), down from 500. Every record is written as a real PDF and parsed back through pdf.js on load, which costs far more per document than the plain-text corpus it replaced; a cold load drops from ~52s to ~11s. Generated cross-references are unchanged in kind — a new test pins every cited filename to a document that actually exists, guarding the `count >= themes * 3` floor the reference math depends on.
- Side panel connections list collapses to the 8 strongest with a "Show all" toggle, and evidence collapses to one line per row. Previously every edge rendered every evidence line, pushing the Ask AI section off screen on well-connected documents.

### Fixed
- Enrichment was far slower than it needed to be on large corpora, from three compounding causes: batches ran strictly one at a time (34 sequential requests for a 500-document corpus), the 30-second request timeout was a wall clock rather than an inactivity deadline (so a merely-slow batch aborted and burned three retries before being skipped), and the default model was a large reasoning model. Batches now run 4-at-a-time against cloud providers, every request streams so the timeout resets on each received chunk, and the default is a fast-tier model.

### Removed
- Google Gemini as a provider: its API key storage, model policy, chat path, and its host (`generativelanguage.googleapis.com`) from the Content-Security-Policy and deployment header examples. A leftover Gemini key in localStorage from an earlier build is scrubbed on boot; a persisted `chatProvider` of `gemini` falls back to local passages.

## [1.1.13] - 2026-07-27

### Changed
- Welcome screen constellation replaced with a 3D hero miniature of the real graph scene (instanced cores/halos, fat-line filaments, edge-pulse packets; cool-band cluster hues; reduced-motion and WebGL fallbacks to the flat SVG mark).

## [1.1.12] - 2026-07-26

### Fixed
- Corpus switcher on the welcome screen: the empty-state dropdown now renders through a document-level portal sized against the trigger, so the welcome card's rounded clipping can no longer crop the menu (viewport-aware flip above/below; follows resize/scroll).
- Welcome constellation styles restored after an orphaned HeroOrbitalPreview scaffold renamed `.empty-state__constellation` away from the class EmptyState still uses — the SVG had lost its width cap and `overflow: visible` (needed for node drop-shadows), and the mobile 180px override no longer applied.

### Removed
- Unused `HeroOrbitalPreview` component and its visual-stage CSS (HeroUI Pro-dependent scaffold that EmptyState never adopted after the Pro dependency was dropped).

### Tests
- Added hostile-input coverage for HtmlPreview and the graph-import sanitizer (prompt-injection / DoS-bound payloads), aligned with `sanitizeGraphExport`'s real throw-on-unusable-file contract.

## [1.1.11] - 2026-07-26

### Changed
- Scene render pipeline: drop `preserveDrawingBuffer` (Export PNG now captures one on-demand frame via a `sceneCapture` bridge), turn off unused canvas MSAA in favor of explicit composer multisampling, and add render resolution (dpr) to the AutoQuality ladder so bloom-heavy scenes can shed fill-rate under load.
- Graph edges in 3D use fat-line ribbons (`LineSegments2`) at top quality tiers instead of 1-device-px `GL_LINES` hairlines; hairlines remain at degraded tiers and in the 2D star chart.

## [1.1.10] - 2026-07-26

### Added
- Document annotations: every document's side panel now has a **Notes & Tags** section — a free-text note, removable tag chips with corpus-wide one-click suggestions, and a pin. Annotations persist per corpus in IndexedDB, keyed by the document's stable path so an edited file keeps its notes, and survive document removal. Pinned documents surface as a jump list in Corpus insights. Saves are debounced, per-key (a second tab's annotations can't be clobbered), flushed on tab close/app hide, and retried with a warning toast on failure.
- The first-run tour now covers the full feature set in 7 steps: saved views, folder sync, snapshot compare, chat providers, and annotations. It reappears once for users who dismissed the older 4-step tour, can be dismissed with Escape, and drops cloud-provider mentions in airgap/offline mode.

### Changed
- Welcome/empty state, progress strip, and first-run chrome restyled with HeroUI (open-source components; no Pro license required for builds); nebula canvas and global styles refreshed to match.

### Security
- Upgraded Electron from 32.3.3 (EOL, Chromium 128, 17 known advisories) to 43.x, and hardened the packaged app's Electron fuses: `RunAsNode`, `--inspect` CLI arguments, and `NODE_OPTIONS` are disabled, while asar integrity validation, `OnlyLoadAppFromAsar`, and cookie encryption are enabled. At their defaults a signed Electron binary doubles as a general-purpose Node interpreter that inherits the app's signature and granted permissions.
- Updated `fast-xml-parser` (Office-document parsing) past an entity-expansion DoS, and cleared the critical `node-tar` chain in the build tooling. `npm audit`: 40 → 26 issues, 0 critical.
- Chat prompts now fence retrieved passages with a per-request random nonce, so a document containing the literal context delimiter can no longer close the context block and have the rest of its text read as instructions.
- Chat renders model-authored external links as inert text showing the full URL instead of one-click anchors, closing a prompt-injection exfiltration path that bypassed the CSP by leaving the app entirely.
- Bounded model-authored enrichment output (summary length, topic label length) so an injected instruction in one document cannot propagate oversized content into topic canonicalization, cluster names, and exports.
- Bounded the CSV preview by column count (a one-line all-commas file mounted one DOM cell per field and wedged the renderer), the document-viewer URL linkifier's regex quantifiers (quadratic backtracking hung the main thread on a long line), and the import validator's cluster-name/embedding scans (invalid entries advanced no counter, defeating the caps).

### Fixed
- Background per-corpus writes (annotations, and by the same path watched-folder and saved-view updates) can no longer re-derive the active workspace while an imported or shared graph is open. Previously the publish fallback re-activated the last local corpus underneath the ephemeral view — flipping the mode back to "local", misdirecting later edits into a real corpus, and re-arming active-corpus mutations (such as marking the corpus empty on last-document removal) that ephemeral mode deliberately disarms.

## [1.1.9] - 2026-07-25

### Added
- Snapshot comparison: each saved snapshot now has a **Compare** action that summarizes what changed between it and the current graph — documents added/removed/updated and connections gained/lost. An edited file (whose content-derived id changed) counts as one update, not a removal plus an addition, and edges are compared by endpoints so an updated document that kept its connections adds no churn.
- Saved views: bookmark the current camera position, 2D/3D mode, and filters from the View menu, then jump back with one click. Views are stored per corpus (up to 12) and survive restarts.
- Ollama chat provider: document chat can now run against a local Ollama server (127.0.0.1:11434) — no API key, nothing leaves the machine. Opt-in from Settings with a configurable model; unreachable-server and missing-model errors explain how to fix them. The production CSP admits only the two loopback spellings of the endpoint; airgap builds still admit no host at all.
- Native folder watching in the desktop app: the Electron shell watches a connected folder with fs.watch and triggers the normal sync within about a second of a change, instead of waiting for the next 8-second poll. The native watch is a trigger only — scanning, diffing, and ingestion are unchanged — and browsers keep the polling behavior.
- macOS app icon (generated nebula-constellation artwork; `scripts/make-mac-icon.mjs` regenerates it).

### Changed
- `run-app.sh` now rebuilds and redeploys automatically when the installed app is older than the source tree, instead of failing or launching a stale build.
- Moved stray debugging screenshots and the retrieval benchmark snapshot from the repository root into `docs/`.
- README: corrected desktop build output names ("Knowledge Nebula.app" → "Document Graph Explorer.app") and refreshed the privacy paragraph to cover all three chat providers.

## [1.1.8] - 2026-07-25

### Added
- Richer generated demo corpus content (theme systems, incidents, actions, risks, and artifacts) so Load demo corpus produces more distinctive, cross-linked documents.
- Batched embedding worker requests that pack many short documents into shared model inference calls instead of one round trip per document.

### Changed
- Commit parsed ingest results in fixed-size store/layout batches so large drops update the graph in groups rather than once per file.
- Scale the AI core with corpus size so the center orb stays readable against the expanded force-layout shell.
- Skip IndexedDB original retention for reconstructable generated demo documents, avoiding thousands of redundant writes on demo load.
- Serve and fetch the unversioned demo manifest with `no-cache` / `no-store` so desktop upgrades no longer keep a year-old cached corpus definition.

## [1.1.7] - 2026-07-20

### Fixed
- Rebase the chat message-id counter when a transcript is restored. The counter restarts at zero each page load, so the first new turn could reuse a restored message's id, producing duplicate React keys and causing a single update to patch two messages at once.
- Apply the same transcript flush and switch guard to snapshot restore that normal corpus switches use, so restoring a snapshot owned by another workspace can no longer persist an empty transcript over that workspace's saved history.
- Restore a saved transcript that arrived while an answer was still streaming, instead of discarding it permanently and letting the next save replace the stored history with only the new turn.
- Stop retrying a document-AI request that was cancelled during a rate-limit backoff, which continued issuing billable requests after the user had moved to another document.
- Mark an empty-bodied streaming failure as an error so it is excluded from the history sent to the model rather than replayed as a genuine prior answer.
- Stop re-reporting watched-folder files that were merely deferred by the batch size cap; they are retried on the next scan, so each poll was adding another ignored-file entry and warning toast until the backlog drained.

## [1.1.6] - 2026-07-20

### Fixed
- Resolve a permanent hang when switching to, deleting, or restoring a snapshot of a corpus with a watched folder: rebinding the watcher awaited a catch-up sync that was itself queued behind the operation awaiting it, leaving the corpus switcher disabled and every later drop or import stuck until reload.
- Stop a corpus switch from overwriting the outgoing workspace's saved chat transcript with an empty one, and stop a completed pipeline run from replacing a streaming answer with the last persisted snapshot. Loading and saving now derive the active workspace from store state at decision time rather than from a committed React effect scope.
- Require ~4px of pointer travel before a node drag pins a node, so an ordinary click no longer freezes it in the layout with no visual indication and only an undiscoverable double-click to release.
- Allow the OpenRouter chat provider in the production Content-Security-Policy. It was selectable in settings but blocked in every production build, so it only ever worked in dev.
- Retry watched-folder files that were deferred by the per-scan total size cap instead of recording their new timestamps and never indexing them again; files rejected on their own size are still skipped permanently.
- Drain an in-flight folder scan before storing a newly chosen watch folder, so the previous scan's manifest write can no longer clobber the new handle and silently resume watching the old folder.
- Serialize startup session restore through the ingest queue so files dropped during a slow restore no longer interleave with hydration.
- Invalidate the cached semantic index when embeddings are rebuilt, so similarity edges cannot be derived from the previous vector space.
- Accept documents whose ids collide with `Object.prototype` members (`constructor`, `__proto__`, `toString`) from imports and share links; they were silently dropped from the graph store while still being sent to the layout worker, and their degree counts were computed from inherited members.
- Scroll the active option into view in the graph navigator and search overlay, which move an `aria-activedescendant` highlight rather than DOM focus and so were not scrolled by the browser.
- Release GPU resources held by the starfield, nebula clouds, AI core, and edge geometry, which leaked shader programs and canvas textures on every 2D/3D toggle.
- Report chat failures with the existing `isError` flag rather than relying solely on an `"Error:"` text prefix, so rewording a message cannot silently readmit it to model history.
- Cancel an in-flight per-document AI stream when the selection changes or the panel unmounts, instead of running it to completion against the user's own API key.
- Keep the chat transcript from force-scrolling to the bottom on every streaming chunk, so an earlier answer can be re-read while a new one arrives.
- Only fail fast on an IndexedDB open that is actually blocked by another connection; a slow but healthy open (cold profile, large first upgrade) no longer degrades the whole visit to "persistence unavailable".
- Correct assistive-technology semantics and Escape handling in the corpus switcher, and remove a nested assertive live region in the toast host that could double-announce.

### Changed
- Scan document text once against an index of all titles and filenames instead of comparing every document against every other one. Measured on a synthetic corpus, reference-edge extraction drops from ~3.1s to ~0.19s at 500 documents and completes 2000 documents in ~1.2s, where the previous approach would have exceeded the aggregator timeout.
- Terminate and respawn the aggregator worker when a request times out, and scale that timeout with corpus size. A wedged pass previously starved every later lexical, semantic, and clustering request until reload.
- Dispatch queued worker jobs past ones whose resource is busy, so an embedding job waiting on model load no longer blocks parsing while general workers sit idle, and stop lending the pinned embedding worker to parse jobs except in a single-worker pool.
- Persist only documents whose text, chunks, or vectors actually changed rather than rewriting the whole corpus on every completed run and debounced auto-save.

### Documentation
- Correct the user guide's claim that chat history is ephemeral and memory-only; it is stored per workspace in browser-local IndexedDB, capped at the most recent 100 messages.
- Disclose the OpenRouter chat provider as a possible external destination in the security policy and deployment CSP examples.

## [1.1.5] - 2026-07-14

### Added
- Local English OCR fallback for scanned PDFs using bundled Tesseract.js assets, with progress reporting and a 20-page safety cap.
- Browser folder watching for supported File System Access environments, including automatic add/change/remove reconciliation, pause/reconnect controls, and focus-triggered rescans while the app is open.
- Backend-free shareable graph URLs with explicit metadata disclosure, bounded fragment decoding, sanitized identifiers, short source excerpts, and exclusion of original bytes, full document text, local paths, embeddings, and file handles.
- Named multi-corpus workspaces with independent persisted graphs, layouts, document references, and optional watched-folder state.

### Changed
- Kept corpus and folder-management code outside the eager app entry, bounded watched-folder metadata reads, and avoided repeatedly loading every saved graph just to refresh corpus summaries.

## [1.1.4] - 2026-07-12

### Fixed
- Block hardlink and symlink aliases to sensitive paths in the standalone subagent read/search tools.
- Cancel pending debounced chat-history saves when the corpus hash changes so Clear All cannot repopulate wiped chats.

## [1.1.3] - 2026-07-12

### Added
- Design report document under `docs/` for product and architecture reference.
- Coverage for Gemini enrichment consent-aligned excerpts and cache clear including chat history.

### Changed
- Reduce Gemini enrichment excerpt size to match the consent disclosure shown before enrichment is enabled.
- Clear persisted chat history when wiping local caches.
- Harden the standalone subagent runner and expand its tests.

## [1.1.2] - 2026-07-12

### Fixed
- Recover cleanly from PDF and embedding worker timeouts, validate persisted vectors, and rebuild missing indexes transactionally.
- Make search and imported-graph chat useful immediately through lexical metadata fallback and progressive semantic results.
- Fix mobile toolbar/modal/toast/counting issues and add keyboard/screen-reader document browsing plus progress semantics.

## [1.1.1] - 2026-07-12

### Added
- Provider-independent hybrid retrieval with reciprocal-rank fusion, passage diversification, and shared search/chat grounding.
- Durable chat history persistence across sessions.
- Optional retrieval benchmark panel (`?eval=retrieval`) and archived validation artifacts for regression checks.
- Runtime asset verification after standard and air-gapped builds.

### Changed
- Search and local RAG chat now share one retrieval path instead of separate semantic-only pipelines.

## [1.1.0] - 2026-07-11

### Added
- Batched procedural atmosphere volumes that follow live cluster centroids and make communities read as distinct spatial regions without obscuring graph links.
- Cluster-colored focus lighting around hovered and selected nodes.
- Tested cluster-field geometry with bounded radii and deterministic draw-budget prioritization.

### Changed
- Refined the 3D scene with explicit sRGB output, ACES filmic tone mapping, balanced hemisphere illumination, stronger key/rim lighting, and restrained exposure tuning.
- Integrated the new atmosphere with adaptive quality and reduced-motion behavior, including correct restoration after quality-tier changes.

### Fixed
- Replaced the self-referencing `--ease-out` CSS token so intended interface transitions render correctly.
- Regenerated cross-platform optional dependency metadata so clean Linux and Docker installs succeed under npm 11.

## [1.0.1] - 2026-07-10

### Changed
- Align package metadata with the `v1.0.1` patch release so the automated release workflow can publish standard and air-gapped web artifacts.

## [1.0.0] - 2026-07-10

### Added
- Local-first document graph ingestion for Markdown, text, HTML, PDF, DOCX, PPTX, XLSX, JSON, YAML, and CSV.
- Worker-backed parsing, embedding, semantic linking, Louvain clustering, and force-directed layout.
- IndexedDB session restore, named snapshots, document removal, and original-file retention.
- Semantic search, path mode, corpus insights, optional Gemini enrichment, local extractive chat, and air-gapped builds.
- Toolbar Data menu for JSON graph export/import, PNG scene export, and confirm-before-import safety.
- App error boundary, global error capture, worker crash warnings, and Settings About diagnostics.
- Release workflow, deployment guide, and GNU GPL v3 license.

### Changed
- Version bumped from `0.1.0` to `1.0.0` for the production cut.
- Electron app identifiers use Document Graph Explorer branding (`com.documentgraph.explorer`).
- Gemini calls now use task-specific stable models: 3.1 Flash-Lite for structured enrichment and 3.5 Flash for document Q&A and chat, with a single optional custom override.
- Local semantic search now uses self-hosted BGE small embeddings with retrieval-prefixed queries for better search, graph links, and local chat grounding.
- Gemini 3 requests use task-appropriate thinking levels and system instructions that treat document content as untrusted reference material.

### Security
- Graph import validation sanitizes untrusted JSON before resetting the current graph.
- Air-gapped builds keep the zero-external-host CSP verification gate.
