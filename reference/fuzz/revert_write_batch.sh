#!/bin/bash
# Usage: revert_write_batch.sh <dir> <count> <seed> <workers>
# The scenarios of revert_write_fuzz.py, the answers of the Python reference (revert_write_ref.py) and those of the pure functions of revert.mjs, compared. The result is in
# <dir>/revert-write-result.txt. A different program can be compared with REVERT_MJS=<path to a copy of revert.mjs>.
set -e
DIR=$1; COUNT=$2; SEED=$3; W=$4
HERE=$(cd "$(dirname "$0")" && pwd)
python3 "$HERE/revert_write_fuzz.py" "$DIR" "$COUNT" "$SEED"
STEP=$(( (COUNT + W - 1) / W ))
for ((w=0; w<W; w++)); do
  python3 "$HERE/revert_write_ref_run.py" "$DIR" $((w*STEP)) $(((w+1)*STEP)) "$DIR/revert-write-$w.json" &
done
wait
node "$HERE/revert_write_compare.mjs" "$DIR" "$DIR"/revert-write-[0-9]*.json > "$DIR/revert-write-result.txt" 2>&1 || true
touch "$DIR/revert-write-done"
cat "$DIR/revert-write-result.txt"
