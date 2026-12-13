# All sound tags

The app offers 172 distinct sound tags after merging aliases. The 44 in the first experiment were a subset. This index covers the full picker, including search-only choices.

Each row shows one test reference. We prefer recorded examples with both positive and negative labels, then recorded examples with positive tags only, then generated examples. Within each type we use the source with the most positive examples. We choose the row without looking at predictions. [All counts by source](tags.csv) and [reference coverage](coverage.csv) include every other source.

Percentages are per-label F1. Fractions show listed tags recovered on positive-only evidence. The denominator in a fraction is the number of known examples. A missing label in a creator’s tags gives no evidence of absence. Generated controls have known properties but cannot show performance on uploaded recordings. Small samples and repeated notes or presets limit confidence.

Before and Local use the original and revised local classifiers. Astra uses the direct 172-tag prompt. This table describes testing. The [selection protocol](../../../../scripts/upload-tags/catalog.md) determines which tags can replace local estimates after consent.

## Sound sources (46)

| Tag | Test source | Positive | Negative | Before | Local | Astra |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| accordion | FSD50K | 20 | 1382 | 83.7% | 83.7% | 75.0% |
| animal sound | FSD50K additional | 178 | 1015 | 70.6% | 73.2% | 85.2% |
| banjo | Creator tags | 2 | — | 0/2 | 0/2 | 0/2 |
| bass guitar | FSD50K | 42 | 1360 | 62.0% | 59.5% | 63.3% |
| bassoon | Creator tags | 1 | — | 0/1 | 0/1 | 0/1 |
| bell | FSD50K additional | 75 | 1118 | 70.8% | 74.4% | 85.4% |
| brass (horn) | Note crops | 32 | 214 | 0.0% | 0.0% | 47.1% |
| breath | FSD50K | 45 | 1357 | 45.6% | 42.6% | 41.6% |
| cello | Acoustic controls | 24 | 16 | 64.9% | 71.8% | 48.5% |
| clarinet | Acoustic controls | 10 | 30 | 63.2% | 63.2% | 87.0% |
| double bass | Acoustic controls | 16 | 24 | 40.0% | 40.0% | 60.0% |
| drums | FSD50K | 100 | 1302 | 59.0% | 69.4% | 89.2% |
| electric piano | Note crops | 32 | 470 | 46.7% | 46.7% | 5.0% |
| environmental sound | FSD50K | 102 | 1300 | 70.4% | 72.0% | 36.9% |
| flute | Note crops | 64 | 438 | 63.2% | 65.3% | 38.2% |
| foley | FSD50K additional | 300 | 893 | 77.2% | 69.9% | 61.8% |
| glockenspiel | FSD50K | 33 | 1369 | 61.2% | 61.2% | 42.9% |
| gong | FSD50K | 38 | 1364 | 80.6% | 76.1% | 44.9% |
| guitar | FSD50K | 130 | 1272 | 79.4% | 86.0% | 70.1% |
| harmonica | FSD50K | 34 | 1368 | 85.3% | 85.3% | 85.7% |
| harp | FSD50K | 26 | 1376 | 62.5% | 70.4% | 55.6% |
| jaw harp | New creators | 1 | — | 1/1 | 1/1 | 0/1 |
| kalimba | Creator tags | 3 | — | 3/3 | 3/3 | 2/3 |
| mallet instrument | FSD50K | 45 | 1357 | 75.8% | 80.5% | 51.4% |
| mandolin | Creator tags | 2 | — | 2/2 | 2/2 | 0/2 |
| marimba | Creator tags | 9 | — | 5/9 | 5/9 | 4/9 |
| oboe | Acoustic controls | 10 | 20 | 83.3% | 83.3% | 46.2% |
| organ | Note crops | 32 | 470 | 64.7% | 75.4% | 0.0% |
| percussion | FSD50K | 193 | 1209 | 72.1% | 75.1% | 60.4% |
| piano | Note crops | 32 | 470 | 37.8% | 65.8% | 30.8% |
| saxophone | New creators | 2 | — | 1/2 | 1/2 | 1/2 |
| singing bowl | New creators | 1 | — | 1/1 | 1/1 | 1/1 |
| sitar | Creator tags | 1 | — | 0/1 | 0/1 | 0/1 |
| sound effect | Creator tags | 12 | — | 11/12 | 10/12 | 7/12 |
| steel drum | New creators | 1 | — | 0/1 | 0/1 | 0/1 |
| steel guitar | New creators | 1 | — | 0/1 | 0/1 | 0/1 |
| strings | FSD50K | 34 | 1368 | 75.9% | 73.7% | 56.6% |
| synthesizer | Note crops | 128 | 374 | 72.9% | 77.3% | 60.6% |
| tabla | FSD50K | 6 | 1396 | 100.0% | 100.0% | 66.7% |
| trumpet | FSD50K | 23 | 1379 | 90.5% | 90.5% | 81.0% |
| ukulele | New creators | 1 | — | 1/1 | 1/1 | 1/1 |
| vibraphone | Creator tags | 11 | — | 5/11 | 5/11 | 2/11 |
| violin / fiddle | New creators | 6 | — | 4/6 | 4/6 | 3/6 |
| voice | FSD50K additional | 229 | 964 | 57.2% | 59.9% | 82.6% |
| waterphone | Creator tags | 1 | — | 0/1 | 0/1 | 0/1 |
| whistle | Creator tags | 12 | — | 8/12 | 8/12 | 5/12 |

