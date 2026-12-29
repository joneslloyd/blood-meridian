# Model golden tests

These scripts regenerate `models_golden_tests.blood` from upstream's own
`models.ts`, so the Blood port can be checked byte for byte after an upstream
bump.

To regenerate the golden tests, run these commands from the repository root:

```sh
HOME="$(mktemp -d)" bun tools/goldens/models/ref.ts "$PWD/upstream" > /tmp/models-ref.json
bun tools/goldens/models/gen.ts /tmp/models-ref.json models_golden_tests.blood
blood test models_golden_tests.blood
```

`ref.ts` runs with a temporary `HOME` so upstream never reads your real
Meridian config.
