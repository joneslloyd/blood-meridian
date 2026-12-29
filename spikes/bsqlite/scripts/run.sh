#!/bin/sh
# Runs a script template through the Blood driver after substituting
# @DB@, @DIR@ and @T@ (the spike temp dir). Usage: run.sh TEMPLATE DB [BSQ]
set -eu
tmpl=$1; db=$2
T=${T:-/private/var/folders/yw/tls629p17pdd87c0lvsbjlp80000gn/T/opencode/bsqlite-spike}
BSQ=${BSQ:-$T/bsq}
out=$(mktemp "$T/script.XXXXXX")
sed -e "s|@DB@|$db|g" -e "s|@DIR@|$(dirname "$db")|g" -e "s|@T@|$T|g" "$tmpl" > "$out"
"$BSQ" "$out"
rm -f "$out"
