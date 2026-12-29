// Reference outputs for the Blood port of profiles and routing. Run with bun
// under a temporary HOME; every input is synthetic.
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const UP = process.argv[2]
for (const k of Object.keys(process.env)) if (k.startsWith("MERIDIAN_") || k.startsWith("CLAUDE_PROXY_") || k.startsWith("CLAUDE_CODE_")) delete process.env[k]
const configDir = mkdtempSync(join(tmpdir(), "routing-golden-"))
process.env.MERIDIAN_CONFIG_DIR = configDir

const r = await import(`${UP}/src/proxy/routing.ts`)
const p = await import(`${UP}/src/proxy/profiles.ts`)
const rl = await import(`${UP}/src/proxy/rateLimitStore.ts`)
const pa = await import(`${UP}/src/proxy/planAllowance.ts`)
const fa = await import(`${UP}/src/proxy/followActive.ts`)
const org = await import(`${UP}/src/proxy/organizationName.ts`)
const al = await import(`${UP}/src/proxy/authLifecycle.ts`)
const pcs = await import(`${UP}/src/proxy/profileConfigStore.ts`)

const out: Record<string, unknown> = { configDir }
const T0 = 1_800_000_000_000
const DAY = 86_400_000

// Sticky hashing: every pair below, as upstream picks it.
const sticky: Array<[string, string[], string | null]> = []
const pools = [["personal", "work"], ["a", "b", "c"], ["work", "personal", "ci", "corp1", "corp2"], ["ünï", "日本", "x"]]
for (const pool of pools) for (let i = 0; i < 40; i++) {
  const key = i % 7 === 0 ? `opencode-${i.toString(16)}` : i % 5 === 0 ? `ses_${"z".repeat(i)}` : `sess-${i}`
  sticky.push([key, pool, r.pickStickyProfile(key, pool) ?? null])
}
out.sticky = sticky

// Active+priority candidates over every exhausted subset of a pool.
const ap: Array<[string, string[], string[], string | null, string[]]> = []
const order = ["corp1", "corp2", "corp3"]
for (const active of ["corp1", "corp3", "corp9"]) for (let mask = 0; mask < 16; mask++) for (const assigned of [null, "corp2", "corp3", "corp9", ""]) {
  const all = [...order, "corp9"]
  const ex = all.filter((_, i) => mask & (1 << i))
  ap.push([active, order, ex, assigned, r.chooseActivePriorityCandidates(active, order, (id: string) => ex.includes(id), assigned ?? undefined)])
}
out.activePriority = ap

// ProfileExhaustion scripts: each step [now, op, id, family|null, until, reason, opts|null]; the
// result is the detail snapshots after the last step, with tokens.
type Step = [number, string, string, string | null, number, string, Record<string, unknown> | null]
const scripts: Step[][] = [
  [[T0, "mark", "w", null, T0 + 3 * DAY, "rate_limit_error", { markedAt: T0, buckets: ["seven_day", "", "seven_day"], quota: true }],
   [T0 + 5, "mark", "w", null, T0 + 2 * 3600_000, "rate_limit_error", { markedAt: T0 + 5, buckets: ["five_hour"], quota: true }],
   [T0 + 6, "mark", "w", null, T0 + 600_000, "billing_error", { markedAt: T0 + 6, quota: false }],
   [T0 + 7, "mark", "w", null, T0 + 1800_000, "rate_limit_error", { markedAt: T0 + 7, buckets: [], quota: true }]],
  [[T0, "mark", "p", null, T0 + 600_000, "billing_error", null],
   [T0, "mark", "p", null, T0 + 3 * DAY, "rate_limit_error", { buckets: ["seven_day"], quota: true }],
   [T0, "markModel", "p", "fable", T0 + DAY, "rate_limit_error", { markedAt: T0 - 9, buckets: ["seven_day_fable"], quota: true }],
   [T0 + 1, "markModel", "p", "fable", T0 + 2 * DAY, "rate_limit_error", { markedAt: T0 + 1, buckets: ["seven_day_fable", "x"], quota: true }],
   [T0 + 2, "markModel", "q", "opus", T0 + 3, "overloaded_error", null]],
  [[T0, "mark", "a", null, T0 + 10, "r1", { quota: true, buckets: ["five_hour"] }],
   [T0 + 20, "mark", "a", null, T0 + 30, "r2", { quota: true, buckets: ["seven_day"] }],
   [T0 + 20, "mark", "b", null, T0 + 30, "r3", { quota: false }],
   [T0 + 21, "mark", "a", null, T0 + 25, "r4", { quota: true, markedAt: T0 + 100, buckets: ["five_hour"] }]],
]
out.exhaustion = scripts.map(steps => {
  let now = 0
  const ex = new r.ProfileExhaustion(() => now)
  for (const [t, op, id, fam, until, reason, opts] of steps) {
    now = t
    if (op === "mark") ex.mark(id, until, reason, opts ?? undefined)
    else ex.markModel(id, fam, until, reason, opts ?? undefined)
  }
  const ids = new Set(steps.map(s => s[2]))
  const identities = [...ids].map(id => [id, ex.markIdentity(id) ?? null])
  return { steps, identities, detail: JSON.stringify(ex.detailSnapshot()), model: JSON.stringify(ex.modelDetailSnapshot()) }
})

