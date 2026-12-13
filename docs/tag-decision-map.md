# How uploaded sounds get their tags

Run `npx vite-node scripts/tag-decision-map.ts` after changing the model files or tag policy. Use `--check` to verify the generated table.

## Reading the table

- **Tagger** examines up to three whole 10-second windows at 32 kHz. The policy flags certain outputs with **tail** to include an overlapping window ending at the last sample of a 10–30 second clip. Most long recordings use the middle 30 seconds. A tagger cutoff maps to 0.5 for display.
- **CLAP** creates a fingerprint for each 10-second window. Full scans advance by five seconds and include the end. Quick scans use a representative section. A trained classifier (head) tests each fingerprint. A vote count requires repeated evidence when enough windows are available. The nearest-neighbor classifier stores 119 example vectors and 1000 background vectors. The older examples list has 0 entries.
- **One-shots** last up to 2.25 seconds. The 23 specialist heads and the regular heads marked “one-shot too” can contribute estimates. Tagger policy still applies.
- **Raw prompts** can add an unverified suggestion only for longer clips without a calibrated detector or block. Fixed signal-processing rules describe timbre separately.
- **Display** keeps listener confirmations and merges equivalent names. A tested estimate needs at least 0.5 on a one-shot and 0.4 on a longer clip. “Reliable sounds only” keeps confirmations and likely estimates backed by tested detectors with known coverage. It excludes filename and folder hints, maybe, possible and unverified estimates.

This table lists the catalog detectors and policy inputs. The display also uses full-mix evidence, including Jamendo and fusion, and separate event windows for vinyl scratch. The tagger has 124 additional catalog outputs outside its policy, including rimshot, ride cymbal. Those outputs do not add tags.

## Counts (172 pickable tags = 216 catalog labels minus 44 merged names, 34 of the 172 are picker-hidden)

| Detector combination | Tags |
|---|---|
| CLAP head | 43 |
| tagger + CLAP head | 22 |
| tagger + CLAP head (maybe) | 22 |
| raw CLAP prompt only | 20 |
| tagger | 14 |
| CLAP head (maybe) | 12 |
| tagger + CLAP head + one-shot head (clips ≤ 2.25 s) | 12 |
| DSP rule (timbreDescriptions), no model | 9 |
| CLAP head + one-shot head (clips ≤ 2.25 s) | 4 |
| tagger + one-shot head (clips ≤ 2.25 s) | 4 |
| nothing (blocked prompt) | 3 |
| hidden until tested (never shown) | 2 |
| tagger + CLAP head (maybe) + one-shot head (clips ≤ 2.25 s) | 2 |
| CLAP neighbours | 1 |
| derived from ambience tags | 1 |
| one-shot head (clips ≤ 2.25 s) | 1 |

## Which detector decides

By default a tagger decision replaces other evidence only within its windows. A positive in another part of the recording can still count. The **sole** policy covers the whole clip up to 30 seconds, **both** requires agreement, and **either** accepts positives from either detector. **Detectors** hands the decision back to the other models at the indicated duration. **Repeat** adds a positive only if two separate, complete windows pass the cutoff inside the listed duration range. A **new ending** can add a tag when the score in the final overlap clears its cutoff and reaches ten times the previous peak, with at least 0.6 seconds of new audio. A weak score with a corroboration rule needs a likely, tested estimate from a named detector. Listener confirmations and file names never vote for another sound. “Maybe” marks uncertain detectors.

For short clips, the CLAP head for electric guitar must outscore acoustic guitar. Piano and synthesizer estimates have additional agreement checks in `shortHeadVetoes`. See `src/audio/tagRouting.expected.json` for simulated start, end and duration cases. Those tests check whether a tag can appear. They do not measure accuracy.

## Catalog

The table shows detector eligibility and cutoffs before listener corrections. “Via merged” identifies an older label that displays under the current name.


### Source tags

