#!/bin/sh
# Runs the published @rynfar/meridian-plugin-opencode-scrub 0.2.0 in Blood
# Meridian's JavaScript plugin host and checks it against the native port and
# upstream (plugin_host_scrub_tests.blood). Run from the repository root.
# The package goes into a temporary directory, never the repository, and
# upstream runs under a temporary HOME.
set -eu
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
(cd "$work" && npm pack --silent @rynfar/meridian-plugin-opencode-scrub@0.2.0 >/dev/null && tar xzf rynfar-meridian-plugin-opencode-scrub-0.2.0.tgz)
HOME="$(mktemp -d)" bun tools/goldens/plugins/ref.ts "$work/package" "$PWD/upstream" > "$work/ref.json"
BM_SCRUB_PKG="$work/package" BM_SCRUB_REF="$work/ref.json" blood test plugin_host_scrub_tests.blood "$@"
