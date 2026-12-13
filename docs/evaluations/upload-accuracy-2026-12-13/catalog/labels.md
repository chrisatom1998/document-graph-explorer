# All sound tags

The app offers 172 distinct sound tags after merging aliases. The 44 in the first experiment were a subset. This index covers the full picker, including search-only choices.

Each row shows one test reference. We prefer recorded examples with both positive and negative labels, then recorded examples with positive tags only, then generated examples. Within each type we use the source with the most positive examples. We choose the row without looking at predictions. [All counts by source](tags.csv) and [reference coverage](coverage.csv) include every other source.

Percentages are per-label F1. Fractions show listed tags recovered on positive-only evidence. The denominator in a fraction is the number of known examples. A missing label in a creator’s tags gives no evidence of absence. Generated controls have known properties but cannot show performance on uploaded recordings. The Groups column counts distinct uploaders, performers, instruments or source collections among positives. For example, ten notes on one banjo count as one group.

Before and Local use the original and revised local classifiers. Astra uses the direct 172-tag prompt. This table describes testing. The [selection protocol](../../../../scripts/upload-tags/catalog.md) determines which tags can replace local estimates after consent.

## How often the local model scored higher

Each label counts once in its row. The higher support subset requires at least five positives, five negatives and five positive source groups in the reference shown below. A different source for the same label may also qualify. Ties use unrounded values. These counts describe the chosen examples and do not weight labels by how often people upload them.

| Measure | Labels | Local above before | Tied | Below | Local above Astra | Tied | Below |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| F1, recorded positives and negatives | 120 | 28 | 82 | 10 | 61 | 9 | 50 |
| F1, higher support subset | 68 | 22 | 37 | 9 | 43 | 0 | 25 |
| Recall, creator positives only | 52 | 0 | 51 | 1 | 15 | 18 | 19 |

## Sound sources (46)

