#!/bin/bash
# Usage: revert_batch.sh <dir> <count> <seed> <workers>
# The scenarios of audit_fuzz.py, the revert plan of the Python reference (revert_ref.py, with its own tree building) and `revert-plan` of the library, compared.
set -e
DIR=$1; COUNT=$2; SEED=$3; W=$4
HERE=$(cd "$(dirname "$0")" && pwd)
python3 "$HERE/audit_fuzz.py" "$DIR" "$COUNT" "$SEED"
STEP=$(( (COUNT + W - 1) / W ))
for ((w=0; w<W; w++)); do
  python3 "$HERE/revert_ref_run.py" "$DIR" $((w*STEP)) $(((w+1)*STEP)) "$DIR/revert-$w.json" &
done
wait
node "$HERE/revert_compare.mjs" "$DIR" "$DIR"/revert-*.json > "$DIR/revert-result.txt" 2>&1 || true
touch "$DIR/revert-done"
