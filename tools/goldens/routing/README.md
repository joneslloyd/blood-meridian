# Routing golden tests

These scripts regenerate `routing_golden_tests.blood` from upstream's own
profile, routing, rate-limit, plan-allowance, follow-mode, organization and
login-history code, so the Blood port can be checked byte for byte after an
upstream bump.

To regenerate the golden tests, run these commands from the repository root:

```sh
HOME="$(mktemp -d)" bun tools/goldens/routing/ref.ts "$PWD/upstream" > /tmp/routing-ref.json
bun tools/goldens/routing/gen.ts /tmp/routing-ref.json routing_golden_tests.blood
blood test routing_golden_tests.blood
```

`ref.ts` runs with a temporary `HOME` and points `MERIDIAN_CONFIG_DIR` at a
fresh temporary directory, so upstream never reads or writes your real
Meridian config. Every input is synthetic. Upstream prints a few
`Unknown profile` warnings to stderr while it runs; they are expected.

`gen.ts` replaces the temporary config directory with `/tmp/meridian-golden`
in every expected value, and prepends the helpers in `helpers.blood.in`. The
file has no `.blood` extension so the package never compiles it on its own.

What the goldens cover:

* `pickStickyProfile` (rendezvous hashing) over four pools, including non-ASCII ids.
* `chooseActivePriorityCandidates` over every exhausted subset.
* `ProfileExhaustion` mark scripts: tokens, `markedAt`, buckets, non-quota and unidentified-quota floors.
* `weeklyReserveHold`, `drawsExtraUsage` and `orderForExtraUsage` over generated inputs.
* The rate-limit store's serialised entries and `clearBuckets`.
* `Date.parse` of the usage endpoint's reset times.
* `planAllowance` over every tier, seat and subscription combination.
* `parseFollowTarget`, `isSelfTarget`, `readFollowedRoster` and `readActiveProfile`.
* `resolveProfile`, `listProfiles`, `unknownPinnedProfile`, the `unknown_profile` body and the `profiles.json` bytes.
* `readOrganizations` and the `organizations.json` bytes after `rememberOrganization`.
* A scripted login history: every record, every log line, and the `auth-lifecycle.json` bytes.
