#!/bin/sh
# Runs each query in a file (one per line, no parameters) through the Blood
# driver (read-only) and through sqlite3 (run it on a copy), and diffs the outputs.
# Usage: compare.sh DB QUERIES_FILE
set -u
db=$1; queries=$2
T=${T:-/private/var/folders/yw/tls629p17pdd87c0lvsbjlp80000gn/T/opencode/bsqlite-spike}
BSQ=${BSQ:-$T/bsq}
script=$(mktemp "$T/cmp.XXXXXX")
echo "open ro $db" > "$script"
fails=0; n=0
while IFS= read -r q; do
  [ -z "$q" ] && continue
  n=$((n + 1))
  printf ';;\nquery\n%s\n' "$q" >> "$script"
done < "$queries"
"$BSQ" "$script" | grep -v '^cols: ' > "$script.blood"
: > "$script.sqlite"
while IFS= read -r q; do
  [ -z "$q" ] && continue
  sqlite3 -nullvalue NULL "$db" "$q" >> "$script.sqlite" 2>&1
done < "$queries"
if diff -u "$script.sqlite" "$script.blood" > "$script.diff"; then
  echo "compare: $n queries, outputs identical ($(wc -l < "$script.blood" | tr -d ' ') lines)"
else
  echo "compare: $n queries, DIFFERENCES:"; cat "$script.diff"; fails=1
fi
rm -f "$script" "$script.blood" "$script.sqlite" "$script.diff"
exit $fails
