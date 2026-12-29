// Drives upstream Meridian's own auth code through every scenario in
// test-fixtures/auth/scenarios.json against the loopback fake server, and
// writes what it sent and what it produced to <out>/<scenario>.json.
//
//   bun tools/goldens/auth/upstream.ts <upstream dir> <fake origin> <out dir> <work dir>
//
// Run it through compare.ts, which sets a temporary HOME and
// MERIDIAN_CONFIG_DIR first. Every request upstream makes is rewritten onto
// the fake server; a request to any other host throws, so nothing can reach
// Anthropic. Credentials are file-backed (the Keychain is never touched).

import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs"
import { join } from "node:path"

const [upstreamDir, origin, outDir, workDir] = process.argv.slice(2)
if (!upstreamDir || !origin || !outDir || !workDir) throw new Error("usage: upstream.ts <upstream> <origin> <out> <work>")
if (!process.env.MERIDIAN_CONFIG_DIR || !process.env.HOME?.startsWith(workDir)) {
  throw new Error("refusing to run without a temporary HOME and MERIDIAN_CONFIG_DIR")
}

const ANTHROPIC_HOSTS = new Set(["platform.claude.com", "api.anthropic.com", "claude.com", "claude.ai"])
const realFetch = globalThis.fetch
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(typeof input === "string" || input instanceof URL ? String(input) : input.url)
  if (url.origin === origin) return realFetch(String(url), init)
  if (!ANTHROPIC_HOSTS.has(url.hostname)) throw new Error(`blocked request to ${url.origin}`)
  return realFetch(origin + url.pathname + url.search, init)
}) as typeof fetch

const tokenRefresh = await import(join(upstreamDir, "src/proxy/tokenRefresh.ts"))
const authLifecycle = await import(join(upstreamDir, "src/proxy/authLifecycle.ts"))
const oauthUsage = await import(join(upstreamDir, "src/proxy/oauthUsage.ts"))
const organizationName = await import(join(upstreamDir, "src/proxy/organizationName.ts"))
const profileCli = await import(join(upstreamDir, "src/proxy/profileCli.ts"))
tokenRefresh.setCredentialStorePlatformForTests("linux")

type Scenario = { name: string; action: string; credentials: unknown; replies: unknown[] }
const scenarios: Scenario[] = JSON.parse(readFileSync(join(import.meta.dir, "../../../test-fixtures/auth/scenarios.json"), "utf-8"))

const readMaybe = (file: string) => existsSync(file) ? readFileSync(file, "utf-8") : null
const lifecycleFile = join(process.env.MERIDIAN_CONFIG_DIR, "auth-lifecycle.json")
const organizationsFile = join(process.env.MERIDIAN_CONFIG_DIR, "organizations.json")

mkdirSync(outDir, { recursive: true })
for (const s of scenarios) {
  await realFetch(`${origin}/__fake/reset`, { method: "POST" })
  await realFetch(`${origin}/__fake/script`, { method: "POST", body: JSON.stringify(s.replies) })
  const claudeDir = join(workDir, "claude", s.name)
  mkdirSync(claudeDir, { recursive: true })
  const credFile = join(claudeDir, ".credentials.json")
  if (s.credentials) writeFileSync(credFile, JSON.stringify(s.credentials))
  const store = tokenRefresh.createPlatformCredentialStore({ claudeConfigDir: claudeDir })

  let outcome: Record<string, unknown> = {}
  if (s.action === "refresh") {
    const ok = await tokenRefresh.refreshOAuthToken(store)
    await authLifecycle.settleAuthLifecycleWrites()
    outcome = { ok, credentials: readMaybe(credFile), lifecycle: readMaybe(lifecycleFile) }
  } else if (s.action === "usage") {
    const r = await oauthUsage.fetchOAuthUsageResult({ force: true, profileId: s.name, claudeConfigDir: claudeDir })
    const snapshot = r.snapshot ? { ...r.snapshot } : null
    if (snapshot) delete snapshot.fetchedAt
    outcome = { snapshot, error: r.error }
  } else if (s.action === "organization") {
    const record = await organizationName.refreshOrganizationNow(s.name, { store })
    outcome = { found: record !== null, organizations: readMaybe(organizationsFile) }
  } else if (s.action === "exchange") {
    const result = await profileCli.exchangeAuthorizationCodeForCredentials({
      code: "syn-code", returnedState: "syn-state", sessionState: "syn-state", codeVerifier: "syn-verifier", claudeConfigDir: claudeDir,
    })
    await authLifecycle.settleAuthLifecycleWrites()
    outcome = { result, credentials: readMaybe(credFile), lifecycle: readMaybe(lifecycleFile) }
  } else if (s.action === "reset") {
    const result = await oauthUsage.redeemOAuthQuotaReset(
      { profile: s.name, grantId: "launch-2610-fable", requestId: "req-1" },
      { claudeConfigDir: claudeDir, profileId: s.name },
    )
    outcome = { result }
  }
  const requests = await (await realFetch(`${origin}/__fake/requests`)).json()
  writeFileSync(join(outDir, `${s.name}.json`), JSON.stringify({ outcome, requests }, null, 2) + "\n")
}
