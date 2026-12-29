# Telemetry golden tests and pricing data

These scripts regenerate two files from upstream's own telemetry code, so the
Blood port can be checked byte for byte after an upstream bump:

* `pricing_data.blood`, the built-in model rates (`BUILTIN_MODEL_PRICING`,
  which includes the generated OpenAI table) and `OFFICIAL_OPENAI_PRICING`.
* `metrics_golden_tests.blood`, upstream's output for synthetic inputs:
  summaries, cost estimates, Prometheus text, the `/telemetry/requests`,
  `/routes` and `/timeseries` bodies, the pricing settings body and file,
  free-reset views, and cached-fact rendering.

Neither script touches the network. The rates come from upstream's checked-in
data, which upstream itself refreshes with `scripts/update-openai-pricing.ts`.

To regenerate both files, run these commands from the repository root:

```sh
export HOME="$(mktemp -d)" TMPDIR="$(mktemp -d)"
bun tools/goldens/telemetry/gen-pricing-data.ts "$PWD/upstream" pricing_data.blood
bun tools/goldens/telemetry/ref.ts "$PWD/upstream" > "$TMPDIR/telemetry-ref.json"
bun tools/goldens/telemetry/gen.ts "$TMPDIR/telemetry-ref.json" metrics_golden_tests.blood
blood test metrics_golden_tests.blood pricing_core_tests.blood
```

`ref.ts` runs with a temporary `HOME`, and points `MERIDIAN_CONFIG_DIR` and
`MERIDIAN_PRICING_CONFIG` at a scratch directory, so upstream never reads or
writes your real Meridian config.

`ref.ts` replaces `Date.prototype.toLocaleString` with a fixed stand-in while
it builds the free-reset views, because that text depends on the browser's
locale. The Blood side injects the same formatter.

The family fallbacks in `resolve_model_pricing` (`pricing_core.blood`) name
built-in keys by hand, for example `claude-opus-4-1` for the legacy Opus rate.
If an upstream bump changes `resolveModelPricing`'s family rules, update them
by hand; the golden and unit tests catch the drift.