| Tag | Test source | Positive | Groups | Negative | Before | Local | Astra |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| accordion | FSD50K | 20 | 11 | 1382 | 83.7% | 83.7% | 75.0% |
| animal sound | FSD50K additional | 178 | 139 | 1015 | 70.6% | 73.2% | 85.2% |
| banjo | Plucked strings and lamellophones | 10 | 1 | 15 | 0.0% | 0.0% | 57.1% |
| bass guitar | FSD50K | 42 | 30 | 1360 | 62.0% | 59.5% | 63.3% |
| bassoon | Instrument solos | 3 | 1 | 1 | 80.0% | 80.0% | 100.0% |
| bell | FSD50K additional | 75 | 69 | 1118 | 70.8% | 74.4% | 85.4% |
| brass (horn) | Note crops | 32 | 5 | 214 | 0.0% | 0.0% | 47.1% |
| breath | FSD50K | 45 | 37 | 1357 | 45.6% | 42.6% | 41.6% |
| cello | Acoustic controls | 24 | 1 | 16 | 64.9% | 71.8% | 48.5% |
| clarinet | Acoustic controls | 10 | 1 | 30 | 63.2% | 63.2% | 87.0% |
| double bass | Acoustic controls | 16 | 1 | 24 | 40.0% | 40.0% | 60.0% |
| drums | FSD50K | 100 | 63 | 1302 | 59.0% | 69.4% | 89.2% |
| electric piano | Note crops | 32 | 6 | 470 | 46.7% | 46.7% | 5.0% |
| environmental sound | FSD50K | 102 | 79 | 1300 | 70.4% | 72.0% | 36.9% |
| flute | Note crops | 64 | 2 | 438 | 63.2% | 65.3% | 38.2% |
| foley | FSD50K additional | 300 | 208 | 893 | 77.2% | 69.9% | 61.8% |
| glockenspiel | FSD50K | 33 | 18 | 1369 | 61.2% | 61.2% | 42.9% |
| gong | FSD50K | 38 | 26 | 1364 | 80.6% | 76.1% | 44.9% |
| guitar | FSD50K | 130 | 89 | 1272 | 79.4% | 86.0% | 70.1% |
| harmonica | FSD50K | 34 | 23 | 1368 | 85.3% | 85.3% | 85.7% |
| harp | FSD50K | 26 | 19 | 1376 | 62.5% | 70.4% | 55.6% |
| jaw harp | Plucked strings and lamellophones | 10 | 2 | 10 | 18.2% | 18.2% | 66.7% |
| kalimba | Steelpan, bowls and air horns | 10 | 1 | 10 | 100.0% | 100.0% | 0.0% |
| mallet instrument | FSD50K | 45 | 26 | 1357 | 75.8% | 80.5% | 51.4% |
| mandolin | Instrument solos | 1 | 1 | 2 | 100.0% | 100.0% | 0.0% |
| marimba | Instrument solos | 1 | 1 | 4 | 66.7% | 66.7% | 100.0% |
| oboe | Acoustic controls | 10 | 1 | 20 | 83.3% | 83.3% | 46.2% |
| organ | Note crops | 32 | 6 | 470 | 64.7% | 75.4% | 0.0% |
| percussion | FSD50K | 193 | 117 | 1209 | 72.1% | 75.1% | 60.4% |
| piano | Note crops | 32 | 1 | 470 | 37.8% | 65.8% | 30.8% |
| saxophone | Saxophones and whistling | 10 | 1 | 10 | 73.7% | 73.7% | 69.6% |
| singing bowl | Steelpan, bowls and air horns | 5 | 1 | 4 | 100.0% | 100.0% | 83.3% |
| sitar | Instrument solos | 1 | 1 | 3 | 0.0% | 0.0% | 0.0% |
| sound effect | Creator tags | 12 | 7 | — | 11/12 | 10/12 | 7/12 |
| steel drum | Steelpan, bowls and air horns | 10 | 1 | 10 | 0.0% | 0.0% | 0.0% |
| steel guitar | Instrument solos | 3 | 1 | 1 | 0.0% | 0.0% | 50.0% |
| strings | FSD50K | 34 | 20 | 1368 | 75.9% | 73.7% | 56.6% |
| synthesizer | Note crops | 128 | 10 | 374 | 72.9% | 77.3% | 60.6% |
| tabla | FSD50K | 6 | 6 | 1396 | 100.0% | 100.0% | 66.7% |
| trumpet | FSD50K | 23 | 14 | 1379 | 90.5% | 90.5% | 81.0% |
| ukulele | Plucked strings and lamellophones | 10 | 2 | 15 | 46.2% | 46.2% | 66.7% |
| vibraphone | Instrument solos | 2 | 1 | 3 | 66.7% | 66.7% | 100.0% |
| violin / fiddle | Melody excerpts | 9 | 1 | 9 | 100.0% | 100.0% | 94.1% |
| voice | FSD50K additional | 229 | 167 | 964 | 57.2% | 59.9% | 82.6% |
| waterphone | Instrument solos | 2 | 1 | 3 | 0.0% | 0.0% | 66.7% |
| whistle | Saxophones and whistling | 10 | 10 | 10 | 82.4% | 82.4% | 100.0% |

## Production (96)