// Weekly reserve holds and Extra Usage, over generated readings.
const holds: unknown[] = []
for (const u of [null, 0.5, 0.79, 0.8, 0.81, 1, 1.5]) for (const reset of [null, T0 - 1, T0 + DAY]) for (const age of [0, 3600_000, 3600_001]) for (const pct of [20, 0.5, 99.9]) {
  const readings = [{ utilization: u, resetsAt: reset, observedAt: T0 - age }, { utilization: 0.1, resetsAt: T0 + DAY, observedAt: T0 - 2 * 3600_000 }]
  holds.push([pct, readings, r.weeklyReserveHold(pct, readings, T0) ?? null])
}
out.holds = holds

const draws: unknown[] = []
for (const type of [undefined, "five_hour", "seven_day_opus", "overage", "default"]) for (const using of [true, false, undefined]) for (const reset of [undefined, T0 - 1, T0 + 1]) for (const ou of [null, 0.99, 1]) for (const fetched of [T0 - 10, T0 - 5_000]) {
  const sdk = using === undefined ? [{ rateLimitType: type, observedAt: T0 - 1000 }] : [{ rateLimitType: type, isUsingOverage: using, resetsAt: reset, observedAt: T0 - 1000 }]
  const oauth = ou === null ? undefined : { fetchedAt: fetched, windows: [{ type: "five_hour", utilization: ou, resetsAt: T0 + 3600_000 }] }
  draws.push([sdk, oauth ?? null, r.drawsExtraUsage({ sdk, oauth }, T0)])
}
out.draws = draws

const eu: unknown[] = []
const pool4 = ["a", "b", "c", "d"]
for (const policy of ["never", "reserve", "immediately"]) for (let dm = 0; dm < 16; dm++) for (let am = 0; am < 16; am += 5) {
  const drawing = pool4.filter((_, i) => dm & (1 << i))
  const avail = pool4.filter((_, i) => am & (1 << i))
  const res = r.orderForExtraUsage(pool4, policy, (id: string) => drawing.includes(id), (id: string) => avail.includes(id))
  eu.push([policy, drawing, avail, { order: res.order, lastResort: [...res.lastResort], refused: res.refused }])
}
out.extraUsage = eu

// Rate-limit entries as they serialise, and after clearBuckets.
const infos = [
  { status: "rejected", rateLimitType: "five_hour", resetsAt: 1785234600, utilization: 1, isUsingOverage: false },
  { resetsAt: 1785234600.5, overageResetsAt: 1785234600123, status: "allowed", observedAt: 3 },
  { status: "allowed_warning", rateLimitType: "seven_day", utilization: 0.91, surpassedThreshold: 0.9, overageStatus: "rejected", overageDisabledReason: "org_level_disabled", resetsAt: -5 },
  { status: "allowed", rateLimitType: "overage", isUsingOverage: true, overageResetsAt: 99999999999 },
]
const store = new rl._RateLimitStoreForTests()
infos.forEach((info, i) => store.record("w", info, 1000 + (i % 2) * 7))
const recorded = JSON.stringify(store.getAll("w"))
store.clearBuckets("w", ["five_hour", "seven_day", "overage"])
out.rateLimit = { infos, recorded, cleared: JSON.stringify(store.getAll("w")) }

