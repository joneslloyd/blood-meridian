# Auth parity against a fake Anthropic

These scripts run upstream Meridian's own auth code and Blood Meridian's
port of it against the same loopback fake server, and diff what each one
sent and what each one wrote. They cover token refresh (with and without a
plan reading, `invalid_grant`, a 5xx), the usage fetch (success, a 401 that
refreshes, a 429), the organization lookup, the authorization-code exchange
(accepted and rejected), and the quota reset redemption.

To run the comparison, run this from the repository root:

```sh
bun tools/goldens/auth/compare.ts
```

While other work leaves the package unloadable, point it at an isolated copy
with `--package DIR`. Use `--keep` to keep the temporary directory, and
`--port N` to move the fake server off 47831. The exit status is 0 only when
every scenario matches.

## Safety

The comparison never reaches a real endpoint and never touches real state:

* [`test-fixtures/auth/fake-anthropic.ts`](../../../test-fixtures/auth/fake-anthropic.ts)
  binds `127.0.0.1` only, records requests, and answers from a script.
* [`upstream.ts`](upstream.ts) refuses to start without a temporary `HOME`
  and `MERIDIAN_CONFIG_DIR`, rewrites every request to an Anthropic host onto
  the fake server, and throws for any other host. It forces upstream's
  file-backed credential store (`setCredentialStorePlatformForTests("linux")`),
  so the Keychain is never read.
* The Blood side ([`profile_auth_parity_tests.blood`](../../../profile_auth_parity_tests.blood))
  takes every endpoint from `AuthEndpoints.at_origin(<fake>)` and uses the
  file store under the temporary directory. Without the `P6B_*` variables
  `compare.ts` sets, that test does nothing.
* Every token, account and organization in
  [`scenarios.json`](../../../test-fixtures/auth/scenarios.json) is synthetic.

## What is compared

For each scenario, `compare.ts` compares the following, after normalising:

* Every request: method, path and query, body bytes, and headers.
* The outcome: return values, the credential file's bytes, and the bytes of
  `auth-lifecycle.json` and `organizations.json`.

The normalisation is deliberately narrow:

* The temporary directory is replaced by `<work>` (it appears in
  `auth-lifecycle.json` keys).
* Wall-clock fields (`at`, `lastRefreshAt`, `authObtainedAt`,
  `firstUnauthedAt`, `fetchedAt`, `planCheckedAt`) become `<time>`. The
  scenarios use absolute expiries so every other number is fixed.
* Transport headers are dropped: `host`, `connection`, `content-length`,
  `accept-encoding`, `accept-language`, `sec-fetch-mode`. A `user-agent` the
  code did not set is compared as `<runtime default>`.

The transport headers differ by runtime, not by code. Meridian in production
runs on Node, whose `fetch` sends `accept: */*`, `accept-language: *`,
`sec-fetch-mode: cors`, `user-agent: node`, `accept-encoding: gzip, deflate`
and `connection: keep-alive`. This comparison drives upstream under Bun
(`user-agent: Bun/1.x`, `accept-encoding: gzip, deflate, br, zstd`, no
`accept-language` or `sec-fetch-mode`). Blood's `AuthNet.Live` emulates
Node's defaults except `accept-encoding` (it asks for identity) and sends
`connection: close`, because `http.ClientFetch` opens one connection per
request.
