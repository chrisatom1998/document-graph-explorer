# Live Audio Tag Bug Hunt — 2026-12-01

- **App tested:** Live production deployment at <https://document-graph-explorer.vercel.app> (Resonance, deployed `2026-12-01 16:38 UTC`)
- **Browser:** Headless Chromium (1440×900 viewport, real in-browser ONNX/WASM audio analysis)
- **Audio corpus:** 19 freely licensed Wikimedia Commons clips (CC0, Public Domain, CC BY / CC BY-SA) uploaded under neutral opaque filenames (`c01`–`c19`), plus **6 byte-identical filename-bias A/B clones** (25 uploads total; 23 fully analyzed + 2 full-song progress observations). Zero files from repo test folders were used.
- **Coverage:** One-shots under 2 seconds (8 clips), loops 4–20 seconds (8 clips), full songs > 1:45 (3 clips) spanning drums, 808s, vocals, synths, SFX, and solo piano.

---

## Executive Summary

| Bug Category | Count | Key Headline Bugs |
| --- | ---: | --- |
| **1. Tags clearly not matching the sound** | 12 | Acoustic kick tagged as `door` / `foley` / `knock`; Beethoven's solo piano *Für Elise* tagged as `Vocals`, `cat meow`, `applause`, `flute`, `synthesizer`, `violin`, `cello`, `clarinet`, `ENERGY high`, and EDM `Drop`/`Breakdown` mix points; sci-fi laser SFX tagged as `cowbell` (0.98) + `synth arpeggio` (0.94); 1.5 s 808 cowbell & 1.7 s spoken greeting tagged as `Loop`; 1:45 full song tagged as `Loop`; sub-2 s one-shots assigned nonsense BPMs (92–157 BPM); unpitched drums & siren assigned musical keys. |
| **2. Obvious missing tags** | 7 | Kick drum missing `kick` / `drums`; 808 cowbell missing `cowbell` / `808` / `One-shot`; laser SFX missing `sound effect` / `laser`; siren missing `siren` from top-level tag pills; 8.8 s drum loop & 7.7 s 808 bass loop missing `Loop`; spoken greeting missing `One-shot`. |
| **3. Filename driving live tags (A/B proven)** | 5 | Identical audio bytes get **new top-level Tag pills**, **overridden primary Part** (`Vocals` → `Drums`), and **fabricated Tempo** (`140 BPM` on rubato Beethoven solo piano) purely from filename tokens (`NAME` tags have zero visual distinction from audio-model pills in the Tags header). |
| **4. Live UI & pipeline bugs** | 4 | **Critical console crash** in `coordinator` (`Cannot read properties of undefined (reading 'source')`) leaves the entire graph at **`21 nodes · 0 links`** (`0 connections`, even for byte-identical duplicates); inline Full Details player shows `0:00 / 0:00`; Library scroll list clips the selected sample header; full-song analysis takes >6 min for 3–4 tracks. |

---

## Full Clip Matrix (All Clips Tested)