// Date.parse over the ISO shapes the usage endpoint sends.
const dates = ["2026-12-29T10:00:00Z", "2026-12-29T10:00:00.1Z", "2026-12-29T10:00:00.123456+00:00", "2026-12-29T10:00:00.999999-05:30", "2026-12-29", "2026-12-29T10:00Z", "2024-02-29T23:59:59.5+14:00", "2026-13-01T00:00:00Z", "2026-02-30T00:00:00Z", "2026-12-29T24:00:00Z", "1970-01-01T00:00:00.000Z", "0001-01-01T00:00:00Z", "nonsense"]
out.dates = dates.map(d => [d, Number.isFinite(Date.parse(d)) ? Date.parse(d) : null])

// Plan allowance over every combination of a few tiers.
const tiers = [null, "default_claude_max_20x", "default_claude_max_5x", "team_tier_1", "TEAM_STANDARD", "default_claude_pro", "max", "  ", "default_claude_max_50x"]
const seats = [null, "standard", "premium", "team_tier_1", "bogus"]
const subs = [null, "max", "Team", " pro ", "enterprise", "weird"]
const plans: unknown[] = []
for (const t of tiers) for (const s of seats) for (const sub of subs) plans.push([t, s, sub, JSON.stringify(pa.planAllowance({ rateLimitTier: t, seatTier: s, subscriptionType: sub }))])
out.plans = plans

// Follow mode: targets and rosters.
const targets = ["http://127.0.0.1:3456", "127.0.0.1:3456/", "HTTP://User:pw@Example.COM:80/x?y#z", "https://h:443", "https://h:8443/", "ftp://host:21", "http://", "[::1]:3456", "http://[::1]", "localhost", "a b:1", "http://h:99999", "mailto:x@y", "http://h:0080", "  http://h:1/  "]
out.targets = targets.map(t => [t, fa.parseFollowTarget(t)])
const selfCases: Array<[string, string, number]> = [["http://127.0.0.1:3456", "127.0.0.1", 3456], ["http://localhost:3456", "::1", 3456], ["https://localhost", "0.0.0.0", 443], ["http://Example.com:80", "EXAMPLE.COM", 80], ["http://10.0.0.5:3456", "127.0.0.1", 3456]]
out.self = selfCases.map(([u, h, port]) => [u, h, port, fa.isSelfTarget(u, h, port)])
const rosterBodies = [
  { profiles: [{ id: " a ", credentialDir: " /c/a " }, { id: "b", credentialDir: "" }, { id: "c", credentialDir: 5 }, { id: "d" }, { id: "x".repeat(129), credentialDir: "/x" }] },
  { profiles: [{ id: "a" }] },
  { activeProfile: "  w  ", profiles: "nope" },
]
out.rosters = rosterBodies.map(b => [b, fa.readFollowedRoster(b) ?? null, fa.readActiveProfile(b) ?? null])

// Profiles: resolution, listing, pins and the profiles.json text.
const profiles = [
  { id: "personal", claudeConfigDir: "/p", aliases: ["me"] },
  { id: "work", type: "claude-max", claudeConfigDir: "/w", extra: { "2": 1, b: [1.5, null, "x\u0001"] } },
  { id: "api", type: "api", apiKey: "sk-synthetic", baseUrl: "https://example.invalid" },
  { id: "ci", oauthToken: "synthetic-token", claudeConfigDir: "/ignored" },
  { id: "odd", type: "weird" },
  { id: "old", aliases: "corporate" },
]
const res: unknown[] = []
for (const requested of [undefined, "", "work", "me", "corp", "ghost", "ci", "api", "odd"]) for (const def of [undefined, "api", "nope"]) {
  const rp = p.resolveProfile(profiles, def, requested)
  res.push([requested ?? null, def ?? null, rp.id, rp.type, Object.entries(rp.env)])
}
out.resolve = res
out.list = JSON.stringify(p.listProfiles(profiles, "work"))
out.pins = [undefined, " ", "default", "corp", " ghost ", "me"].map(x => [x ?? null, p.unknownPinnedProfile(x, profiles) ?? null])
out.unknownBody = await p.unknownProfileResponse("ghost").text()
const pfile = join(configDir, "profiles.json")
pcs.withProfileConfigLockSync(pfile, () => pcs.publishProfileConfig(pfile, profiles))
out.profilesText = readFileSync(pfile, "utf8")

