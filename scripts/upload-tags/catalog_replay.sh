#!/usr/bin/env bash
# Usage: bash scripts/upload-tags/catalog_replay.sh WORK BASELINE_CHECKOUT DATASET [WORKERS]
# Run in the release checkout. Keep both checkouts on the same pinned encoder pack.
set -euo pipefail
w=$(realpath "${1:?work directory}")
baseline=$(realpath "${2:?baseline checkout}")
cohort=${3:?source-split}
workers=${4:-1}
[[ ( "$cohort" =~ ^(synthetic|extra|freesound)-(dev|test)$ || "$cohort" =~ ^(orchestra|rare|short|media|voices|keys|melodies|winds|strings|percussion|solos|hits|ensemble|pedals|producer)-test$ ) && "$workers" =~ ^[1-9][0-9]*$ ]] || exit 2
base="$w/catalog-${cohort%-*}"
input="$base/${cohort#*-}.json"
folder="$w/catalog-replay/$cohort"
mkdir -p "$folder"
# A distinct input basename keeps the cache namespaces separate across sources.
cp "$input" "$folder/$cohort.json"
input="$folder/$cohort.json"
tags=$(python3 - "$w/catalog.json" <<'PY'
import json, sys
print(','.join(x['label'] for x in json.load(open(sys.argv[1]))['labels'] if not x['signal']))
PY
)
common=(--set "$input" --audio-dir "$base/audio" --audio-ext .flac --cache "$w/cache" --threads 1 --tag "$tags" --no-sweep --with-fast)
# The stock evaluator skips clips with no reference for its requested targets.
# Some creator annotations describe timbre only. Keep the full file list in
# both evaluators without inventing a positive or negative classifier label.
# Use a temporary entry point next to each original so the two revisions
# still import their own detector code, thresholds and model files.
old=$(mktemp "$baseline/scripts/eval-catalog-XXXXXXXX.ts")
new=$(mktemp "$PWD/scripts/eval-catalog-XXXXXXXX.ts")
trap 'rm -f -- "$old" "$new"' EXIT
python3 - "$old" "$new" <<'PYCODE'
from pathlib import Path
import sys

selector = "let clips = set.clips.filter(c => Object.keys(c.labels).length);"
for path in map(Path, sys.argv[1:]):
    source = path.with_name('eval-tag.ts').read_text()
    if source.count(selector) != 1:
        raise SystemExit("Unrecognized eval-tag.ts clip selector")
    path.write_text(source.replace(selector, 'let clips = set.clips;')
                    .replace('set.clips.length - clips.length', 'clips.filter(c => !Object.keys(c.labels).length).length')
                    .replace(' labelled clips (', ' clips ('))
PYCODE
if (( workers > 1 )); then
  pids=()
  for ((i=0;i<workers;i++)); do
    (cd "$baseline"; node_modules/.bin/vite-node "$old" "${common[@]}" --shard "$i/$workers" --score-only) >"$folder/$i.log" 2>&1 &
    pids+=($!)
  done
  for pid in "${pids[@]}"; do wait "$pid" || { echo 'Retrying incomplete shard in the combined run' >&2; }; done
fi
for run in before release; do
  (
    flags=()
    if [[ "$run" == before ]]; then cd "$baseline"; cli=$old; else cli=$new; flags=(--decide-only); fi
    node_modules/.bin/vite-node "$cli" "${common[@]}" "${flags[@]}" \
      --out "$folder/$run.json" --decisions "$folder/$run-labels.json" > "$folder/$run.log"
  )
done
# Timbre uses the same code in both builds. Refuse a comparison if it has drifted.
for src in src/audio/{timbre,timbreDescriptions}.ts; do cmp "$src" "$baseline/$src"; done
timbre="$folder/timbre-$$.json"
node_modules/.bin/vite-node --script scripts/upload-tags/catalog-timbre.mjs "$input" "$base/audio" .flac "$timbre"
if [[ -e "$folder/timbre.json" ]]; then cmp "$timbre" "$folder/timbre.json"; fi
mv "$timbre" "$folder/timbre.json"
