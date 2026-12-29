# Session store reference data

This directory holds the evidence that Blood Meridian's JSON session store
(`session_*.blood`) matches Meridian's. Every input is synthetic.

## Regenerate the fixtures

`gen.ts` runs Meridian's own `sessionStore.ts`, `legacyCodec.ts` and
`lineage.ts` from `upstream/` against a temporary directory. It writes the
`*.json` fixtures here and regenerates `session_fixtures.blood` in the
repository root, which the Blood tests embed:

```sh
bun docs/session-reference/gen.ts
```

UUIDs and timestamps change on every run. The tests compare structure and
bytes, not those values, so regenerating does not break them.

## Run the interoperability checks

`interop.ts` drives Blood Meridian's store and Meridian's store against the
same temporary directory: lock exclusion in both directions, process
incarnations, concurrent writers, byte-identical round trips, and stale-lock
recovery. It needs a binary whose `main` calls
`blood_meridian.session.interop_run(std.os.args())`, built in a package that
declares `ffi: Ffi {}`:

```sh
bun docs/session-reference/interop.ts path/to/interop-binary
```

Nothing here reads or writes `~/.cache/meridian`.
