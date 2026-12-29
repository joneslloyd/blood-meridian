# OpenAI translation golden tests

These scripts regenerate the generated test files for the Blood port of
upstream's `openai.ts` and `openaiResponses.ts`, so the port can be checked
byte for byte after an upstream bump.

The scripts produce four files:

| Generated file | Script | Source of truth |
| --- | --- | --- |
| `openai_upstream_tests.blood` | `record.ts`, then `gen-tests.ts` | Every call upstream's own `openai.test.ts`, `openai-responses.test.ts` and `openai-responses-namespaces.test.ts` make, with the `JSON.stringify` text of each result. |
| `openai_edge_tests.blood` | `gen-edge.ts`, then `gen-tests.ts … edge` | Edge cases for the JavaScript quirks the port reproduces, run through the real upstream functions. |
| `openai_sse_golden_tests.blood` | `gen-sse.ts` | The client bytes of upstream's chat and Responses streaming loops, copied from `server.ts`. |
| `openai_js_golden_tests.blood` | `gen-js.ts` | JavaScript's `JSON.parse`, `JSON.stringify`, `String()` and `+`. |

To regenerate them, run these commands from the repository root:

```sh
work="$(mktemp -d)"
export HOME="$(mktemp -d)"
bun tools/goldens/openai/record.ts "$PWD/upstream" "$work/rec"
bun tools/goldens/openai/gen-tests.ts "$work/rec/trace.jsonl" openai_upstream_tests.blood
bun tools/goldens/openai/gen-edge.ts "$PWD/upstream" "$work/edge.jsonl"
bun tools/goldens/openai/gen-tests.ts "$work/edge.jsonl" openai_edge_tests.blood edge
bun tools/goldens/openai/gen-sse.ts "$PWD/upstream" openai_sse_golden_tests.blood
bun tools/goldens/openai/gen-js.ts openai_js_golden_tests.blood
blood test openai_upstream_tests.blood openai_edge_tests.blood openai_sse_golden_tests.blood openai_js_tests.blood
```

The scripts run with a temporary `HOME` so upstream never reads your real
Meridian config. `upstream/node_modules` must exist (`bun install` inside
`upstream/`). The intermediate `trace.jsonl` and `edge.jsonl` stay in the
temporary directory and are not committed.

`record.ts` copies the three upstream test files into its work directory and
points their imports at `rec-bun.ts`, which names each case, and at shims
that wrap the exported functions through `rec-core.ts`. Each wrapped call is
also replayed on a JSON round trip of its arguments, and that result is the
one recorded, so the trace holds only what a JSON request body can reach.
The upstream tests must still pass under the recorder. `rec-core.ts` pins
`Date.now`, because two `buildModelList` cases read the clock; without the pin
every run would record a different `created`.

The generated files name the Bun version in their header, so regenerate with
the Bun that produced the committed files, or expect that line to change.
