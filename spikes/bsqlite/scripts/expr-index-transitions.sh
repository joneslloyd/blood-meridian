#!/bin/sh
# Runs upstream's own resource lifecycle UPDATEs (retire, promoteLive) from
# Blood against a bookkeeping DB, moving rows between NULL and non-NULL
# next_attempt_at under the resources_due expression index, then checks the
# file with stock sqlite3 and upstream's due query (bookkeeping-schema.test.ts).
# Usage: expr-index-transitions.sh DB BSQ   (run on a temp copy)
set -eu
db=$1; bsq=$2
now=1800000000000; grace=660000
dir=$(mktemp -d "${TMPDIR:-/tmp}/expr-ix.XXXXXX")
rows=$(sqlite3 -separator ' ' "$db" "SELECT key, generation, row_version, state FROM resources WHERE state='live' ORDER BY key LIMIT 3")
[ "$(printf '%s\n' "$rows" | wc -l | tr -d ' ')" = 3 ] || { echo "need 3 live resources"; exit 1; }
retire="UPDATE resources SET state='retired',updated_at=?,next_attempt_at=?,row_version=row_version+1
        WHERE key=? AND generation=? AND row_version=? AND state=?"
live="UPDATE resources SET state='live',updated_at=?,next_attempt_at=NULL,last_error=NULL,
    row_version=row_version+1 WHERE key=? AND generation=? AND row_version=? AND state=?"
set -- $(printf '%s\n' "$rows" | tr '\n' ' ')
k1=$1 g1=$2 r1=$3 s1=$4 k2=$5 g2=$6 r2=$7 s2=$8 k3=$9 g3=${10} r3=${11} s3=${12}
{
  echo "open rw $db"
  printf ';;\nexec\nBEGIN IMMEDIATE\n'
  printf ';;\nexec\n%s\n--params\ni:%s\ni:%s\nt:%s\nt:%s\ni:%s\nt:%s\n' "$retire" $now $((now + grace)) "$k1" "$g1" "$r1" "$s1"
  printf ';;\nexec\n%s\n--params\ni:%s\nn\nt:%s\nt:%s\ni:%s\nt:%s\n' "$retire" $now "$k2" "$g2" "$r2" "$s2"
  printf ';;\nexec\n%s\n--params\ni:%s\ni:%s\nt:%s\nt:%s\ni:%s\nt:%s\n' "$retire" $now $now "$k3" "$g3" "$r3" "$s3"
  printf ';;\nexec\n%s\n--params\ni:%s\nt:%s\nt:%s\ni:%s\nt:retired\n' "$live" $((now + 1)) "$k3" "$g3" $((r3 + 1))
  printf ';;\nexec\nCOMMIT\n'
  printf ';;\nquery\nPRAGMA integrity_check\n'
  printf ";;\nquery\nSELECT key FROM resources WHERE state='retired' AND coalesce(next_attempt_at,0)<=? ORDER BY coalesce(next_attempt_at,0), key\n--params\ni:%s\n" $((now + grace))
} > "$dir/script"
blood_out=$("$bsq" "$dir/script" | grep -v -e '^cols: ' -e '^ok changes=')
due="SELECT key FROM resources INDEXED BY resources_due WHERE state='retired' AND coalesce(next_attempt_at,0)<=$((now + grace)) ORDER BY coalesce(next_attempt_at,0), key"
stock_ic=$(sqlite3 "$db" "PRAGMA integrity_check")
stock_due=$(sqlite3 "$db" "$due")
plan=$(sqlite3 "$db" "EXPLAIN QUERY PLAN SELECT key FROM resources WHERE state='retired' AND coalesce(next_attempt_at,0)<=10")
k3_row=$(sqlite3 "$db" "SELECT state, coalesce(next_attempt_at,'NULL') FROM resources WHERE key='$k3'")
rm -rf "$dir"
expected=$(printf '%s\n%s' "$k2" "$k1")
echo "blood: $(printf '%s' "$blood_out" | tr '\n' ' ')"
echo "stock integrity_check: $stock_ic"
echo "stock due via resources_due: $(printf '%s' "$stock_due" | tr '\n' ' ')"
echo "plan: $(printf '%s' "$plan" | tail -1)"
echo "k3 after promoteLive: $k3_row"
[ "$stock_ic" = ok ] && [ "$stock_due" = "$expected" ] && [ "$blood_out" = "$(printf 'ok\n%s' "$expected")" ] &&
  [ "$k3_row" = "live|NULL" ] && printf '%s' "$plan" | grep -q 'INDEX resources_due' && echo "expr-index transitions: ok"