## Production (96)

| Tag | Test source | Positive | Negative | Before | Local | Astra |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 808 bass | New creators | 1 | — | 0/1 | 0/1 | 0/1 |
| acapella | Creator tags | 1 | — | 1/1 | 1/1 | 0/1 |
| acid synth | New creators | 3 | — | 0/3 | 0/3 | 0/3 |
| air horn | New creators | 2 | — | 0/2 | 0/2 | 2/2 |
| ambience | FSD50K additional | 235 | 958 | 67.5% | 69.4% | 61.8% |
| applause | FSD50K | 33 | 1354 | 79.0% | 79.0% | 95.5% |
| atmospheric pad | New creators | 13 | — | 6/13 | 6/13 | 4/13 |
| bass growl | New creators | 1 | — | 0/1 | 0/1 | 1/1 |
| beatbox | Creator tags | 1 | — | 0/1 | 0/1 | 1/1 |
| bird ambience | FSD50K additional | 54 | 1139 | 65.3% | 65.3% | 68.3% |
| bongo | Creator tags | 4 | — | 0/4 | 0/4 | 0/4 |
| brass synth | New creators | 1 | — | 0/1 | 0/1 | 0/1 |
| breakbeat | New creators | 7 | — | 4/7 | 4/7 | 2/7 |
| cat meow | FSD50K additional | 26 | 1146 | 88.1% | 88.1% | 92.0% |
| chimes | FSD50K additional | 24 | 1169 | 88.4% | 88.4% | 62.9% |
| chiptune synth | New creators | 5 | — | 0/5 | 0/5 | 2/5 |
| choir | Creator tags | 4 | — | 1/4 | 1/4 | 1/4 |
| chops | Creator tags | 8 | — | 1/8 | 1/8 | 1/8 |
| clap | Drum pack | 50 | 150 | 78.0% | 88.2% | 59.5% |
| clave | Creator tags | 2 | — | 1/2 | 1/2 | 0/2 |
| clock | FSD50K additional | 11 | 1179 | 80.0% | 80.0% | 90.0% |
| conga | Creator tags | 5 | — | 1/5 | 1/5 | 1/5 |
| cowbell | FSD50K | 22 | 1380 | 85.0% | 85.0% | 46.7% |
| crash cymbal | FSD50K | 19 | 1383 | 64.7% | 68.6% | 80.0% |
| crowd ambience | FSD50K | 45 | 1357 | 79.0% | 82.7% | 65.7% |
| cymbal | FSD50K | 62 | 1340 | 54.7% | 57.1% | 47.6% |
| door | FSD50K additional | 71 | 1122 | 74.1% | 74.1% | 43.0% |
| drum fill | Creator tags | 1 | — | 1/1 | 1/1 | 1/1 |
| drum loop | Creator tags | 10 | — | 5/10 | 5/10 | 6/10 |
| explosion | FSD50K | 25 | 1364 | 67.7% | 67.7% | 61.1% |
| female vocal | FSD50K | 7 | 1388 | 66.7% | 66.7% | 76.9% |
| filter sweep | Creator tags | 12 | — | 7/12 | 7/12 | 4/12 |
| finger snap | FSD50K | 29 | 1373 | 79.2% | 75.9% | 80.7% |
| fm synth | New creators | 5 | — | 2/5 | 2/5 | 0/5 |
| foghorn bass | Additional creator tags | 1 | — | 0/1 | 0/1 | 0/1 |
| footsteps | FSD50K additional | 26 | 1154 | 61.9% | 61.9% | 66.7% |
| glitch effect | Creator tags | 25 | — | 9/25 | 9/25 | 6/25 |
| gunshot | FSD50K | 14 | 1388 | 78.8% | 78.8% | 74.1% |
| hi-hat | Drum pack | 100 | 150 | 47.8% | 37.1% | 63.4% |
| impact | Creator tags | 14 | — | 13/14 | 13/14 | 2/14 |
| kick | Drum pack | 50 | 200 | 94.3% | 96.2% | 67.5% |
| knock | FSD50K additional | 31 | 1162 | 90.0% | 90.0% | 70.1% |
| laser | Creator tags | 12 | — | 5/12 | 5/12 | 5/12 |
| machine ambience | FSD50K additional | 99 | 1094 | 62.7% | 54.9% | 66.4% |
| male vocal | FSD50K additional | 10 | 1169 | 80.0% | 80.0% | 70.6% |
| percussion loop | New creators | 6 | — | 3/6 | 3/6 | 2/6 |
| phone ring | FSD50K | 15 | 1372 | 42.1% | 42.1% | 33.3% |
| pitched vocal | New creators | 1 | — | 0/1 | 0/1 | 1/1 |
| rain ambience | FSD50K | 45 | 1357 | 72.5% | 75.7% | 50.7% |
| record stop | Additional creator tags | 3 | — | 1/3 | 1/3 | 0/3 |
| reese bass | Creator tags | 4 | — | 3/4 | 3/4 | 1/4 |
| reverse cymbal | Creator tags | 2 | — | 2/2 | 2/2 | 0/2 |
| reverse effect | Creator tags | 14 | — | 0/14 | 0/14 | 2/14 |
| ride cymbal | New creators | 1 | — | 1/1 | 1/1 | 1/1 |
| rimshot | Acoustic controls | 5 | 15 | 66.7% | 66.7% | 0.0% |
| riser | Creator tags | 13 | — | 8/13 | 8/13 | 5/13 |
| shaker | FSD50K additional | 4 | 1124 | 85.7% | 85.7% | 40.0% |
| siren | FSD50K | 20 | 1382 | 74.3% | 74.3% | 75.7% |
| snare | Drum pack | 50 | 150 | 59.2% | 69.3% | 62.9% |
| snare roll | Acoustic controls | 5 | 15 | 100.0% | 100.0% | 100.0% |
| spoken phrase | FSD50K additional | 146 | 1047 | 34.2% | 34.2% | 79.5% |
| static noise | New creators | 7 | — | 4/7 | 4/7 | 3/7 |
| string synth | New creators | 1 | — | 0/1 | 0/1 | 0/1 |
| sub bass | Creator tags | 3 | — | 0/3 | 0/3 | 0/3 |
| sub drop | Creator tags | 12 | — | 0/12 | 0/12 | 0/12 |
| supersaw | New creators | 1 | — | 0/1 | 0/1 | 0/1 |
| synth arpeggio | New creators | 1 | — | 1/1 | 1/1 | 0/1 |
| synth bass | Note crops | 32 | 470 | 56.3% | 50.0% | 22.9% |
| synth chord | New creators | 4 | — | 1/4 | 1/4 | 2/4 |
| synth hit | Note crops | 64 | 246 | 78.4% | 78.4% | 62.4% |
| synth lead | New creators | 8 | — | 0/8 | 0/8 | 0/8 |
| synth pluck | Additional creator tags | 10 | — | 1/10 | 1/10 | 2/10 |
| tambourine | FSD50K | 15 | 1387 | 47.6% | 72.0% | 42.1% |
| thunder | FSD50K | 19 | 1381 | 48.4% | 48.4% | 91.4% |
| tom | Acoustic controls | 5 | 15 | 66.7% | 66.7% | 100.0% |
| top loop | New creators | 1 | — | 1/1 | 1/1 | 1/1 |
| train | FSD50K | 13 | 1383 | 80.0% | 80.0% | 69.6% |
| typing | FSD50K additional | 36 | 1157 | 94.4% | 94.4% | 89.6% |
| vinyl crackle | New creators | 1 | — | 1/1 | 1/1 | 1/1 |
| vinyl scratch | FSD50K | 30 | 1372 | 83.9% | 83.9% | 72.3% |
| vocal ad-lib | Creator tags | 1 | — | 0/1 | 0/1 | 1/1 |
| vocal chant | Creator tags | 6 | — | 4/6 | 4/6 | 2/6 |
| vocal chops | Creator tags | 10 | — | 8/10 | 8/10 | 6/10 |
| vocal hum | New creators | 5 | — | 0/5 | 0/5 | 1/5 |
| vocal laugh | FSD50K | 45 | 1357 | 72.5% | 68.5% | 81.3% |
| vocal phrase | New creators | 2 | — | 0/2 | 0/2 | 1/2 |
| vocal scream | FSD50K | 43 | 1359 | 77.1% | 81.1% | 80.0% |
| vocal shout | FSD50K | 72 | 1330 | 75.6% | 87.4% | 81.8% |
| vocal shush | New creators | 1 | — | 1/1 | 1/1 | 1/1 |
| vocal-like synth | New creators | 3 | — | 0/3 | 0/3 | 0/3 |
| vocoder vocal | New creators | 3 | — | 1/3 | 1/3 | 1/3 |
| water ambience | FSD50K | 45 | 1357 | 47.4% | 55.4% | 50.0% |
| whisper | FSD50K | 43 | 1359 | 66.7% | 79.5% | 92.5% |
| whoosh | FSD50K | 26 | 1376 | 68.2% | 68.2% | 56.2% |
| wind ambience | FSD50K | 45 | 1357 | 34.3% | 37.7% | 41.8% |
| wobble bass | New creators | 8 | — | 0/8 | 0/8 | 3/8 |