| Tag | Detectors | Tagger | CLAP head | One-shot head | Raw prompt | Notes |
|---|---|---|---|---|---|---|
| **voice** | tagger + CLAP head (maybe) + one-shot head (clips ≤ 2.25 s) | `cat:voice` cutoff 0.6, one-shot 0.4, tail, new ending ≥ 0.35, or 0.22 with source:voice / effect:whisper / effect:spoken phrase / effect:vocal scream / effect:vocal shout, long rule repeat >30s through 60s @0.15 | 0.740 maybe (votes 2) one-shot too, above 60s 0.500 (votes 2) | 0.750 | 1 prompts, never shown (tested detector exists) |  |
| **breath** | tagger + CLAP head | `cat:vocal breath` cutoff 0.2375 (maybe), tail, require both through 30s (via merged vocal breath) | 0.983<br>0.880 maybe one-shot too, above 60s 0.992 maybe (via merged vocal breath)<br>0.979 (via merged vocal gasp) | — | 3 prompts, never shown (tested detector exists) | also shows vocal breath, vocal gasp |
| **synthesizer** | tagger + CLAP head | `synthesizer` cutoff 0.5495, min 10s, tail, require both through 30s, long rule agree >30s through 60s @0.75 | 0.640, one-shot 0.660, above 60s 0.660 | — | 1 prompts, never shown (tested detector exists) |  |
| **guitar** | tagger + CLAP head + one-shot head (clips ≤ 2.25 s) | `cat:guitar` cutoff 0.02, one-shot 0.1, tail, trust both, long rule detectors >30s | 0.740 one-shot too through 60s<br>0.931 (via merged acoustic guitar)<br>0.933 (via merged electric guitar) | 0.660 | 3 prompts, never shown (tested detector exists) | also shows acoustic guitar, electric guitar |
| **piano** | tagger + CLAP head + one-shot head (clips ≤ 2.25 s) | `piano` cutoff 0.5337, min 10s, tail, trust both, long rule detectors | 0.850 one-shot too | 0.635 | 1 prompts, never shown (tested detector exists) |  |
| **drums** | tagger + CLAP head + one-shot head (clips ≤ 2.25 s) | `cat:drums` cutoff 0.8, one-shot 0.9, tail, trust both, or 0.15 with effect:kick / effect:snare / effect:hi-hat / effect:crash cymbal / effect:cymbal, long rule windows @0.3 | 0.740 one-shot too, above 60s 0.506 | 0.723 | 1 prompts, never shown (tested detector exists) |  |
| **sound effect** | CLAP head (maybe) | — | 0.753 maybe | — | 1 prompts, never shown (tested detector exists) |  |
| **electric piano** | tagger + CLAP head (maybe) | `cat:electric piano` cutoff 0.3535 (maybe), long rule detectors | 0.952 maybe | — | 1 prompts, never shown (tested detector exists) |  |
| **bass guitar** | tagger + one-shot head (clips ≤ 2.25 s) | `cat:bass guitar` cutoff 0.5765, one-shot 0.25, tail, new ending ≥ 0.075, long rule repeat >30s through 60s @0.25 | — | 0.654 | 1 prompts, never shown (tested detector exists) |  |
| **strings** | tagger + CLAP head + one-shot head (clips ≤ 2.25 s) | `cat:strings` cutoff 0.6, one-shots only, new ending ≥ 0.25, or 0.02 with source:strings | 0.924 (votes 2) one-shot too<br>0.899 maybe (votes 2) one-shot too (via merged viola) | 0.890 | 2 prompts, never shown (tested detector exists) | also shows viola |
| **violin / fiddle** | tagger + CLAP head (maybe) | `cat:violin / fiddle` cutoff 0.579, one-shot 0.75, long rule detectors >30s | 0.500 maybe | — | 1 prompts, never shown (tested detector exists) |  |
| **cello** | CLAP head (maybe) | — | 0.976 maybe one-shot too | — | 1 prompts, never shown (tested detector exists) | hidden from picker list (searchable) |
| **trumpet** | tagger + CLAP head | `trumpet` cutoff 0.9486, min 10s, long rule max | 0.863 one-shot too | — | 1 prompts, never shown (tested detector exists) |  |
| **saxophone** | tagger + CLAP head | `saxophone` cutoff 0.5096, min 10s, long rule detectors | 0.963 one-shot too | — | 1 prompts, never shown (tested detector exists) |  |
| **flute** | tagger + CLAP head (maybe) + one-shot head (clips ≤ 2.25 s) | `cat:flute` cutoff 0.54, one-shot 0.4, new ending ≥ 0.15, or 0.3 with source:flute, long rule detectors >30s | 0.955 maybe | 0.840 | 1 prompts, never shown (tested detector exists) |  |
| **clarinet** | tagger + CLAP head (maybe) | `cat:clarinet` cutoff 0.05 (maybe), one-shots only, trust both | 0.990 maybe one-shot too | — | 1 prompts, never shown (tested detector exists) | hidden from picker list (searchable) |
| **organ** | tagger + CLAP head + one-shot head (clips ≤ 2.25 s) | `cat:organ` cutoff 0.3, one-shot 0.4, tail, require both through 2.25s, long rule repeat >30s through 60s @0.78 | 0.920 (votes 2) | 0.630 | 2 prompts, never shown (tested detector exists) | also shows organ synth |
| **bell** | tagger + CLAP head (maybe) | `cat:bell` cutoff 0.1, one-shot 0.2, trust both, long rule detectors | 0.830 maybe one-shot too, above 60s 0.962 | — | 2 prompts, never shown (tested detector exists) | also shows bell synth |
| **mallet instrument** | tagger + CLAP head | `cat:mallet instrument` cutoff 0.02, one-shot 0.15, tail, trust both, long rule detectors >30s | 0.936 one-shot too<br>0.500 maybe (via merged xylophone)<br>0.981 (via merged tuned percussion) | — | 3 prompts, never shown (tested detector exists) | also shows xylophone, tuned percussion |
| **percussion** | tagger + CLAP head + one-shot head (clips ≤ 2.25 s) | `cat:percussion` cutoff 0.4, one-shot 0.55, tail, or 0.12 with effect:snare / effect:kick / effect:hi-hat / effect:crash cymbal / effect:cymbal, long rule detectors >30s | 0.972 (via merged hand percussion)<br>0.910 (via merged djembe)<br>0.989 maybe (via merged triangle)<br>0.716 (via merged percussion hit) | 0.688 (via merged percussion hit) | 6 prompts, shown as faded "possible" at similarity ≥ 0.5 on clips > 2.25 s | also shows hand percussion, djembe, cajon, triangle, percussion hit |
| **foley** | tagger | `cat:foley` cutoff 0.6 (maybe), tail, or 0.15 with effect:door / effect:knock / effect:footsteps, long rule detectors >30s | — | — | 2 prompts, shown as faded "possible" at similarity ≥ 0.5 on clips > 2.25 s | also shows foley hit |
| **environmental sound** | tagger | `cat:environmental sound` cutoff 0.4, tail, long rule repeat >30s through 60s @0.25 | — | — | 1 prompts, shown as faded "possible" at similarity ≥ 0.5 on clips > 2.25 s | hidden from picker list (searchable) |
| **harp** | tagger + CLAP head | `cat:harp` cutoff 0.5, tail, trust either, long rule detectors >30s | 0.846 | — | 1 prompts, never shown (tested detector exists) |  |
| **brass** (stored as `horn`) | tagger + CLAP head (maybe) | `cat:horn` cutoff 0.08 (maybe), one-shots only, trust either | 0.953 maybe<br>0.500 maybe (via merged trombone) | — | 3 prompts, never shown (tested detector exists) | also shows trombone, tuba |
| **oboe** | CLAP head (maybe) | — | 0.500 maybe | — | 1 prompts, never shown (tested detector exists) | hidden from picker list (searchable) |
| **bassoon** | tagger + CLAP head | `cat:bassoon` cutoff 0.05, one-shots only, trust both | 0.935 one-shot too | — | 1 prompts, never shown (tested detector exists) |  |
| **harmonica** | CLAP head | — | 0.752 (votes 2) one-shot too | — | 1 prompts, never shown (tested detector exists) |  |
| **accordion** | CLAP head | — | 0.959 | — | 1 prompts, never shown (tested detector exists) |  |
| **banjo** | raw CLAP prompt only | — | — | — | 1 prompts, shown as faded "possible" at similarity ≥ 0.5 on clips > 2.25 s | hidden from picker list (searchable) |
| **ukulele** | CLAP head | — | 0.992 | — | 1 prompts, never shown (tested detector exists) | hidden from picker list (searchable) |
| **sitar** | raw CLAP prompt only | — | — | — | 1 prompts, shown as faded "possible" at similarity ≥ 0.5 on clips > 2.25 s | hidden from picker list (searchable) |
| **mandolin** | CLAP head (maybe) | — | 0.500 maybe | — | 1 prompts, never shown (tested detector exists) | hidden from picker list (searchable) |
| **steel guitar** | raw CLAP prompt only | — | — | — | 1 prompts, shown as faded "possible" at similarity ≥ 0.5 on clips > 2.25 s | hidden from picker list (searchable) |
| **double bass** | tagger | `bass` cutoff 0.6704 (maybe), min 10s, long rule detectors | — | — | 1 prompts, shown as faded "possible" at similarity ≥ 0.5 on clips > 2.25 s | hidden from picker list (searchable) |
| **marimba** | tagger + CLAP head (maybe) | `cat:marimba` cutoff 0.827, long rule detectors >30s | 0.834 maybe | — | 1 prompts, never shown (tested detector exists) |  |
| **vibraphone** | tagger + CLAP head (maybe) | `cat:vibraphone` cutoff 0.657, long rule detectors >30s | 0.500 maybe | — | 1 prompts, never shown (tested detector exists) |  |
| **steel drum** | raw CLAP prompt only | — | — | — | 1 prompts, shown as faded "possible" at similarity ≥ 0.5 on clips > 2.25 s | hidden from picker list (searchable) |
| **glockenspiel** | tagger | `cat:glockenspiel` cutoff 0.3828, long rule detectors | — | — | 1 prompts, shown as faded "possible" at similarity ≥ 0.5 on clips > 2.25 s |  |
| **kalimba** | CLAP head | — | 0.803 | — | 1 prompts, never shown (tested detector exists) | hidden from picker list (searchable) |
| **tabla** | CLAP head | — | 0.732 | — | 1 prompts, never shown (tested detector exists) | hidden from picker list (searchable) |
| **gong** | tagger + CLAP head | `cat:gong` cutoff 0.175, tail, trust sole, long rule detectors >30s | 0.923 (votes 2) | — | 1 prompts, never shown (tested detector exists) |  |
| **jaw harp** | CLAP head | — | 0.904 | — | 1 prompts, never shown (tested detector exists) | hidden from picker list (searchable) |
| **whistle** | tagger + CLAP head | `cat:whistle` cutoff 0.9, long rule detectors | 0.849 | — | 1 prompts, never shown (tested detector exists) |  |
| **animal sound** | tagger + CLAP head (maybe) | `cat:animal sound` cutoff 0.15, tail, trust both, long rule detectors >30s | 0.980 maybe one-shot too through 60s | — | 1 prompts, shown as faded "possible" at similarity ≥ 0.5 on clips > 60 s |  |
| **waterphone** | raw CLAP prompt only | — | — | — | 1 prompts, shown as faded "possible" at similarity ≥ 0.5 on clips > 2.25 s | hidden from picker list (searchable) |
| **singing bowl** | CLAP head | — | 0.988 | — | 1 prompts, never shown (tested detector exists) | hidden from picker list (searchable) |