| Tag | Test source | Positive | Groups | Negative | Before | Local | Astra |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 808 bass | New creators | 1 | 1 | — | 0/1 | 0/1 | 0/1 |
| acapella | Voice and instrument comparisons | 8 | 5 | 8 | 88.9% | 88.9% | 100.0% |
| acid synth | New creators | 3 | 3 | — | 0/3 | 0/3 | 0/3 |
| air horn | Steelpan, bowls and air horns | 2 | 1 | 4 | 100.0% | 100.0% | 100.0% |
| ambience | FSD50K additional | 235 | 181 | 958 | 67.5% | 69.4% | 61.8% |
| applause | FSD50K | 33 | 27 | 1354 | 79.0% | 79.0% | 95.5% |
| atmospheric pad | New creators | 13 | 13 | — | 6/13 | 6/13 | 4/13 |
| bass growl | New creators | 1 | 1 | — | 0/1 | 0/1 | 1/1 |
| beatbox | Choir and solo voice | 20 | 9 | 4 | 91.9% | 91.9% | 100.0% |
| bird ambience | FSD50K additional | 54 | 44 | 1139 | 65.3% | 65.3% | 68.3% |
| bongo | Cymbals and hand drums | 9 | 1 | 9 | 0.0% | 0.0% | 0.0% |
| brass synth | New creators | 1 | 1 | — | 0/1 | 0/1 | 0/1 |
| breakbeat | New creators | 7 | 4 | — | 4/7 | 4/7 | 2/7 |
| cat meow | FSD50K additional | 26 | 25 | 1146 | 88.1% | 88.1% | 92.0% |
| chimes | FSD50K additional | 24 | 20 | 1169 | 88.4% | 88.4% | 62.9% |
| chiptune synth | New creators | 5 | 3 | — | 0/5 | 0/5 | 2/5 |
| choir | Choir and solo voice | 4 | 1 | 12 | 66.7% | 66.7% | 100.0% |
| chops | Creator tags | 8 | 6 | — | 1/8 | 1/8 | 1/8 |
| clap | Drum pack | 50 | 1 | 150 | 78.0% | 88.2% | 59.5% |
| clave | Conga and clave | 10 | 1 | 15 | 100.0% | 100.0% | 0.0% |
| clock | FSD50K additional | 11 | 11 | 1179 | 80.0% | 80.0% | 90.0% |
| conga | Conga and clave | 12 | 1 | 13 | 100.0% | 100.0% | 100.0% |
| cowbell | FSD50K | 22 | 16 | 1380 | 85.0% | 85.0% | 46.7% |
| crash cymbal | FSD50K | 19 | 16 | 1383 | 64.7% | 68.6% | 80.0% |
| crowd ambience | FSD50K | 45 | 37 | 1357 | 79.0% | 82.7% | 65.7% |
| cymbal | FSD50K | 62 | 44 | 1340 | 54.7% | 57.1% | 47.6% |
| door | FSD50K additional | 71 | 64 | 1122 | 74.1% | 74.1% | 43.0% |
| drum fill | Creator tags | 1 | 1 | — | 1/1 | 1/1 | 1/1 |
| drum loop | Producer recordings | 9 | 1 | 11 | 100.0% | 100.0% | 100.0% |
| explosion | FSD50K | 25 | 23 | 1364 | 67.7% | 67.7% | 61.1% |
| female vocal | FSD50K | 7 | 7 | 1388 | 66.7% | 66.7% | 76.9% |
| filter sweep | Creator tags | 12 | 9 | — | 7/12 | 7/12 | 4/12 |
| finger snap | FSD50K | 29 | 28 | 1373 | 79.2% | 75.9% | 80.7% |
| fm synth | Producer recordings | 2 | 1 | 2 | 50.0% | 50.0% | 66.7% |
| foghorn bass | Additional creator tags | 1 | 1 | — | 0/1 | 0/1 | 0/1 |
| footsteps | FSD50K additional | 26 | 24 | 1154 | 61.9% | 61.9% | 66.7% |
| glitch effect | Creator tags | 25 | 10 | — | 9/25 | 9/25 | 6/25 |
| gunshot | FSD50K | 14 | 11 | 1388 | 78.8% | 78.8% | 74.1% |
| hi-hat | Drum pack | 100 | 1 | 150 | 47.8% | 37.1% | 63.4% |
| impact | Creator tags | 14 | 12 | — | 13/14 | 13/14 | 2/14 |
| kick | Drum pack | 50 | 1 | 200 | 94.3% | 96.2% | 67.5% |
| knock | FSD50K additional | 31 | 31 | 1162 | 90.0% | 90.0% | 70.1% |
| laser | Producer recordings | 7 | 1 | 7 | 25.0% | 25.0% | 22.2% |
| machine ambience | FSD50K additional | 99 | 81 | 1094 | 62.7% | 54.9% | 66.4% |
| male vocal | FSD50K additional | 10 | 9 | 1169 | 80.0% | 80.0% | 70.6% |
| percussion loop | New creators | 6 | 6 | — | 3/6 | 3/6 | 2/6 |
| phone ring | FSD50K | 15 | 9 | 1372 | 42.1% | 42.1% | 33.3% |
| pitched vocal | New creators | 1 | 1 | — | 0/1 | 0/1 | 1/1 |
| rain ambience | FSD50K | 45 | 37 | 1357 | 72.5% | 77.9% | 50.7% |
| record stop | Additional creator tags | 3 | 2 | — | 1/3 | 1/3 | 0/3 |
| reese bass | Creator tags | 4 | 2 | — | 3/4 | 3/4 | 1/4 |
| reverse cymbal | Creator tags | 2 | 2 | — | 2/2 | 2/2 | 0/2 |
| reverse effect | Creator tags | 14 | 9 | — | 0/14 | 0/14 | 2/14 |
| ride cymbal | Cymbals and hand drums | 9 | 1 | 9 | 87.5% | 87.5% | 42.9% |
| rimshot | Acoustic controls | 5 | 1 | 15 | 66.7% | 66.7% | 0.0% |
| riser | Creator tags | 13 | 8 | — | 8/13 | 8/13 | 5/13 |
| shaker | FSD50K additional | 4 | 4 | 1124 | 85.7% | 85.7% | 40.0% |
| siren | FSD50K | 20 | 18 | 1382 | 74.3% | 74.3% | 75.7% |
| snare | Drum pack | 50 | 1 | 150 | 59.2% | 69.3% | 62.9% |
| snare roll | Acoustic controls | 5 | 1 | 15 | 100.0% | 100.0% | 100.0% |
| spoken phrase | FSD50K additional | 146 | 107 | 1047 | 34.2% | 34.2% | 79.5% |
| static noise | Vinyl and radio noise | 2 | 2 | 4 | 66.7% | 66.7% | 100.0% |
| string synth | New creators | 1 | 1 | — | 0/1 | 0/1 | 0/1 |
| sub bass | Creator tags | 3 | 1 | — | 0/3 | 0/3 | 0/3 |
| sub drop | Creator tags | 12 | 1 | — | 0/12 | 0/12 | 0/12 |
| supersaw | New creators | 1 | 1 | — | 0/1 | 0/1 | 0/1 |
| synth arpeggio | New creators | 1 | 1 | — | 1/1 | 1/1 | 0/1 |
| synth bass | Note crops | 32 | 7 | 470 | 56.3% | 50.0% | 22.9% |
| synth chord | New creators | 4 | 4 | — | 1/4 | 1/4 | 2/4 |
| synth hit | Note crops | 64 | 8 | 246 | 78.4% | 78.4% | 62.4% |
| synth lead | Producer recordings | 2 | 1 | 2 | 0.0% | 0.0% | 66.7% |
| synth pluck | Additional creator tags | 10 | 10 | — | 1/10 | 1/10 | 2/10 |
| tambourine | FSD50K | 15 | 12 | 1387 | 47.6% | 72.0% | 42.1% |
| thunder | FSD50K | 19 | 15 | 1381 | 48.4% | 48.4% | 91.4% |
| tom | Acoustic controls | 5 | 1 | 15 | 66.7% | 66.7% | 100.0% |
| top loop | New creators | 1 | 1 | — | 1/1 | 1/1 | 1/1 |
| train | FSD50K | 13 | 13 | 1383 | 80.0% | 80.0% | 69.6% |
| typing | FSD50K additional | 36 | 32 | 1157 | 94.4% | 94.4% | 89.6% |
| vinyl crackle | Vinyl and radio noise | 3 | 1 | 7 | 100.0% | 100.0% | 75.0% |
| vinyl scratch | FSD50K | 30 | 17 | 1372 | 83.9% | 83.9% | 72.3% |
| vocal ad-lib | Creator tags | 1 | 1 | — | 0/1 | 0/1 | 1/1 |
| vocal chant | Choir and solo voice | 1 | 1 | 12 | 100.0% | 100.0% | 100.0% |
| vocal chops | Creator tags | 10 | 1 | — | 8/10 | 8/10 | 6/10 |
| vocal hum | Choir and solo voice | 1 | 1 | 4 | 100.0% | 100.0% | 100.0% |
| vocal laugh | FSD50K | 45 | 42 | 1357 | 72.5% | 68.5% | 81.3% |
| vocal phrase | Voice and instrument comparisons | 8 | 5 | 8 | 93.3% | 93.3% | 88.9% |
| vocal scream | FSD50K | 43 | 37 | 1359 | 77.1% | 81.1% | 80.0% |
| vocal shout | FSD50K | 72 | 60 | 1330 | 75.6% | 87.4% | 81.8% |
| vocal shush | Voice and instrument comparisons | 3 | 1 | 3 | 0.0% | 0.0% | 100.0% |
| vocal-like synth | New creators | 3 | 1 | — | 0/3 | 0/3 | 0/3 |
| vocoder vocal | New creators | 3 | 2 | — | 1/3 | 1/3 | 1/3 |
| water ambience | FSD50K | 45 | 37 | 1357 | 47.4% | 55.4% | 50.0% |
| whisper | FSD50K | 43 | 37 | 1359 | 66.7% | 79.5% | 92.5% |
| whoosh | FSD50K | 26 | 21 | 1376 | 68.2% | 68.2% | 56.2% |
| wind ambience | FSD50K | 45 | 35 | 1357 | 34.3% | 37.7% | 41.8% |
| wobble bass | New creators | 8 | 5 | — | 0/8 | 0/8 | 3/8 |

