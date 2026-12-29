#!/bin/sh
# Regenerates reference.json from the pinned TS Agent SDK with a fixed,
# identifier-free environment. Run from anywhere; needs bun and upstream/node_modules.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
cd "$root"
exec env -i \
  HOME=/home/fake \
  PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin \
  LANG=C.UTF-8 \
  ANTHROPIC_API_KEY=sk-fake-not-a-key \
  ANTHROPIC_BASE_URL=http://127.0.0.1:9 \
  ANTHROPIC_AUTH_TOKEN=fake-auth-token \
  CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1 \
  CLAUDE_CODE_USE_POWERSHELL_TOOL=1 \
  CLAUDE_CODE_ENTRYPOINT= \
  NODE_OPTIONS=--no-warnings \
  DEBUG=meridian \
  DEBUG_CLAUDE_AGENT_SDK=0 \
  CLAUDE_CODE_DISABLE_ATTACHMENTS=0 \
  bun "$here/reference.ts"