### Production tags

| Tag | Detectors | Tagger | CLAP head | One-shot head | Raw prompt | Notes |
|---|---|---|---|---|---|---|
| **vocal chops** | CLAP head | — | 0.904 | — | 1 prompts, never shown (tested detector exists) |  |
| **chops** | CLAP head (maybe) | — | 0.919 maybe | — | 1 prompts, never shown (tested detector exists) |  |
| **vocal phrase** | tagger + CLAP head (maybe) | `cat:vocal phrase` cutoff 0.1, long rule detectors >30s | 0.979 maybe | — | 1 prompts, never shown (tested detector exists) |  |
| **spoken phrase** | CLAP head | — | 0.947 one-shot too | — | 1 prompts, never shown (tested detector exists) |  |
| **whisper** | tagger + CLAP head | `cat:whisper` cutoff 0.2, tail, trust either, long rule detectors >30s | 0.580 one-shot too, above 60s 0.824 | — | 1 prompts, never shown (tested detector exists) |  |
| **vocal shout** | tagger + CLAP head | `cat:vocal shout` cutoff 0.9, one-shot 0.85, tail, trust either, long rule repeat >30s through 60s @0.35 | 0.830 one-shot too, above 60s 0.986 | — | 1 prompts, never shown (tested detector exists) |  |
| **vocal chant** | tagger + CLAP head | `cat:vocal chant` cutoff 0.7705, long rule detectors >30s | 0.670 | — | 1 prompts, never shown (tested detector exists) |  |
| **vocal ad-lib** | CLAP head | — | 0.562 | — | 1 prompts, never shown (tested detector exists) |  |
| **vocal hum** | raw CLAP prompt only | — | — | — | 2 prompts, shown as faded "possible" at similarity ≥ 0.5 on clips > 2.25 s | also shows vocal vowel |
| **choir** | tagger + CLAP head | `cat:choir` cutoff 0.905, long rule detectors >30s | 0.967 | — | 3 prompts, never shown (tested detector exists) | also shows vocal harmony, vocal pad |
| **vocal scream** | tagger + CLAP head | `cat:vocal scream` cutoff 0.35, tail, trust either, long rule detectors >30s | 0.640 one-shot too through 60s | — | 1 prompts, shown as faded "possible" at similarity ≥ 0.5 on clips > 60 s |  |
| **vocal laugh** | tagger + CLAP head | `cat:vocal laugh` cutoff 0.95, tail, trust either, long rule detectors >30s | 0.900 one-shot too, above 60s 0.965 | — | 1 prompts, never shown (tested detector exists) |  |
| **beatbox** | CLAP head | — | 0.843 | — | 1 prompts, never shown (tested detector exists) |  |
| **vocoder vocal** | tagger | `cat:vocoder vocal` cutoff 0.3067, long rule detectors >30s | — | — | 1 prompts, shown as faded "possible" at similarity ≥ 0.5 on clips > 2.25 s |  |
| **pitched vocal** | tagger | `cat:pitched vocal` cutoff 0.4082, long rule detectors | — | — | 1 prompts, shown as faded "possible" at similarity ≥ 0.5 on clips > 2.25 s | hidden from picker list (searchable) |
| **female vocal** | CLAP head | — | 0.760 | — | 1 prompts, never shown (tested detector exists) |  |
| **male vocal** | CLAP head | — | 0.790 | — | 1 prompts, never shown (tested detector exists) |  |
| **acapella** | CLAP head | — | 0.920 | — | 1 prompts, never shown (tested detector exists) |  |
| **synth pluck** | raw CLAP prompt only | — | — | — | 1 prompts, shown as faded "possible" at similarity ≥ 0.5 on clips > 2.25 s |  |
| **atmospheric pad** | CLAP head | — | 0.906 maybe<br>0.957 (via merged ambient drone) | — | 4 prompts, never shown (tested detector exists) | also shows synth drone, texture, ambient drone |
| **synth lead** | tagger | `cat:synth lead` cutoff 0.6567, long rule detectors >30s | — | — | 1 prompts, shown as faded "possible" at similarity ≥ 0.5 on clips > 2.25 s |  |
| **synth bass** | tagger + one-shot head (clips ≤ 2.25 s) | `cat:synth bass` cutoff 0.7261, one-shot 0.92, tail, long rule repeat >30s through 60s @0.7 | — | 0.946 (via merged bass hit) | 4 prompts, shown as faded "possible" at similarity ≥ 0.5 on clips > 2.25 s | also shows bass pluck, rubbery bass, bass hit |
| **vocal-like synth** | raw CLAP prompt only | — | — | — | 1 prompts, shown as faded "possible" at similarity ≥ 0.5 on clips > 2.25 s | hidden from picker list (searchable) |
| **synth arpeggio** | CLAP head | — | 0.894<br>0.959 maybe (via merged synth sequence) | — | 2 prompts, never shown (tested detector exists) | also shows synth sequence |
| **synth chord** | raw CLAP prompt only | — | — | — | 1 prompts, shown as faded "possible" at similarity ≥ 0.5 on clips > 2.25 s |  |
| **supersaw** | CLAP head | — | 0.898 | — | 1 prompts, never shown (tested detector exists) |  |
| **acid synth** | tagger + CLAP head (maybe) | `cat:acid synth` cutoff 0.15, long rule detectors >30s | 0.990 maybe | — | 2 prompts, never shown (tested detector exists) | also shows acid bass |
| **brass synth** | raw CLAP prompt only | — | — | — | 1 prompts, shown as faded "possible" at similarity ≥ 0.5 on clips > 2.25 s | hidden from picker list (searchable) |
| **string synth** | raw CLAP prompt only | — | — | — | 1 prompts, shown as faded "possible" at similarity ≥ 0.5 on clips > 2.25 s | hidden from picker list (searchable) |
| **chiptune synth** | CLAP head | — | 0.959 | — | 1 prompts, never shown (tested detector exists) |  |
| **fm synth** | tagger | `cat:fm synth` cutoff 0.0104, long rule detectors | — | — | 1 prompts, shown as faded "possible" at similarity ≥ 0.5 on clips > 2.25 s | hidden from picker list (searchable) |
| **sub bass** | CLAP head | — | 0.955 | — | 1 prompts, never shown (tested detector exists) |  |
| **reese bass** | tagger | `cat:reese bass` cutoff 0.1219, long rule detectors >30s | — | — | 1 prompts, shown as faded "possible" at similarity ≥ 0.5 on clips > 2.25 s |  |
| **wobble bass** | raw CLAP prompt only | — | — | — | 1 prompts, shown as faded "possible" at similarity ≥ 0.5 on clips > 2.25 s |  |
| **bass growl** | CLAP head (maybe) | — | 0.939 maybe | — | 1 prompts, never shown (tested detector exists) |  |
| **808 bass** | CLAP head | — | 0.547 one-shot too | — | 1 prompts, never shown (tested detector exists) |  |
| **foghorn bass** | CLAP head (maybe) | — | 0.992 maybe | — | 1 prompts, never shown (tested detector exists) | hidden from picker list (searchable) |
| **kick** | tagger + CLAP head + one-shot head (clips ≤ 2.25 s) | `cat:kick` cutoff 0.53, one-shot 0.6, or 0.1 with effect:kick on one-shots only, long rule detectors >30s | 0.951 | 0.782 | 1 prompts, never shown (tested detector exists) |  |
| **snare** | tagger + CLAP head + one-shot head (clips ≤ 2.25 s) | `cat:snare` cutoff 0.05, one-shots only, or 0.03 with effect:snare | 0.856 | 0.579 | 1 prompts, never shown (tested detector exists) |  |
| **clap** | tagger + CLAP head + one-shot head (clips ≤ 2.25 s) | `cat:clap` cutoff 0.5, one-shot 0.25, tail, long rule detectors >30s | 0.943 | 0.871 | 1 prompts, never shown (tested detector exists) |  |
| **ride cymbal** | CLAP head | — | 0.894 | — | 1 prompts, never shown (tested detector exists) |  |
| **crash cymbal** | tagger + CLAP head | `cat:crash cymbal` cutoff 0.15, tail, long rule detectors >30s | 0.838 | — | 1 prompts, never shown (tested detector exists) |  |
| **rimshot** | CLAP head | — | 0.819 one-shot too | — | 1 prompts, never shown (tested detector exists) |  |
| **tom** | CLAP head | — | 0.811 one-shot too | — | 1 prompts, never shown (tested detector exists) |  |
| **shaker** | CLAP head + one-shot head (clips ≤ 2.25 s) | — | 0.909 | 0.887 | 1 prompts, never shown (tested detector exists) |  |
| **tambourine** | tagger + one-shot head (clips ≤ 2.25 s) | `cat:tambourine` cutoff 0.1181, tail, long rule repeat >30s through 60s @0.1 | — | 0.500 | 1 prompts, never shown (tested detector exists) |  |
| **conga** | tagger | `cat:conga` cutoff 0.3076, long rule detectors >30s | — | — | 1 prompts, shown as faded "possible" at similarity ≥ 0.5 on clips > 2.25 s |  |
| **bongo** | CLAP head | — | 0.923 | — | 1 prompts, never shown (tested detector exists) |  |
| **cowbell** | CLAP head + one-shot head (clips ≤ 2.25 s) | — | 0.964 | 0.500 | 1 prompts, never shown (tested detector exists) | hidden from picker list (searchable) |
| **clave** | CLAP head (maybe) | — | 0.500 maybe one-shot too | — | 2 prompts, never shown (tested detector exists) | also shows woodblock |
| **finger snap** | tagger + CLAP head + one-shot head (clips ≤ 2.25 s) | `cat:finger snap` cutoff 0.075, long rule detectors >30s | 0.958 | 0.960 | 1 prompts, never shown (tested detector exists) |  |
| **drum loop** | CLAP head | — | 0.755 | — | 1 prompts, never shown (tested detector exists) |  |
| **percussion loop** | CLAP head | — | 0.881 | — | 2 prompts, never shown (tested detector exists) | also shows shaker loop |
| **breakbeat** | CLAP head | — | 0.911 | — | 1 prompts, never shown (tested detector exists) |  |
| **drum fill** | CLAP head | — | 0.909 one-shot too | — | 1 prompts, never shown (tested detector exists) |  |
| **snare roll** | CLAP head | — | 0.965 | — | 1 prompts, never shown (tested detector exists) |  |
| **top loop** | CLAP head | — | 0.899<br>0.745 (via merged hi-hat loop) | — | 2 prompts, never shown (tested detector exists) | also shows hi-hat loop |
| **riser** | tagger + CLAP head | `cat:riser` cutoff 0.5525, long rule detectors >30s | 0.838 | — | 2 prompts, never shown (tested detector exists) | also shows rising |
| **impact** | CLAP head + one-shot head (clips ≤ 2.25 s) | — | 0.821 one-shot too | 0.870 | 1 prompts, never shown (tested detector exists) |  |
| **whoosh** | CLAP head + one-shot head (clips ≤ 2.25 s) | — | 0.941 | 0.822 | 1 prompts, never shown (tested detector exists) |  |
| **reverse cymbal** | CLAP head | — | 0.763 | — | 1 prompts, never shown (tested detector exists) |  |
| **sub drop** | raw CLAP prompt only | — | — | — | 1 prompts, shown as faded "possible" at similarity ≥ 0.5 on clips > 2.25 s |  |
| **laser** | tagger + CLAP head | `cat:laser` cutoff 0.6142, long rule detectors >30s | 0.787 one-shot too | — | 1 prompts, never shown (tested detector exists) |  |
| **siren** | tagger + CLAP head | `cat:siren` cutoff 0.277, tail, long rule detectors >30s | 0.754 | — | 1 prompts, never shown (tested detector exists) |  |
| **air horn** | CLAP head | — | 0.857 | — | 1 prompts, never shown (tested detector exists) |  |
| **vinyl scratch** | tagger + CLAP head + one-shot head (clips ≤ 2.25 s) | `cat:turntable` cutoff 0.0124, long rule detectors >30s (via merged turntable) | 0.595 one-shot too | 0.829 | 2 prompts, never shown (tested detector exists) | also shows turntable |
| **record stop** | tagger | `cat:record stop` cutoff 0.5435, long rule detectors >30s | — | — | 1 prompts, shown as faded "possible" at similarity ≥ 0.5 on clips > 2.25 s |  |
| **glitch effect** | tagger + CLAP head (maybe) | `cat:glitch effect` cutoff 0.401, long rule detectors >30s | 0.984 maybe (via merged stutter effect) | — | 2 prompts, shown as faded "possible" at similarity ≥ 0.5 on clips > 2.25 s | also shows stutter effect |
| **reverse effect** | hidden until tested (never shown) | `cat:reverse effect` cutoff 0.647 | 0.786 | — | 3 prompts, never shown (tested detector exists) | HIDDEN_UNTIL_TESTED, also shows reverse impact, reversed vocal |
| **vinyl crackle** | raw CLAP prompt only | — | — | — | 1 prompts, shown as faded "possible" at similarity ≥ 0.5 on clips > 2.25 s |  |
| **static noise** | tagger | `cat:static noise` cutoff 0.1409, long rule detectors >30s | — | — | 2 prompts, shown as faded "possible" at similarity ≥ 0.5 on clips > 2.25 s | also shows noise |
| **crowd ambience** | tagger + CLAP head | `cat:crowd ambience` cutoff 0.45, tail, trust either, long rule repeat >30s through 60s @0.1 | 0.780, one-shot 0.985, above 60s 0.985 | — | 1 prompts, never shown (tested detector exists) |  |
| **rain ambience** | tagger + CLAP head | `cat:rain ambience` cutoff 0.4504, tail, trust sole, require both through 30s, except on one-shots (tagger alone, maybe) | 0.950 (votes 2), above 60s 0.926 (votes 2) | — | 1 prompts, never shown (tested detector exists) |  |
| **wind ambience** | tagger + CLAP head (maybe) | `cat:wind ambience` cutoff 0.35 (maybe), tail, trust either, long rule repeat >30s through 60s @0.25 | 0.930 maybe through 60s | — | 1 prompts, shown as faded "possible" at similarity ≥ 0.5 on clips > 60 s | hidden from picker list (searchable) |
| **water ambience** | tagger + CLAP head (maybe) | `cat:water ambience` cutoff 0.1, tail, trust both, long rule detectors >30s | 0.800 maybe (votes 2), above 60s 0.935 maybe (votes 2) | — | 1 prompts, never shown (tested detector exists) |  |
| **bird ambience** | tagger + CLAP head (maybe) | `cat:bird ambience` cutoff 0.1277 (maybe) | 0.980 maybe | — | 1 prompts, never shown (tested detector exists) |  |
| **machine ambience** | tagger | `cat:machine ambience` cutoff 0.4, tail, long rule repeat >30s through 60s @0.35 | — | — | 1 prompts, shown as faded "possible" at similarity ≥ 0.5 on clips > 2.25 s |  |
| **ambience** | derived from ambience tags | — | — | — | 1 prompts, blocked (measured almost always wrong) | inherits estimates from rain ambience, water ambience, bird ambience, crowd ambience, machine ambience, wind ambience |
| **gunshot** | CLAP head | — | 0.780 one-shot too | — | 1 prompts, never shown (tested detector exists) |  |
| **footsteps** | CLAP head | — | 0.880 one-shot too | — | 1 prompts, never shown (tested detector exists) |  |
| **clock** | CLAP head | — | 0.710 one-shot too | — | 1 prompts, never shown (tested detector exists) |  |
| **chimes** | CLAP head | — | 0.980 one-shot too | — | 1 prompts, never shown (tested detector exists) |  |
| **cat meow** | CLAP head | — | 0.500 one-shot too | — | 1 prompts, never shown (tested detector exists) |  |
| **applause** | CLAP head | — | 0.500 one-shot too | — | 1 prompts, never shown (tested detector exists) |  |
| **knock** | CLAP head | — | 0.860 one-shot too | — | 1 prompts, never shown (tested detector exists) |  |
| **typing** | CLAP head | — | 0.730 one-shot too | — | 1 prompts, never shown (tested detector exists) |  |
| **train** | CLAP head | — | 0.930 one-shot too | — | 1 prompts, never shown (tested detector exists) |  |
| **thunder** | tagger + CLAP head (maybe) | `cat:thunder` cutoff 0.0834, long rule detectors >30s | 0.500 maybe one-shot too | — | 1 prompts, never shown (tested detector exists) |  |
| **phone ring** | CLAP head | — | 0.990 one-shot too | — | 1 prompts, never shown (tested detector exists) |  |
| **explosion** | CLAP head (maybe) | — | 0.720 maybe one-shot too | — | 1 prompts, never shown (tested detector exists) |  |
| **door** | CLAP head | — | 0.800 one-shot too | — | 1 prompts, never shown (tested detector exists) |  |
| **vocal shush** | raw CLAP prompt only | — | — | — | 1 prompts, shown as faded "possible" at similarity ≥ 0.5 on clips > 2.25 s |  |
| **hi-hat** | tagger + CLAP head + one-shot head (clips ≤ 2.25 s) | `cat:hi-hat` cutoff 0.15, one-shot 0.2, or 0.02 with effect:hi-hat on one-shots only, long rule detectors >30s | 0.978 maybe (via merged closed hi-hat)<br>0.896 (via merged open hi-hat) | 0.867 | 3 prompts, never shown (tested detector exists) | also shows closed hi-hat, open hi-hat |
| **cymbal** | tagger + one-shot head (clips ≤ 2.25 s) | `cat:cymbal` cutoff 0.3, one-shot 0.09, long rule detectors >30s | — | 0.980 | 1 prompts, never shown (tested detector exists) |  |
| **synth hit** | one-shot head (clips ≤ 2.25 s) | — | — | 0.722 | 2 prompts, never shown (tested detector exists) | also shows synth stab |
| **filter sweep** | CLAP head (maybe) | — | 0.875 maybe<br>0.762 maybe (via merged noise sweep) | — | 2 prompts, never shown (tested detector exists) | also shows noise sweep |

