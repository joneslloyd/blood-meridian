#!/bin/sh
# Proves incremental SSE, non-blocking /ping, and two concurrent streams against a running
# process_sse on $PORT (default 47801). Each output line is prefixed with ms since start.
PORT=${PORT:-47801}
BASE="http://127.0.0.1:$PORT"
T0=$(perl -MTime::HiRes=time -e 'printf "%d", time*1000')
stamp() { perl -MTime::HiRes=time -ne 'BEGIN{$|=1} printf "%6d ms [%s] %s", time*1000-'"$T0"', "'"$1"'", $_'; }

curl -sN -X POST --data '{"turn":"A"}' "$BASE/turn" | grep --line-buffered '^data:' | stamp A &
A=$!
curl -sN -X POST --data '{"turn":"B"}' "$BASE/turn" | grep --line-buffered '^data:' | stamp B &
B=$!
for i in 1 2 3 4; do
  sleep 0.45
  curl -s -o /dev/null -w "ping %{http_code} in %{time_total}s\n" "$BASE/ping" | stamp ping
done
wait $A $B