// organizations.json: read, then remember a lookup at a fixed time.
const orgRaw = { b: { name: " Beta ", fetchedAt: 5, accountUuid: "acct", organizationUuid: null, email: "  ", credentialMark: 9 }, "1": { accountUuid: "u1" }, a: { name: "", accountUuid: null }, z: { name: "Zed", credentialMark: Infinity } }
writeFileSync(join(configDir, "organizations.json"), JSON.stringify(orgRaw))
const realNow = Date.now
Date.now = () => T0
org.rememberOrganization("new", { name: "N", accountUuid: "u", organizationUuid: "o", email: null }, 42)
org.rememberOrganization("b", { name: null, accountUuid: null, organizationUuid: null, email: "e@example.invalid" })
Date.now = realNow
out.organizations = { raw: orgRaw, read: JSON.stringify(org.readOrganizations(JSON.parse(JSON.stringify(orgRaw)))), text: readFileSync(join(configDir, "organizations.json"), "utf8") }

// Login history: a scripted run of transitions, the file text, and log lines.
const OLD = al.refreshTokenId("rt-old")
const NEW = al.refreshTokenId("rt-new")
type Op = [string, Record<string, unknown>]
const ops: Op[] = [
  ["login", { at: T0, refreshTokenExpiresAt: T0 + 29 * DAY, refreshTokenId: OLD }],
  ["refreshSucceeded", { at: T0 + DAY, refreshTokenExpiresAt: T0 + 29 * DAY + 900, refreshTokenId: OLD }],
  ["refreshSucceeded", { at: T0 + 2 * DAY, refreshTokenExpiresAt: T0 + 31 * DAY }],
  ["refreshRejected", { at: T0 + 3 * DAY, detail: "invalid_grant", refreshTokenId: OLD }],
  ["observe", { at: T0 + 3 * DAY + 5, presence: "present", refreshTokenExpiresAt: T0 + 31 * DAY + 1000, refreshTokenId: NEW }],
  ["observe", { at: T0 + 4 * DAY, presence: "absent" }],
  ["observe", { at: T0 + 4 * DAY + 1, presence: "present" }],
  ["observe", { at: T0 + 5 * DAY, presence: "present", refreshTokenExpiresAt: T0 + 40 * DAY, refreshTokenId: OLD }],
  ["observe", { at: T0 + 6 * DAY, presence: "present", refreshTokenExpiresAt: T0 + 20 * DAY }],
  ["observe", { at: T0 + 7 * DAY, presence: "present", refreshTokenId: NEW }],
  ["refreshRejected", { at: T0 + 8 * DAY }],
  ["login", { at: T0 + 9 * DAY }],
]
let record: unknown = undefined
const lines: string[] = []
const records: Record<string, unknown> = {}
for (const [op, input] of ops) {
  const before = record
  const u = op === "login" ? al.applyLogin(record, input) : op === "refreshSucceeded" ? al.applyRefreshSucceeded(record, input) : op === "refreshRejected" ? al.applyRefreshRejected(record, input) : al.applyObservation(record, input)
  record = u.record
  for (const e of u.events) lines.push(al.describeAuthLifecycleEvent(e, before))
  lines.push(JSON.stringify(record))
}
records["/c/x"] = record
records["7"] = al.applyLogin(undefined, { at: T0 }).record
out.lifecycle = { ops, oldId: OLD, newId: NEW, lines, text: JSON.stringify(records, null, 2) + "\n", reread: JSON.stringify(al.readAuthLifecycles(JSON.parse(JSON.stringify(records)))) }
out.spans = [0, 59_999, 60_000, 3_600_000, 90_061_000, -90_061_000, 29 * DAY + 6 * 3600_000].map(ms => [ms, al.formatSpan(ms)])

console.log(JSON.stringify(out, null, 1))