### Character tags

| Tag | Detectors | Tagger | CLAP head | One-shot head | Raw prompt | Notes |
|---|---|---|---|---|---|---|
| **airy** | DSP rule (timbreDescriptions), no model | — | 0.742 maybe | — | 1 prompts, never shown (DSP rule word) |  |
| **distorted** | hidden until tested (never shown) | `cat:distorted` cutoff 0.4491 (maybe) | 0.566 | — | 2 prompts, never shown (tested detector exists) | HIDDEN_UNTIL_TESTED, also shows saturated |
| **metallic** | DSP rule (timbreDescriptions), no model | — | — | — | 1 prompts, never shown (DSP rule word) |  |
| **warm** | DSP rule (timbreDescriptions), no model | — | 0.742 maybe | — | 1 prompts, never shown (DSP rule word) |  |
| **gritty** | DSP rule (timbreDescriptions), no model | — | — | — | 1 prompts, never shown (DSP rule word) |  |
| **smooth** | DSP rule (timbreDescriptions), no model | — | — | — | 1 prompts, never shown (DSP rule word) |  |
| **hollow** | DSP rule (timbreDescriptions), no model | — | — | — | 1 prompts, never shown (DSP rule word) |  |
| **nasal** | DSP rule (timbreDescriptions), no model | — | 0.716 maybe | — | 1 prompts, never shown (DSP rule word) |  |
| **woody** | DSP rule (timbreDescriptions), no model | — | — | — | 1 prompts, never shown (DSP rule word) |  |
| **glassy** | DSP rule (timbreDescriptions), no model | — | 0.949 maybe | — | 1 prompts, never shown (DSP rule word) |  |
| **dark** | tagger + CLAP head (maybe) | `cat:dark` cutoff 0.6312 (maybe) | 0.703 maybe | — | 1 prompts, never shown (tested detector exists) |  |
| **bright** | tagger + CLAP head (maybe) | `cat:bright` cutoff 0.7245 | 0.718 maybe | — | 1 prompts, never shown (tested detector exists) |  |
| **sustained** | CLAP head (maybe) | — | 0.670 maybe | — | 1 prompts, never shown (tested detector exists) | hidden from picker list (searchable) |
| **one shot** (stored as `plucked`) | raw CLAP prompt only | — | — | — | 1 prompts, shown as faded "possible" at similarity ≥ 0.5 on clips > 2.25 s |  |
| **percussive** | tagger + CLAP head (maybe) | `cat:percussive` cutoff 0.7246 | 0.657 maybe | — | 1 prompts, never shown (tested detector exists) | hidden from picker list (searchable) |
| **swelling** | tagger + CLAP head (maybe) | `cat:swelling` cutoff 0.4624 | 0.757 maybe | — | 1 prompts, never shown (tested detector exists) | hidden from picker list (searchable) |
| **staccato** | tagger + CLAP head (maybe) | `cat:staccato` cutoff 0.4305, long rule detectors >30s | 0.779 maybe | — | 1 prompts, never shown (tested detector exists) |  |
| **rhythmic** | CLAP head (maybe) | — | 0.744 maybe | — | 1 prompts, never shown (tested detector exists) | hidden from picker list (searchable) |
| **pulsing** | tagger + CLAP head (maybe) | `cat:pulsing` cutoff 0.6477 | 0.726 maybe | — | 1 prompts, never shown (tested detector exists) |  |
| **syncopated** | nothing (blocked prompt) | — | — | — | 1 prompts, blocked (measured almost always wrong) | hidden from picker list (searchable) |
| **rolling** | raw CLAP prompt only | — | — | — | 1 prompts, shown as faded "possible" at similarity ≥ 0.5 on clips > 2.25 s | hidden from picker list (searchable) |
| **wet** (stored as `reverberant`) | tagger | `cat:reverberant` cutoff 0.4625, long rule detectors >30s | — | — | 2 prompts, blocked (measured almost always wrong) | also shows echoing |
| **dry** | nothing (blocked prompt) | — | — | — | 1 prompts, blocked (measured almost always wrong) |  |
| **downlifter** (stored as `falling`) | tagger + CLAP head | `cat:falling` cutoff 0.8101 (maybe) | 0.777 | — | 2 prompts, never shown (tested detector exists) | also shows downlifter |
| **gliding** | raw CLAP prompt only | — | — | — | 1 prompts, shown as faded "possible" at similarity ≥ 0.5 on clips > 2.25 s | hidden from picker list (searchable) |
| **wobbling** | tagger + CLAP head (maybe) | `cat:wobbling` cutoff 0.5222 | 0.746 maybe | — | 1 prompts, never shown (tested detector exists) | hidden from picker list (searchable) |
| **bitcrushed** | CLAP neighbours | — | — | — | 1 prompts, shown as faded "possible" at similarity ≥ 0.5 on clips > 2.25 s | top 5 vs background ≥ 0.0377, excludes one-shots |
| **filtered** | nothing (blocked prompt) | — | — | — | 1 prompts, blocked (measured almost always wrong) |  |
| **chorused** | raw CLAP prompt only | — | — | — | 1 prompts, shown as faded "possible" at similarity ≥ 0.5 on clips > 2.25 s | hidden from picker list (searchable) |
| **flanged** | raw CLAP prompt only | — | — | — | 1 prompts, shown as faded "possible" at similarity ≥ 0.5 on clips > 2.25 s | hidden from picker list (searchable) |

