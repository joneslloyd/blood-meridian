# Antigravity golden tests

These scripts regenerate the golden data for the Blood port of upstream's
Antigravity backend logic (`antigravity_*.blood`), so the port can be checked
byte for byte after an upstream bump. Every expected value comes from
upstream's own functions.

The scripts produce three files:

| Generated file | Script | Source of truth |
| --- | --- | --- |
| `antigravity_golden_tests.blood` | `gen.ts` | Synthetic inputs run through upstream's request parsing, prompt rendering and shrinking, history and split planning, cold trimming, tokens, stops, limits, replay, the response store, job events, native-session keys, native tool gating, addresses and schemas. |
| `antigravity_openai_golden_tests.blood` | `gen-openai.ts` | Upstream's `agOpenai` with a stub `/v1/messages` handler, counting UUIDs and a pinned clock. |
| `antigravity_trace_golden_tests.blood` | `record.ts` | Every planning call upstream's own `antigravity-split-plan`, `antigravity-prompt-budget` and `antigravity-media` tests make, recorded while those tests run. |

To regenerate them, run these commands from the repository root:

```sh
export HOME="$(mktemp -d)"
bun tools/goldens/antigravity/gen.ts "$PWD/upstream" antigravity_golden_tests.blood
bun tools/goldens/antigravity/gen-openai.ts "$PWD/upstream" antigravity_openai_golden_tests.blood
bun tools/goldens/antigravity/record.ts "$PWD/upstream" antigravity_trace_golden_tests.blood
blood test antigravity_tests.blood antigravity_trace_tests.blood antigravity_unit_tests.blood
```

The scripts run with a temporary `HOME` so upstream never reads your real
Meridian config. They make no network calls and never start `agy`.
`upstream/node_modules` must already exist.

Large inputs are stored compactly: a string in the arguments can be
`{"__rep": [segment, ...]}`, where a segment is literal text or a
`[unit, count]` run. Large planning results are stored as the SHA-256 and byte
length of their JSON rather than in full.

`gen-openai.ts` and `record.ts` copy the upstream modules or tests they need
into a temporary directory with their imports rewritten: `gen-openai.ts` points
`node:crypto` at a shim whose `randomUUID` counts (the Blood `AgIds` with no
supplied UUIDs yields the same sequence), and `record.ts` points the tests at
shims that log each call before returning upstream's result.

The generated files name the Bun version in their header, so regenerate with
the Bun that produced the committed files, or expect that line to change.
