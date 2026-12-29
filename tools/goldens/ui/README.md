# Dashboard page golden tests

These scripts regenerate `ui_assets.blood` (every page Meridian serves from a
constant) and `ui_golden_tests.blood` (byte-for-byte tests for every page it
renders from inputs) from upstream's own code, so the Blood port can be
checked after an upstream bump.

## Why node and the built `dist/`

Production Meridian runs `node dist/cli.js`. Several pages inline client
functions with `Function.prototype.toString()`, so their bytes are the text of
those functions in the bundle `bun run build` writes. Bun's runtime
transpiler prints the same functions differently (it inlines constants), so
importing `src/` under Bun gives different pages. `ref.mjs` therefore reads the
built `upstream/dist/`: `harness/setup.ts` builds it.

The bundle does not export the page constants. `ref.mjs` copies `dist/` into a
temporary directory, appends an export line to each chunk that defines one, and
imports the copy. Nothing under `upstream/` is written.

## Locale and time zone

Node formats `toLocaleString()` in the locale it takes from `LC_ALL`,
`LC_MESSAGES` or `LANG` (`en-US` when none is set) and the zone in `TZ`. Only
the provider cards (`/providers/view`) depend on either. `ref.mjs` renders them
in four zones, and is run twice: with no locale (`en-US`) and with
`LANG=en_GB.UTF-8`. The Blood port takes both as a `LocalClock` input.

## Regenerate

To regenerate, run these commands from the repository root:

```sh
T="$(mktemp -d)"
env -u LANG -u LC_ALL -u LC_MESSAGES TZ=UTC HOME="$(mktemp -d)" node tools/goldens/ui/ref.mjs "$PWD/upstream" > "$T/us.json"
env -u LC_ALL -u LC_MESSAGES LANG=en_GB.UTF-8 TZ=UTC HOME="$(mktemp -d)" node tools/goldens/ui/ref.mjs "$PWD/upstream" > "$T/gb.json"
node tools/goldens/ui/gen.mjs "$T/us.json" "$T/gb.json" .
blood test ui_golden_tests.blood ui_tests.blood
git diff --stat ui_assets.blood ui_golden_tests.blood
```

`ref.mjs` runs with a temporary `HOME` and its own `MERIDIAN_CONFIG_DIR`, so
upstream never reads your real Meridian config. A diff in `ui_assets.blood`
after an upstream bump is the page change to review; a failing golden test is a
renderer to update by hand.
