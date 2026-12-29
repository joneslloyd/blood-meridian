# Error golden tests

These scripts regenerate `errors_golden_tests.blood` from upstream's own unit
tests for `errors.ts` and `retryAfter.ts`, so the Blood port can be checked
call for call after an upstream bump.

`record.ts` runs `upstream/src/__tests__/errors.test.ts` and
`retry-after-unit.test.ts` with their imports pointed at `shim.ts`, which
records every call those tests make to a ported function, with upstream's
answer. `gen.ts` turns the recording into Blood `test` blocks.

To regenerate the golden tests, run these commands from the repository root:

```sh
HOME="$(mktemp -d)" bun tools/goldens/errors/record.ts "$PWD/upstream" /tmp/errors-calls.jsonl
bun tools/goldens/errors/gen.ts /tmp/errors-calls.jsonl errors_golden_tests.blood
blood test errors_golden_tests.blood
```

`record.ts` runs with a temporary `HOME` so upstream never reads your real
Meridian config. It needs upstream's dependencies installed (`bun install` in
`upstream/`, or `bun harness/setup.ts`).

When upstream adds a ported function to these tests, add it to `shim.ts` and
give it a case in `gen.ts`; calls to functions `gen.ts` does not know are
dropped.