## Character (30)

| Tag | Test source | Positive | Negative | Before | Local | Astra |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| airy | New creators | 2 | — | 0/2 | 0/2 | 1/2 |
| bitcrushed | Creator tags | 4 | — | 0/4 | 0/4 | 2/4 |
| bright | Full notes | 59 | 323 | 60.6% | 60.6% | 49.5% |
| chorused | Creator tags | 12 | — | 1/12 | 1/12 | 0/12 |
| dark | Full notes | 55 | 327 | 50.5% | 50.5% | 36.8% |
| distorted | Full notes | 94 | 288 | 0.0% | 0.0% | 32.3% |
| downlifter (falling) | Creator tags | 12 | — | 3/12 | 3/12 | 0/12 |
| dry | Creator tags | 12 | — | 0/12 | 0/12 | 3/12 |
| filtered | Creator tags | 12 | — | 0/12 | 0/12 | 7/12 |
| flanged | Creator tags | 12 | — | 0/12 | 0/12 | 2/12 |
| glassy | Creator tags | 1 | — | 0/1 | 0/1 | 0/1 |
| gliding | Creator tags | 12 | — | 0/12 | 0/12 | 4/12 |
| gritty | Additional creator tags | 10 | — | 0/10 | 0/10 | 4/10 |
| hollow | New creators | 3 | — | 0/3 | 0/3 | 1/3 |
| metallic | Creator tags | 13 | — | 7/13 | 7/13 | 11/13 |
| nasal | New creators | 1 | — | 0/1 | 0/1 | 0/1 |
| one shot (plucked) | Acoustic controls | 16 | 24 | 0.0% | 0.0% | 89.7% |
| percussive | Full notes | 23 | 359 | 87.8% | 87.8% | 54.1% |
| pulsing | New creators | 5 | — | 0/5 | 0/5 | 3/5 |
| rhythmic | Creator tags | 8 | — | 6/8 | 6/8 | 7/8 |
| rolling | Acoustic controls | 5 | 15 | 0.0% | 0.0% | 100.0% |
| smooth | New creators | 2 | — | 0/2 | 0/2 | 0/2 |
| staccato | Acoustic controls | 8 | 16 | 40.0% | 40.0% | 93.3% |
| sustained | Acoustic controls | 16 | 8 | 89.7% | 89.7% | 100.0% |
| swelling | New creators | 5 | — | 4/5 | 4/5 | 4/5 |
| syncopated | Creator tags | 1 | — | 0/1 | 0/1 | 0/1 |
| warm | New creators | 1 | — | 0/1 | 0/1 | 1/1 |
| wet (reverberant) | Full notes | 122 | 260 | 88.9% | 88.9% | 34.3% |
| wobbling | New creators | 11 | — | 1/11 | 1/11 | 5/11 |
| woody | Additional creator tags | 7 | — | 4/7 | 4/7 | 2/7 |