## Merged names (shown and confirmed under another name)

| Stored label | Shown as |
|---|---|
| `production:vocal breath` | `source:breath` |
| `source:noise` | `production:static noise` |
| `production:synth stab` | `production:synth hit` |
| `production:downlifter` | `character:falling` |
| `production:foley hit` | `source:foley` |
| `source:turntable` | `production:vinyl scratch` |
| `production:vocal harmony` | `production:choir` |
| `production:acid bass` | `production:acid synth` |
| `production:closed hi-hat` | `production:hi-hat` |
| `production:noise sweep` | `production:filter sweep` |
| `production:stutter effect` | `production:glitch effect` |
| `production:synth drone` | `production:atmospheric pad` |
| `production:synth sequence` | `production:synth arpeggio` |
| `production:reverse impact` | `production:reverse effect` |
| `character:saturated` | `character:distorted` |
| `source:viola` | `source:strings` |
| `source:trombone` | `source:horn` |
| `source:tuba` | `source:horn` |
| `source:hand percussion` | `source:percussion` |
| `source:djembe` | `source:percussion` |
| `source:cajon` | `source:percussion` |
| `source:triangle` | `source:percussion` |
| `source:xylophone` | `source:mallet instrument` |
| `source:tuned percussion` | `source:mallet instrument` |
| `production:vocal vowel` | `production:vocal hum` |
| `production:vocal gasp` | `source:breath` |
| `production:reversed vocal` | `production:reverse effect` |
| `production:vocal pad` | `production:choir` |
| `production:bell synth` | `source:bell` |
| `production:organ synth` | `source:organ` |
| `production:bass pluck` | `production:synth bass` |
| `production:rubbery bass` | `production:synth bass` |
| `production:bass hit` | `production:synth bass` |
| `production:woodblock` | `production:clave` |
| `production:hi-hat loop` | `production:top loop` |
| `production:shaker loop` | `production:percussion loop` |
| `production:texture` | `production:atmospheric pad` |
| `character:echoing` | `character:reverberant` |
| `character:rising` | `production:riser` |
| `source:acoustic guitar` | `source:guitar` |
| `source:electric guitar` | `source:guitar` |
| `production:open hi-hat` | `production:hi-hat` |
| `production:percussion hit` | `source:percussion` |
| `production:ambient drone` | `production:atmospheric pad` |

## How to measure a tag the way the app decides it

`scripts/eval-tag.ts` runs this chain (CLAP windows, heads, one-shot heads, prompt selection, tagger windows, then `confidentSoundSummary`) on labelled clips and reports precision, recall, F1 and false-alarm rate at the current cutoffs plus a cutoff sweep for each candidate detector. It does not run AST, Jamendo or the long-recording event windows, so the full-mix Jamendo path for piano, synthesizer and drums is not measured (the report flags those tags). Use `--no-sweep` for a fixed benchmark, `--with-fast` to cache the central quick-scan window, `--fast` to score that window, and `--reliable-only` to measure the stricter filter. Audio-only results exclude name hints by default.