## Character (30)

| Tag | Test source | Positive | Groups | Negative | Before | Local | Astra |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| airy | New creators | 2 | 1 | — | 0/2 | 0/2 | 1/2 |
| bitcrushed | Creator tags | 4 | 4 | — | 0/4 | 0/4 | 2/4 |
| bright | Full notes | 59 | 18 | 323 | 60.6% | 60.6% | 49.5% |
| chorused | Guitar effects | 5 | 3 | 5 | 0.0% | 0.0% | 88.9% |
| dark | Full notes | 55 | 13 | 327 | 50.5% | 50.5% | 36.8% |
| distorted | Full notes | 94 | 11 | 288 | 0.0% | 0.0% | 32.3% |
| downlifter (falling) | Creator tags | 12 | 9 | — | 3/12 | 3/12 | 0/12 |
| dry | Guitar effects | 1 | 1 | 1 | 0.0% | 0.0% | 66.7% |
| filtered | Creator tags | 12 | 6 | — | 0/12 | 0/12 | 7/12 |
| flanged | Guitar effects | 4 | 2 | 4 | 0.0% | 0.0% | 85.7% |
| glassy | Creator tags | 1 | 1 | — | 0/1 | 0/1 | 0/1 |
| gliding | Creator tags | 12 | 11 | — | 0/12 | 0/12 | 4/12 |
| gritty | Additional creator tags | 10 | 10 | — | 0/10 | 0/10 | 4/10 |
| hollow | New creators | 3 | 2 | — | 0/3 | 0/3 | 1/3 |
| metallic | Creator tags | 13 | 10 | — | 7/13 | 7/13 | 11/13 |
| nasal | New creators | 1 | 1 | — | 0/1 | 0/1 | 0/1 |
| one shot (plucked) | Acoustic controls | 16 | 2 | 24 | 0.0% | 0.0% | 89.7% |
| percussive | Full notes | 23 | 13 | 359 | 87.8% | 87.8% | 54.1% |
| pulsing | New creators | 5 | 3 | — | 0/5 | 0/5 | 3/5 |
| rhythmic | Creator tags | 8 | 5 | — | 6/8 | 6/8 | 7/8 |
| rolling | Acoustic controls | 5 | 1 | 15 | 0.0% | 0.0% | 100.0% |
| smooth | New creators | 2 | 2 | — | 0/2 | 0/2 | 0/2 |
| staccato | Acoustic controls | 8 | 1 | 16 | 40.0% | 40.0% | 93.3% |
| sustained | Acoustic controls | 16 | 2 | 8 | 89.7% | 89.7% | 100.0% |
| swelling | New creators | 5 | 4 | — | 4/5 | 4/5 | 4/5 |
| syncopated | Creator tags | 1 | 1 | — | 0/1 | 0/1 | 0/1 |
| warm | New creators | 1 | 1 | — | 0/1 | 0/1 | 1/1 |
| wet (reverberant) | Full notes | 122 | 16 | 260 | 88.9% | 88.9% | 34.3% |
| wobbling | New creators | 11 | 8 | — | 1/11 | 1/11 | 5/11 |
| woody | Additional creator tags | 7 | 5 | — | 4/7 | 4/7 | 2/7 |