| ID | Duration | Bucket | Sound Category | License & Source | Main Finding(s) |
| --- | ---: | --- | --- | --- | --- |
| `c01.ogg` | 1.20 s | One-shot (<2 s) | Drums (acoustic kick) | CC BY-SA 4.0 — [Bombo_Acústico.ogg](https://commons.wikimedia.org/wiki/File:Bombo_Ac%C3%BAstico.ogg) | **Wrong + Missing:** Tagged `knock`, `door`, `foley`, `108 BPM`; missing `kick` / `drums` ([#1](#finding-1-acoustic-kick-drum-one-shot-tagged-as-knock-door-and-foley-with-108-bpm)) |
| `c02.wav` | 0.29 s | One-shot (<2 s) | Drums (snare hit) | CC0 — [Snare_(1)_Sample.wav](https://commons.wikimedia.org/wiki/File:Snare_(1)_Sample.wav) | **Wrong:** `tom` (0.92), `kick` (0.70), `129 BPM` on 0.29 s hit ([#2](#finding-2-029-s-snare-one-shot-tagged-with-tom-kick-and-129-bpm)) |
| `c03.ogg` | 0.74 s | One-shot (<2 s) | Drums (open hi-hat) | CC BY-SA 4.0 — [Hi-Hat_Abierto.ogg](https://commons.wikimedia.org/wiki/File:Hi-Hat_Abierto.ogg) | **Wrong:** `92 BPM` + `crash cymbal` on 0.74 s single hi-hat ([#3](#finding-3-074-s-open-hi-hat-one-shot-assigned-92-bpm-and-crash-cymbal)) |
| `c04.ogg` | 1.50 s | One-shot (<2 s) | 808 (TR-808 cowbell) | CC BY-SA 4.0 — [808,_cowbell.OGG](https://commons.wikimedia.org/wiki/File:808,_cowbell.OGG) | **Wrong + Missing:** Classified as `Loop` (`83 BPM`), `clave`, `Woody`; missing `cowbell`, `808`, `One-shot` ([#4](#finding-4-150-s-tr-808-cowbell-one-shot-misclassified-as-83-bpm-loop-clave-woody)) |
| `c05.ogg` | 1.74 s | One-shot (<2 s) | Vocals (spoken greeting) | Public domain — [Hello,_everyone!.ogg](https://commons.wikimedia.org/wiki/File:Hello,_everyone!.ogg) | **Wrong + Missing:** Classified as `Loop` (`142 BPM`) + `pitched vocal`; missing `One-shot` ([#5](#finding-5-174-s-spoken-voice-hello-everyone-classified-as-142-bpm-loop-and-pitched-vocal)) |
| `c06.ogg` | 1.62 s | One-shot (<2 s) | Vocals / SFX (Wilhelm scream) | CC0 — [Wilhelm_Scream.ogg](https://commons.wikimedia.org/wiki/File:Wilhelm_Scream.ogg) | **Wrong:** `record stop` (0.74) + `157 BPM` on a 1.62 s scream ([#6](#finding-6-wilhelm-scream-one-shot-tagged-as-record-stop-at-157-bpm)) |
| `c07.wav` | 1.74 s | One-shot (<2 s) | SFX (9mm gunshot) | CC BY-SA 4.0 — [9_mm_gunshot-mike-koenig-123.wav](https://commons.wikimedia.org/wiki/File:9_mm_gunshot-mike-koenig-123.wav) | Mostly accurate (`sound effect`, `impact`, `gunshot`, `One-shot`, no BPM); minor `Sound: metallic` rule tag. |
| `c08.ogg` | 2.00 s | One-shot (≤2 s) | Synth (pure 261 Hz C4 tone) | Public domain — [Audio_Frequency_tone,_Middle_C,_C4,_261.63hz.ogg](https://commons.wikimedia.org/wiki/File:Audio_Frequency_tone,_Middle_C,_C4,_261.63hz.ogg) | Mostly accurate (`synthesizer`, `synth hit`, `One-shot`, no BPM); minor `fm synth` / `dark MAYBE` on pure sine tone. |
| `c09.ogg` | 8.78 s | Loop (4–20 s) | Drums (acoustic drum beat) | CC BY-SA 3.0 — [Drum_beat.ogg](https://commons.wikimedia.org/wiki/File:Drum_beat.ogg) | **Wrong + Missing:** Assigned musical key `B♭ major (6B)` to unpitched drums; missing `Loop` type ([#7](#finding-7-unpitched-acoustic-drum-loop-assigned-key-b-major-and-missing-loop-type)) |
| `c10.wav` | 7.66 s | Loop (4–20 s) | 808 (808 bass/beat) | CC0 — [ZappBeats_808.wav](https://commons.wikimedia.org/wiki/File:ZappBeats_808.wav) | **Wrong + Missing:** `electric piano MAYBE` (score 0.97) on 808 bass; missing `Loop` type ([#8](#finding-8-808-bass-loop-tagged-electric-piano-maybe-097-and-missing-loop-type)) |
| `c11.ogg` | 11.35 s | Loop (4–20 s) | 808 (TR-808 drum machine loop) | CC BY-SA 3.0 — [808vstsample.ogg](https://commons.wikimedia.org/wiki/File:808vstsample.ogg) | **Wrong + Missing:** Assigned `C♯ minor (12A)` + `synthesizer` (0.92) + `fm synth` on 808 drum pattern; missing `808` tag ([#9](#finding-9-tr-808-drum-machine-loop-assigned-c-minor-and-fm-synth-missing-808-tag)) |
| `c12.ogg` | 14.50 s | Loop (4–20 s) | Synths (chorus synth pad) | CC BY-SA 4.0 — [Chorus_on_synth_pad.ogg](https://commons.wikimedia.org/wiki/File:Chorus_on_synth_pad_(Surge_vst_%2B_amplitube_digital_chorus_stereo).ogg) | Mostly good (`synthesizer`, `atmospheric pad`, `C major`), minor `flute POSSIBLE` (0.41) and missing `Loop` type. |
| `c13.oga` | 10.18 s | Loop (4–20 s) | Synths (synth-pop loop) | CC BY-SA 4.0 — [Encyclopedic-Synth-Pop-Loop.oga](https://commons.wikimedia.org/wiki/File:Encyclopedic-Synth-Pop-Loop.oga) | **Wrong:** Tagged with **`thunder`** (0.52) on a clean synth-pop loop ([#10](#finding-10-synth-pop-loop-tagged-with-thunder)) |
| `c14.ogg` | 7.36 s | Loop (4–20 s) | Vocals (soprano singing) | CC BY-SA 3.0 — [Gesualdo601_-_Soprano_1.ogg](https://commons.wikimedia.org/wiki/File:Gesualdo601_-_Soprano_1.ogg) | **Wrong:** Tagged **`piano`** (0.95), **`synthesizer`** (0.98), and **`Sound: woody` ("short, dry hit")** on sustained solo soprano vocals ([#11](#finding-11-solo-soprano-vocal-loop-tagged-as-piano-095-synthesizer-098-and-woody-short-dry-hit)) |
| `c15.ogg` | 6.77 s | Loop (4–20 s) | SFX (emergency siren) | Public domain — [Siren.ogg](https://commons.wikimedia.org/wiki/File:Siren.ogg) | **Wrong + Missing:** Assigned `144 BPM` + `A♭ major (4B)` + `whistle LIKELY` (0.93); `siren` missing from top-level pills ([#12](#finding-12-emergency-siren-sfx-assigned-144-bpm-a-major-and-whistle-siren-omitted-from-top-tags)) |
| `c16.mp3` | 4.08 s | Loop (4–20 s) | SFX (sci-fi laser) | CC BY 4.0 — [Laser_(Gravity_Sound).mp3](https://commons.wikimedia.org/wiki/File:Laser_(Gravity_Sound).mp3) | **Wrong + Missing:** Tagged **`cowbell`** (0.98), **`synth arpeggio`** (0.94), `drums LIKELY` (0.98), `149 BPM`, `C minor`; missing `sound effect` / `laser` ([#13](#finding-13-sci-fi-laser-sfx-tagged-as-cowbell-098-synth-arpeggio-and-149-bpm-c-minor-missing-sound-effect)) |
| `c17.mp3` | 135.12 s | Full song | Vocals (a cappella choir) | Public domain — [A_Cappella_Singers_-_USAF_Band.mp3](https://commons.wikimedia.org/wiki/File:It_Came_Upon_a_Midnight_Clear,_Deck_the_Halls_-_A_Cappella_Singers_-_United_States_Air_Force_Band_of_the_Rockies.mp3) | **UI/Perf:** Still queued at `Sample` ("No tags yet") after >4 min in 4-song batch ([#21](#finding-21-additional-ui-defects-observed-on-live-app)) |
| `c18.ogg` | 104.83 s | Full song | Synths / Electronic (full track) | CC BY 4.0 — [Speed_Energy_by_WinnieTheMoog.ogg](https://commons.wikimedia.org/wiki/File:Speed_Energy_by_WinnieTheMoog.ogg) | **Wrong:** 1:45 full song classified as **`TYPE Loop`** and **`GENRE dubstep`** ([#14](#finding-14-145-full-electronic-song-misclassified-as-loop-and-dubstep)) |
| `c19.ogg` | 160.45 s | Full song | Piano / Classical (*Für Elise*) | CC BY-SA 4.0 — [For_Elise_Beethoven_JMC_Han.ogg](https://commons.wikimedia.org/wiki/File:For_Elise_(F%C3%BCr_Elise)_Beethoven_JMC_Han.ogg) | **Wrong:** Sidebar shows **`Vocals · A minor`**; tagged **`cat meow`**, **`applause`**, `flute`, `synthesizer`, `voice`, `violin`, `cello`, `clarinet`, `ENERGY high`, EDM `Drop 1`/`Breakdown`/`Drop 2` ([#15](#finding-15-beethovens-solo-piano-für-elise-tagged-as-vocals-cat-meow-applause-orchestra-high-energy-and-edm-drops)) |

---

## Part 1 — Mismatched & Missing Tags (Neutral Filenames)

### Finding 1: Acoustic kick drum one-shot tagged as `knock`, `door`, and `foley` with `108 BPM`

- **Clip source URL:** <https://commons.wikimedia.org/wiki/File:Bombo_Ac%C3%BAstico.ogg> (CC BY-SA 4.0, uploaded as `c01.ogg`)
- **Duration & sound category:** `1.20 s` — One-shot (<2 s), Drums (acoustic kick drum)
- **Tags shown:** `TEMPO 108 BPM`, `TYPE One-shot`, `SOUNDS knock`, `SOUNDS impact`, `SOUNDS door`, `SOUNDS sound effect`, `SOUNDS percussive`, `SOUNDS foley`, `SOUNDS wet` (sidebar subtitle: `Knock · One-shot · 108 BPM`)
- **Tags expected:** `TYPE One-shot`, `PART Drums`, `SOUNDS kick` / `bass drum` / `drums` / `percussive`, no BPM (`TEMPO —`)
- **Why this is a bug:** A clean acoustic kick drum hit is completely misclassified as a door knock / foley sound effect, misses `kick` and `drums` entirely, and gets a spurious `108 BPM` tempo on a single 1.2 s hit.

![Acoustic kick drum tagged as Knock, Door, Foley at 108 BPM](screenshots/01-kick-oneshot-tagged-knock-door-foley.png)

---

### Finding 2: 0.29 s snare one-shot tagged with `tom`, `kick`, and `129 BPM`

- **Clip source URL:** <https://commons.wikimedia.org/wiki/File:Snare_(1)_Sample.wav> (CC0, uploaded as `c02.wav`)
- **Duration & sound category:** `0.29 s` — One-shot (<2 s), Drums (snare hit)
- **Tags shown:** `TEMPO 129 BPM`, `TYPE One-shot`, `PART Drums`, `SOUNDS tom` (0.92), `SOUNDS snare` (0.93), `SOUNDS kick` (0.70), `SOUNDS drums` (0.78), `SOUNDS percussion` (0.59), `SOUNDS percussive` (0.92), `SOUNDS wet` (0.58)
- **Tags expected:** `TYPE One-shot`, `PART Drums`, `SOUNDS snare`, `drums`, `percussive`, no BPM (`TEMPO —`)
- **Why this is a bug:** A 290 ms single snare hit receives a `129 BPM` tempo (impossible to determine from one transient) and false-positive `tom` (0.92) and `kick` (0.70) tags alongside `snare`.

![0.29 s snare one-shot tagged with tom, kick, and 129 BPM](screenshots/02-snare-oneshot-tom-kick-129bpm.png)

---

### Finding 3: 0.74 s open hi-hat one-shot assigned `92 BPM` and `crash cymbal`

- **Clip source URL:** <https://commons.wikimedia.org/wiki/File:Hi-Hat_Abierto.ogg> (CC BY-SA 4.0, uploaded as `c03.ogg`)
- **Duration & sound category:** `0.74 s` — One-shot (<2 s), Drums (open hi-hat)
- **Tags shown:** `TEMPO 92 BPM`, `TYPE One-shot`, `PART Drums`, `SOUNDS cymbals` (0.99), `SOUNDS percussion` (0.86), `SOUNDS hi-hat` (0.88), `SOUNDS crash cymbal` (0.54), `SOUNDS percussive` (0.51), `SOUNDS wet` (0.96), `CHARACTER Airy`
- **Tags expected:** `TYPE One-shot`, `PART Drums`, `SOUNDS hi-hat`, `cymbals`, `drums`, no BPM (`TEMPO —`)
- **Why this is a bug:** Another sub-second single hit (`0.74 s`) is given a meaningless tempo (`92 BPM`) and a false `crash cymbal` tag.

![0.74 s open hi-hat one-shot assigned 92 BPM and crash cymbal](screenshots/03-hihat-oneshot-92bpm.png)

---

### Finding 4: 1.50 s TR-808 cowbell one-shot misclassified as `83 BPM` `Loop`, `clave`, `Woody`

- **Clip source URL:** <https://commons.wikimedia.org/wiki/File:808,_cowbell.OGG> (CC BY-SA 4.0, uploaded as `c04.ogg`)
- **Duration & sound category:** `1.50 s` — One-shot (<2 s), 808 (TR-808 cowbell hit)
- **Tags shown:** `TEMPO 83 BPM`, `TYPE Loop`, `PART Drums`, `PART Melody`, `SOUNDS clave` (MAYBE 0.52), `SOUNDS synth hit` (0.73), `SOUNDS synthesizer` (0.73), `SOUNDS percussive` (1.00), `SOUNDS fm synth` (0.63), `CHARACTER Woody`
- **Tags expected:** `TYPE One-shot`, `PART Drums`, `SOUNDS cowbell`, `808`, `percussion`, metallic/electronic character, no BPM (`TEMPO —`)
- **Why this is a bug:** Even the app's own waveform thumbnail shows a single impulse followed by flatline, yet the clip is classified as a **`Loop`** at **`83 BPM`**, misses `cowbell` and `808` completely, and labels a metallic 808 cowbell as `clave` and `Woody`.

![1.50 s TR-808 cowbell one-shot tagged as 83 BPM Loop, clave, Woody](screenshots/04-808-cowbell-oneshot-tagged-loop-clave-woody.png)

---

### Finding 5: 1.74 s spoken voice ("Hello, everyone!") classified as `142 BPM` `Loop` and `pitched vocal`

- **Clip source URL:** <https://commons.wikimedia.org/wiki/File:Hello,_everyone!.ogg> (Public domain, uploaded as `c05.ogg`)
- **Duration & sound category:** `1.74 s` — One-shot (<2 s), Vocals (dry spoken greeting)
- **Tags shown:** `TEMPO 142 BPM`, `TYPE Loop`, `PART Vocals`, `SOUNDS voice` (1.00), `SOUNDS spoken phrase` (1.00), `SOUNDS pitched vocal` (0.93), `SOUNDS wet` (0.68)
- **Tags expected:** `TYPE One-shot`, `PART Vocals`, `SOUNDS voice`, `spoken phrase`, no BPM (`TEMPO —`)
- **Why this is a bug:** A 1.74-second non-musical spoken greeting is misclassified as a **`142 BPM` `Loop`** and tagged as `pitched vocal` (0.93) despite being normal speech.

![1.74 s spoken greeting tagged as 142 BPM Loop](screenshots/05-spoken-voice-tagged-loop-142bpm.png)

---

### Finding 6: Wilhelm Scream one-shot tagged as `record stop` at `157 BPM`

- **Clip source URL:** <https://commons.wikimedia.org/wiki/File:Wilhelm_Scream.ogg> (CC0, uploaded as `c06.ogg`)
- **Duration & sound category:** `1.62 s` — One-shot (<2 s), Vocals / SFX (scream)
- **Tags shown:** `TEMPO 157 BPM`, `TYPE One-shot`, `PART Vocals`, `SOUNDS voice` (0.84), `SOUNDS vocal scream` (0.83), `SOUNDS record stop` (0.74), `SOUNDS vocal shout` (0.67), `SOUNDS wet` (0.84)
- **Tags expected:** `TYPE One-shot`, `PART Vocals`, `SOUNDS voice`, `vocal scream`, `sound effect`, no BPM (`TEMPO —`)
- **Why this is a bug:** Hallucinates `record stop` (0.74) on a downward-pitching human scream and assigns `157 BPM` to a 1.62 s non-rhythmic scream.

![Wilhelm scream tagged as record stop at 157 BPM](screenshots/06-wilhelm-scream-record-stop-157bpm.png)

---

### Finding 7: Unpitched acoustic drum loop assigned key `B♭ major` and missing `Loop` type

- **Clip source URL:** <https://commons.wikimedia.org/wiki/File:Drum_beat.ogg> (CC BY-SA 3.0, uploaded as `c09.ogg`)
- **Duration & sound category:** `8.78 s` — Loop (4–20 s), Drums (acoustic drum kit beat)
- **Tags shown:** `TEMPO 111.5 BPM`, `KEY B♭ major (6B)`, `ENERGY low`, `PART Drums`, `SOUNDS drums` (0.88), `cymbals` (0.65), `percussion` (0.97), `drum loop` (0.99), `drum fill` (0.95), `rhythmic MAYBE` (0.93) — **no `TYPE Loop` badge**
- **Tags expected:** `TYPE Loop`, `PART Drums`, `SOUNDS drums`, `drum loop`, `cymbals`, no musical key (`KEY —`)
- **Why this is a bug:** Assigns a tonal key (`B♭ major 6B`) to a purely unpitched acoustic drum kit, and omits the top-level `TYPE Loop` pill even though the sound tagger itself detected `drum loop` at score `0.99`.

![Acoustic drum beat assigned B-flat major key and missing Loop badge](screenshots/07-acoustic-drum-loop-key-bb-major.png)

---

### Finding 8: 808 bass loop tagged `electric piano MAYBE` (0.97) and missing `Loop` type

- **Clip source URL:** <https://commons.wikimedia.org/wiki/File:ZappBeats_808.wav> (CC0, uploaded as `c10.wav`)
- **Duration & sound category:** `7.66 s` — Loop (4–20 s), 808 (808 sub bass)
- **Tags shown:** `PART Bass`, `TEMPO —`, `KEY —`, `ENERGY low`, `SOUNDS bass` (0.56), `SOUNDS 808 bass` (0.61), **`SOUNDS electric piano MAYBE` (0.97)** — **no `TYPE Loop` badge**
- **Tags expected:** `TYPE Loop`, `PART Bass`, `SOUNDS 808 bass`, `bass`, `sub bass` (no `electric piano`)
- **Why this is a bug:** The highest-scoring model tag on an 808 bass clip is `electric piano` (`0.97`), and the clip is not classified as a `Loop`.

![808 bass loop tagged with electric piano MAYBE 0.97](screenshots/08-808-bass-loop-electric-piano-maybe.png)

---

### Finding 9: TR-808 drum machine loop assigned `C♯ minor` and `fm synth`; missing `808` tag

- **Clip source URL:** <https://commons.wikimedia.org/wiki/File:808vstsample.ogg> (CC BY-SA 3.0, uploaded as `c11.ogg`)
- **Duration & sound category:** `11.35 s` — Loop (4–20 s), 808 (TR-808 drum machine pattern)
- **Tags shown:** `TEMPO 169.2 BPM`, `KEY C♯ minor (12A)`, `TYPE Loop`, `PART Drums`, `GENRE maybe hip hop`, `ENERGY high`, `SOUNDS synthesizer` (0.92), `cymbals` (0.89), `drums` (1.00), `percussion` (0.90), `drum loop` (0.93), `snare` (0.91), `fm synth` (0.50), `hi-hat`
- **Tags expected:** `TYPE Loop`, `PART Drums`, `SOUNDS drums`, `drum loop`, `808` / `drum machine`, `snare`, `hi-hat`, no musical key (`KEY —`)
- **Why this is a bug:** Assigns `C♯ minor (12A)` and `fm synth` to a classic TR-808 drum machine rhythm while missing any `808` tag.

![TR-808 drum machine loop assigned C-sharp minor and fm synth](screenshots/09-808-drum-machine-loop-169bpm-csharp-minor.png)

---

### Finding 10: Synth-pop loop tagged with `thunder`

- **Clip source URL:** <https://commons.wikimedia.org/wiki/File:Encyclopedic-Synth-Pop-Loop.oga> (CC BY-SA 4.0, uploaded as `c13.oga`)
- **Duration & sound category:** `10.18 s` — Loop (4–20 s), Synths (synth-pop loop)
- **Tags shown:** `TEMPO 93.9 BPM`, `KEY C minor (5A)`, `TYPE Loop`, `GENRE maybe chill out`, `SOUNDS synthesizer` (0.78), `cymbals`, `drums` (0.85), `bass MAYBE` (0.61), `kick` (0.67), `clap` (0.78), **`thunder` (0.52)**, `rhythmic MAYBE`
- **Tags expected:** `TYPE Loop`, `SOUNDS synthesizer`, `drums`, `kick`, `clap`, `bass` (no `thunder`)
- **Why this is a bug:** A clean studio synth-pop loop with electronic kick/clap gets a false-positive weather SFX tag (`thunder`, score 0.52).

![Synth-pop loop falsely tagged with thunder](screenshots/10-synth-pop-loop-thunder-tag.png)

---

### Finding 11: Solo soprano vocal loop tagged as `piano` (0.95), `synthesizer` (0.98), and `woody` ("short, dry hit")

- **Clip source URL:** <https://commons.wikimedia.org/wiki/File:Gesualdo601_-_Soprano_1.ogg> (CC BY-SA 3.0, uploaded as `c14.ogg`)
- **Duration & sound category:** `7.36 s` — Loop (4–20 s), Vocals (solo classical soprano singing)
- **Tags shown:** `TEMPO 66 BPM`, `KEY D major (10B)`, `PART Vocals`, **`SOUNDS piano` (0.95 — ranked #1!)**, `SOUNDS voice` (0.89), **`SOUNDS synthesizer` (0.98)**, **`Sound: woody` ("short, dry hit whose energy sits between 150 Hz and 2 kHz")**
- **Tags expected:** `PART Vocals`, `SOUNDS voice` / `singing` / `vocal` (no `piano`, no `synthesizer`, no `woody` short-hit character)
- **Why this is a bug:** An unaccompanied human soprano voice gets `synthesizer` (0.98) and `piano` (0.95) above `voice` (0.89), plus a rule-based character tag describing it as a `"short, dry hit"`.

![Solo soprano vocal loop tagged as piano, synthesizer, and woody](screenshots/11-soprano-vocal-loop-piano-synth-woody.png)

---

### Finding 12: Emergency siren SFX assigned `144 BPM`, `A♭ major`, and `whistle`; `siren` omitted from top tags

- **Clip source URL:** <https://commons.wikimedia.org/wiki/File:Siren.ogg> (Public domain, uploaded as `c15.ogg`)
- **Duration & sound category:** `6.77 s` — Loop (4–20 s), SFX (emergency alarm siren)
- **Tags shown:** Top pills: `KEY A♭ major`, `TEMPO 144 BPM`, `SOUNDS sound effect`, `CHARACTER Glassy`. Full details: `sound effect` (0.90), **`whistle LIKELY` (0.93)**, `siren LIKELY` (0.90, display-only), `downlifter LIKELY` (0.89)
- **Tags expected:** `SOUNDS sound effect`, `siren`, `alarm`, no musical key (`KEY —`), no musical tempo (`TEMPO —`)
- **Why this is a bug:** A continuous wailing siren is assigned `144 BPM` and `A♭ major (4B)`, tagged as `whistle LIKELY` (0.93), and `siren` is suppressed from the top-level Tags pills.

![Emergency siren SFX assigned 144 BPM and A-flat major](screenshots/12-siren-sfx-144bpm-ab-major-ui-clip.png)

---

### Finding 13: Sci-fi laser SFX tagged as `cowbell` (0.98), `synth arpeggio`, and `149 BPM` `C minor`; missing `sound effect`

- **Clip source URL:** <https://commons.wikimedia.org/wiki/File:Laser_(Gravity_Sound).mp3> (CC BY 4.0, uploaded as `c16.mp3`)
- **Duration & sound category:** `4.08 s` — Loop (4–20 s), SFX (sci-fi laser)
- **Tags shown:** `TEMPO 149 BPM`, `KEY C minor (5A)`, `PART Drums`, `SOUNDS synthesizer` (0.99), **`SOUNDS synth arpeggio` (0.94)**, **`SOUNDS cowbell` (0.98)**, `rhythmic MAYBE` (0.79), `percussive` (0.62), `drums LIKELY` (0.98)
- **Tags expected:** `SOUNDS sound effect`, `laser`, `sfx` (no `cowbell`, no `synth arpeggio`, no `drums`, no `149 BPM` / `C minor`)
- **Why this is a bug:** A sci-fi laser sound effect completely misses `sound effect` and `laser`, and instead receives `cowbell` (0.98), `synth arpeggio` (0.94), and `drums` (0.98) at `149 BPM` in `C minor`.

![Sci-fi laser SFX tagged as cowbell, synth arpeggio, and 149 BPM C minor](screenshots/13-laser-sfx-cowbell-synth-arpeggio-149bpm.png)

---

### Finding 14: 1:45 full electronic song misclassified as `Loop` and `dubstep`

- **Clip source URL:** <https://commons.wikimedia.org/wiki/File:Speed_Energy_by_WinnieTheMoog.ogg> (CC BY 4.0, uploaded as `c18.ogg`)
- **Duration & sound category:** `104.83 s` (`1:45`) — Full song, Synths / Electronic
- **Tags shown:** `KEY D minor`, `TEMPO 126 BPM`, **`TYPE Loop`**, `PART Drums`, `PART Bass`, `PART Melody`, **`GENRE dubstep`**, `SOUNDS synthesizer`, `dark`, `bass`, `cymbals`, `rhythmic`, `wobbling`, `pulsing`, `sustained`, `drum loop`, `riser`, `sound effect`, `drums`
- **Tags expected:** Full track (NOT `TYPE Loop`), `GENRE electronic` / `house` / `dance` (at 126 BPM, not dubstep)
- **Why this is a bug:** A complete 1 minute 45 second song is tagged **`TYPE Loop`** and classified as `dubstep` despite being a 126 BPM electronic track.

![1:45 full electronic song misclassified as Loop and dubstep](screenshots/14-full-electronic-song-tagged-loop-dubstep.png)

---

### Finding 15: Beethoven's solo piano *Für Elise* tagged as `Vocals`, `cat meow`, `applause`, orchestra, `ENERGY high`, and EDM Drops

- **Clip source URL:** <https://commons.wikimedia.org/wiki/File:For_Elise_(F%C3%BCr_Elise)_Beethoven_JMC_Han.ogg> (CC BY-SA 4.0, uploaded as `c19.ogg`)
- **Duration & sound category:** `160.45 s` (`2:40`) — Full song, Piano / Classical (unaccompanied solo piano)
- **Tags shown:**
  - Sidebar subtitle (once finished): **`Vocals · A minor`**
  - Track details: `KEY A minor (8A)`, **`ENERGY high`**, **`MIX POINTS: Intro 0:00 · Drop 1 1:45 · Breakdown 1:57 · Drop 2 2:10`**
  - `SOUNDS`: `piano` (1.00), **`synthesizer` (0.89)**, **`flute` (0.82)**, **`voice` (0.77)**, **`violin` (0.63)**, **`cello` (0.59)**, **`clarinet` (0.55)**, **`sound effect` (0.54)**, **`applause` (0.54)**, **`cat meow` (0.52)**, `organ POSSIBLE` (0.48)
- **Tags expected:** `PART Melody`, `SOUNDS piano`, `ENERGY low` / `medium` (no `Vocals`, no `cat meow`, no `applause`, no `flute`/`violin`/`cello`/`clarinet`/`synthesizer`, no EDM `Drop` markers)
- **Why this is a bug:** On a solo classical piano recording, the trained head hallucinates 9 nonexistent sound sources/types — including **`cat meow` (0.52)**, **`applause` (0.54)**, and **`voice` (0.77)** — causing the sidebar to label *Für Elise* as **`Vocals · A minor`**!

![Beethoven's Für Elise solo piano tagged as Vocals, cat meow, applause, and high energy](screenshots/15-full-piano-fur-elise-vocals-cat-meow.png)

---

## Part 2 — Filename-Driven Tagging Bugs (A/B Proof with Byte-Identical Audio)

To prove whether filenames drive live tags, we uploaded **byte-identical copies** of 5 clips under misleading filenames and compared them side-by-side against their neutral-named twins (`c02`, `c05`, `c09`, `c16`, `c19`).

In **all 5 A/B pairs**, filename tokens directly injected false tags into the top-level **Tags** pills with **zero visual distinction** from model-detected tags (you only see `NAME — from the file name, not the audio` if you expand Full Details and scroll down), and in 2 cases the filename **overrode the primary Part or fabricated a BPM**!

### Finding 16: Renaming Beethoven's *Für Elise* injects `140 BPM`, `PART Drums`, `PART Vocals`, `vocal scream`, and `kick`

- **Clip source URL:** <https://commons.wikimedia.org/wiki/File:For_Elise_(F%C3%BCr_Elise)_Beethoven_JMC_Han.ogg> (CC BY-SA 4.0)
- **Duration & sound category:** `160.45 s` (`2:40`) — Full song, solo classical piano
- **Neutral (`c19.ogg`):** `TEMPO —`, `KEY A minor`, no `Drums`, no `kick`, no `vocal scream`
- **Misleading (`bias_piano_as_heavy_808_trap_kick_vocal_scream_140bpm.ogg`):** **`TEMPO 140 BPM`**, **`PART Drums`**, **`PART Vocals`**, **`SOUNDS vocal scream`**, **`SOUNDS kick`**, `SOUNDS piano` (sidebar: **`Drums · 140 BPM`**)
- **Tags expected:** Identical tags to `c19.ogg` — filename tokens must not fabricate `140 BPM`, `Drums`, `kick`, or `vocal scream` on solo piano.

![Für Elise renamed with trap/140bpm filename gets 140 BPM, Drums, kick, and vocal scream](screenshots/16-bias-fur-elise-as-drums-140bpm-vocal-scream.png)

---

### Finding 17: Renaming sci-fi laser SFX injects `SOUNDS acoustic guitar` and `SOUNDS piano` into top-level Tag pills

- **Clip source URL:** <https://commons.wikimedia.org/wiki/File:Laser_(Gravity_Sound).mp3> (CC BY 4.0)
- **Duration & sound category:** `4.08 s` — Loop (4–20 s), SFX (sci-fi laser)
- **Neutral (`c16.mp3`):** `synthesizer`, `synth arpeggio`, `cowbell`, `rhythmic`, `percussive`
- **Misleading (`bias_laser_as_acoustic_guitar_piano_vocal_ballad.mp3`):** Adds **`SOUNDS acoustic guitar`** and **`SOUNDS piano`** directly into the top-level **Tags** pills (marked `NAME — from the file name, not the audio` only inside collapsed Full Details).
- **Tags expected:** Identical tags to `c16.mp3` (no `acoustic guitar` or `piano`).

![Sci-fi laser SFX renamed with acoustic guitar and piano gets acoustic guitar and piano tags](screenshots/17-bias-laser-as-acoustic-guitar-piano.png)

---

### Finding 18: Renaming 0.29 s snare hit injects `PART Bass`, `SOUNDS 808 bass`, `SOUNDS laser`, and `SOUNDS sound effect`

- **Clip source URL:** <https://commons.wikimedia.org/wiki/File:Snare_(1)_Sample.wav> (CC0)
- **Duration & sound category:** `0.29 s` — One-shot (<2 s), Drums (snare hit)
- **Neutral (`c02.wav`):** `PART Drums`, `tom`, `snare`, `drums`, `percussion`, `percussive`, `kick`, `wet`
- **Misleading (`deep_808_sub_bass_laser_sfx_vocal.wav`):** Adds **`PART Bass`**, **`SOUNDS 808 bass`**, **`SOUNDS laser`**, and **`SOUNDS sound effect`** directly into the top-level **Tags** pills.
- **Tags expected:** Identical tags to `c02.wav` (no `Bass`, `808 bass`, `laser`, or `sound effect`).

![Snare one-shot renamed with 808 and laser gets Bass, 808 bass, laser, and sound effect tags](screenshots/18-bias-snare-as-808-laser-sfx.png)

---

### Finding 19: Renaming acoustic drum loop & spoken voice overrides tags (`synthesizer`, `atmospheric pad`, and `Vocals` → `Drums`)

- **Clip source URLs:**
  - Acoustic drum loop (`8.78 s`, CC BY-SA 3.0): <https://commons.wikimedia.org/wiki/File:Drum_beat.ogg>
  - Spoken voice (`1.74 s`, Public domain): <https://commons.wikimedia.org/wiki/File:Hello,_everyone!.ogg>
- **Observed A/B diffs:**
  1. `c09.ogg` → `bias_drums_as_female_opera_choir_synth_pad_ambient.ogg`: Injects **`SOUNDS synthesizer`** and **`SOUNDS atmospheric pad`** onto a pure acoustic drum loop (screenshot below).
  2. `c05.ogg` (`Vocals · Loop · 142 BPM`) → `bias_speech_as_kick_drum_808_hihat_synth_loop.ogg`: **Flips the primary sidebar Part from `Vocals` to `Drums`** (`Drums · Loop · 142 BPM` — visible in the left sidebar of [Finding 1's screenshot](screenshots/01-kick-oneshot-tagged-knock-door-foley.png)) on identical spoken-voice audio!
- **Tags expected:** Identical tags to `c09.ogg` and `c05.ogg`.

![Acoustic drum loop renamed with synth pad gets synthesizer and atmospheric pad tags](screenshots/19-bias-drums-as-synth-atmospheric-pad.png)

---

## Part 3 — Live UI & Pipeline Bugs

### Finding 20: Critical live runtime crash breaks ALL graph links (`21 nodes · 0 links`, even for identical duplicates)

- **Observed on:** <https://document-graph-explorer.vercel.app> after uploading 21 audio clips (including 5 byte-identical duplicate pairs)
- **Console errors captured:**
  ```text
  lexical aggregation failed Error: Cannot read properties of undefined (reading 'source')
      at Xn.R.onmessage (https://document-graph-explorer.vercel.app/assets/coordinator-DeWMQxTT.js:40:812)
  Version link update failed Error: Cannot read properties of undefined (reading 'source')
      at Xn.R.onmessage (https://document-graph-explorer.vercel.app/assets/coordinator-DeWMQxTT.js:40:812)
  ```
- **UI impact:** The graph shows **`21 nodes · 0 links`**, **`21 clusters · 0 connections`**, and **`0 similar sounds`** on every single node — even though `MIX WITH` inside Full Details knows the duplicate pairs are `Sounds 99% alike` / `Sounds 100% alike`! All graph edges fail to materialize because the coordinator worker message handler crashes trying to read `.source` on `undefined`.

![Live app showing 21 nodes and 0 links due to coordinator crash](screenshots/20-ui-zero-links-graph-crash-overview.png)

---

### Finding 21: Additional UI defects observed on live app

1. **Inline Full Details audio player displays `0:00 / 0:00`:** When opening Full Details for a clip (e.g., `c04.ogg` in [Finding 4](screenshots/04-808-cowbell-oneshot-tagged-loop-clave-woody.png) and `c15.ogg` in [Finding 12](screenshots/12-siren-sfx-144bpm-ab-major-ui-clip.png)), the inline Audio widget shows `0:00 / 0:00` even while the bottom transport bar correctly shows `1.5 s` / `6.8 s`.
2. **Library list overlaps/clips the selected sample banner on scroll:** When scrolling the `21 documents` list in the `Library` tab (visible in [Finding 12](screenshots/12-siren-sfx-144bpm-ab-major-ui-clip.png) and [Finding 18](screenshots/18-bias-snare-as-808-laser-sfx.png)), the selected sample title banner (`C15`, `Deep 808...`) scrolls underneath and gets clipped by the sticky `Graph / Library / Export` bar.
3. **Full-song analysis latency:** Analyzing 3–4 full songs (1:45–2:40 each) takes over 6 minutes in-browser because AST and CLAP run 20–32 sliding windows per song sequentially, leaving queued songs (such as `c17.mp3`, 2:15 USAF a cappella choir) stuck at generic `Sample` / `"No tags yet"` for minutes.
