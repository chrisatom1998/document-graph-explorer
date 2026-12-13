#!/usr/bin/env bash
# Run from the repository root with the same absolute work directory on both revisions.
# Usage: bash scripts/upload-tags/replay.sh WORK SET RUN [--decide-only] [--policy FILE] [--learned FILE]
set -euo pipefail
work=${1:?work directory}
name=${2:?set name}
run=${3:?run name}
shift 3
folder="$work/$name"
input="$folder/$name.json"
tags=$(python3 -c "import json,sys; print(','.join(json.load(open(sys.argv[1]))['tags']))" "$input")
modes=(full fast reliable-only)
if [[ $name == tune || $name == eval ]]; then modes+=(with-names); fi
for mode in "${modes[@]}"; do
  flags=()
  base="$folder/$run"
  if [[ $mode == full ]]; then
    flags+=(--decisions "$base-labels.json")
  else
    base="$base-$mode"
    flags+=(--decide-only "--$mode")
  fi
  node_modules/.bin/vite-node scripts/eval-tag.ts --set "$input" --audio-dir "$work/audio" \
    --cache "$work/cache" --tag "$tags" --threads 1 --no-sweep --with-fast \
    --out "$base.json" "${flags[@]}" "$@" >"$base.log"
  python3 - "$base.json" <<'PY'
import json, sys
report = json.load(open(sys.argv[1]))
if not report['complete'] or not report['clips']:
    raise SystemExit('Unscored clips, inspect ' + sys.argv[1] + ' and rerun')
print(sys.argv[1], report['clips'], 'clips')
PY
done
