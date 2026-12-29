// Reference outputs for the Blood port of the telemetry data and JSON APIs.
// Runs upstream's own functions on synthetic inputs and prints one JSON
// document that gen.ts turns into telemetry golden tests. Run with bun and a
// temporary HOME (see README.md); it never reads real Meridian state.
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"

const UP = process.argv[2]
if (!UP) throw new Error("usage: ref.ts <upstream dir>")
for (const k of Object.keys(process.env)) if (k.startsWith("MERIDIAN_") || k.startsWith("CLAUDE_PROXY_")) delete process.env[k]
const scratch = mkdtempSync(join(tmpdir(), "bm-telemetry-golden-"))
process.env.MERIDIAN_CONFIG_DIR = scratch
process.env.MERIDIAN_PRICING_CONFIG = join(scratch, "model-pricing.json")

const pct = await import(join(UP, "src/telemetry/percentiles.ts"))
const pricing = await import(join(UP, "src/telemetry/pricing.ts"))
const store = await import(join(UP, "src/telemetry/pricingStore.ts"))
const prom = await import(join(UP, "src/telemetry/prometheus.ts"))
const chain = await import(join(UP, "src/telemetry/routeChain.ts"))
const ts = await import(join(UP, "src/telemetry/timeseries.ts"))
const free = await import(join(UP, "src/telemetry/freeResets.ts"))
const facts = await import(join(UP, "src/telemetry/cachedFacts.ts"))

// rowToMetric's key order (src/telemetry/sqlite.ts:414): every SQLite row has
// all of these keys, `undefined` where the column is NULL.
const SQLITE_KEYS = ["requestId", "timestamp", "adapter", "requestSource", "model", "requestModel", "resolvedModel",
  "mode", "isResume", "isPassthrough", "lineageType", "hasDeferredTools", "deferredToolCount", "toolCount",
  "discoveredTools", "sessionDiscoveredCount", "messageCount", "sdkSessionId", "status", "queueWaitMs",
  "sessionQueueWaitMs", "sdkQueueWaitMs", "proxyOverheadMs", "ttfbMs", "upstreamDurationMs", "totalDurationMs",
  "contentBlocks", "textEvents", "error", "inputTokens", "outputTokens", "cacheReadInputTokens",
  "cacheCreationInputTokens", "cacheHitRate", "profileId", "envelopeViolations", "routeKind", "routeGroupId",
  "routeAttempt", "routeRefusedBucket", "reasoningOutputTokens", "fallbackFromModel"]

type Row = Record<string, unknown>
const base: Row = {
  requestId: "r", timestamp: 1_000_000, model: "sonnet", mode: "stream", isResume: false, isPassthrough: false,
  status: 200, queueWaitMs: 5, sessionQueueWaitMs: 0, sdkQueueWaitMs: 0, proxyOverheadMs: 12, ttfbMs: 120,
  upstreamDurationMs: 800, totalDurationMs: 850, contentBlocks: 3, textEvents: 10, error: null,
}
const row = (p: Row): Row => {
  const merged: Row = { ...base, ...p }
  const out: Row = {}
  for (const k of SQLITE_KEYS) out[k] = merged[k]
  return out
}

// Datasets, newest first as getRecent returns them.
const datasets: Record<string, Row[]> = {
  empty: [],
  mixed: [
    row({ requestId: "a1", timestamp: 1_000_900, model: "opus", requestModel: "claude-opus-4-8", inputTokens: 1234, outputTokens: 567, cacheReadInputTokens: 89_000, cacheCreationInputTokens: 4321, cacheHitRate: 0.9312, profileId: "work", queueWaitMs: 1.5, proxyOverheadMs: 3.25, ttfbMs: 333.3, upstreamDurationMs: 1234.567, totalDurationMs: 1300.1 }),
    row({ requestId: "a2", timestamp: 1_000_700, model: "sonnet", requestModel: "claude-sonnet-4-6", inputTokens: 10, outputTokens: 20, cacheHitRate: 0, isResume: true, error: "api_error", status: 500, ttfbMs: null, envelopeViolations: ["dangling_block", "empty_tool_input"] }),
    row({ requestId: "a3", timestamp: 1_000_600, model: "haiku", resolvedModel: "claude-haiku-5-5", inputTokens: 150_000, outputTokens: 3000, cacheReadInputTokens: 7, mode: "non-stream", sessionQueueWaitMs: 44, sdkQueueWaitMs: 2.5 }),
    row({ requestId: "k1", timestamp: 1_000_500, model: "sonnet", requestSource: "cache-keepalive", inputTokens: 3, outputTokens: 1, cacheReadInputTokens: 50_000, status: 200 }),
    row({ requestId: "k2", timestamp: 1_000_400, model: "sonnet", requestSource: "cache-keepalive", status: 0, error: "no_session" }),
    row({ requestId: "a4", timestamp: 1_000_300, model: "gpt-5.5", requestModel: "gpt-5.5-high", inputTokens: 300_000, outputTokens: 999, cacheReadInputTokens: 1000, profileId: "chatgpt", adapter: "chatgpt" }),
    row({ requestId: "a5", timestamp: 1_000_200, model: "mystery", requestModel: "123", inputTokens: 5 }),
    row({ requestId: "a6", timestamp: 1_000_100, model: "weird\"mo\\del\nx", mode: "non-stream", status: 429, error: "rate_limit_error", totalDurationMs: 0.1 }),
    row({ requestId: "a7", timestamp: 1_000_000, model: "opus", requestModel: "", inputTokens: 1, outputTokens: 1, cacheHitRate: 0.5, totalDurationMs: 25 }),
  ],
  routes: [
    row({ requestId: "g1-b", timestamp: 2_000_300, routeGroupId: "g1", routeAttempt: 2, routeKind: "priority-hop", profileId: "b", status: 200 }),
    row({ requestId: "solo", timestamp: 2_000_250, routeKind: "sticky", profileId: "c", error: "billing_error", status: 402, routeRefusedBucket: "seven_day" }),
    row({ requestId: "g2-a", timestamp: 2_000_200, routeGroupId: "g2", routeAttempt: 1, routeKind: "active+priority-hop", profileId: "a", status: 429, error: "rate_limit_error", routeRefusedBucket: "five_hour" }),
    row({ requestId: "g1-a", timestamp: 2_000_100, routeGroupId: "g1", routeAttempt: 1, routeKind: "priority-hop", profileId: "a", status: 429, error: "rate_limit_error", routeRefusedBucket: "five_hour" }),
    row({ requestId: "g3-x", timestamp: 2_000_050, routeGroupId: "g3", routeAttempt: 1, profileId: "x", status: 529, error: "overloaded_error" }),
    row({ requestId: "g3-y", timestamp: 2_000_050, routeGroupId: "g3", routeAttempt: 1, profileId: "y", status: 529, error: "overloaded_error" }),
    row({ requestId: "plain", timestamp: 2_000_000 }),
    row({ requestId: "beat", timestamp: 1_999_999, requestSource: "cache-keepalive" }),
  ],
}
// Percentile spread: 1..37 in a scrambled order with fractions.
const spread: Row[] = []
for (let i = 0; i < 37; i++) {
  const v = ((i * 17) % 37) + 0.25 * (i % 3)
  spread.push(row({ requestId: `s${i}`, timestamp: 3_000_000 - i * 1000, totalDurationMs: v, queueWaitMs: v / 3, upstreamDurationMs: v * 7.1, ttfbMs: i % 4 === 0 ? null : v + 0.1, cacheHitRate: (i % 5) / 7, model: i % 2 ? "opus" : "sonnet", requestModel: i % 3 ? undefined : "claude-sonnet-4-5", inputTokens: i * 1001, outputTokens: i * 13 }))
}
datasets.spread = spread

const overridesObj = store.validatePricingUpdate
const overrides: Record<string, unknown> = {
  "claude-sonnet-4-6": overridesObj({ inputPerMTok: 3.3, outputPerMTok: 16.5 }),
  "123": overridesObj({ inputPerMTok: 0.7, outputPerMTok: 1.1, cacheReadPerMTok: 0, cacheWritePerMTok: 0.9 }),
}

const out: Record<string, unknown> = { datasets, overrides }
const summaries: Record<string, string> = {}
for (const [name, rows] of Object.entries(datasets)) {
  for (const w of [3_600_000, Number.NaN, 60_000]) {
    summaries[`${name}|${w}|none`] = JSON.stringify(pct.computeSummary(rows, w))
  }
  summaries[`${name}|3600000|over`] = JSON.stringify(pct.computeSummary(rows, 3_600_000, overrides))
  summaries[`${name}|3600000|tree`] = JSON.stringify({ ...pct.computeSummary(rows, 3_600_000), sessionTree: { tracked: 4, linked: 3, propagations: 2, cancelledDescendants: 1 } })
}
out.summaries = summaries

const fakeStore = (rows: Row[]) => ({ getRecent: () => rows })
out.prometheus = Object.fromEntries(Object.entries(datasets).map(([n, rows]) => [n, prom.renderPrometheusMetrics(fakeStore(rows))]))
out.requests = Object.fromEntries(Object.entries(datasets).map(([n, rows]) => [n, JSON.stringify(chain.collapseRouteChains(rows))]))
out.requestsRaw = Object.fromEntries(Object.entries(datasets).map(([n, rows]) => [n, JSON.stringify(rows)]))
out.routes = Object.fromEntries(Object.entries(datasets).map(([n, rows]) => [n, JSON.stringify({ windowMs: 3_600_000, ...chain.summarizeRoutes(chain.collapseRouteChains(rows)) })]))
out.percentiles = [[], [5], [3, 1, 2], [0.1, 0.2, 0.30000000000000004, 1e21, 2.5, 1e-7]].map(v => JSON.stringify(pct.computePercentiles(v)))

const queries: Record<string, string | undefined>[] = [
  {}, { start: "1000000", end: "4600000", bucket: "60000" }, { window: "3600000", end: "5000000" },
  { start: " ", end: "10" }, { end: "abc" }, { window: "x" }, { start: "1", end: "1" }, { bucket: "59999" },
  { start: "0", end: "2678400001" }, { start: "0", end: "60000001", bucket: "60000" }, { start: "0x10", end: "1e5", bucket: "6e4" },
  { start: "1.5", end: "120001.5", bucket: "60000" }, { start: "1000", window: "bogus", end: "200000" },
]
out.queries = queries.map(q => JSON.stringify(ts.parseTimeseriesQuery(q, 10_000_000)))
const memRet = { kind: "memory", held: 9, capacity: 9, oldestTimestamp: 1_000_000 }
const sqlRet = { kind: "sqlite", held: 2, retentionDays: 7, dbPath: "/tmp/t.db", dbBytes: 4096, oldestTimestamp: null }
out.timeseries = {
  mixed: JSON.stringify(ts.buildTimeseries(datasets.mixed!, { start: 1_000_000, end: 1_001_000, bucketMs: 300 }, { retention: memRet, now: 2_000_000 }, overrides)),
  spread: JSON.stringify(ts.buildTimeseries(datasets.spread!, { start: 2_960_000.5, end: 3_000_500, bucketMs: 9_999.5 }, { retention: sqlRet, now: 3_000_000 + 7 * 86_400_000 })),
  limit: JSON.stringify(ts.buildTimeseries(datasets.routes!, { start: 1_999_000, end: 2_001_000, bucketMs: 1000 }, { limitReached: true })),
  empty: JSON.stringify(ts.buildTimeseries([], { start: 0, end: 120_000, bucketMs: 60_000 }, { retention: { kind: "memory", held: 1, capacity: 5, oldestTimestamp: 50 }, now: 1 })),
}

// Pricing settings and the overrides file.
store.resetPricingOverridesCache()
store.setPricingOverride("  My-Model[1m] ", store.validatePricingUpdate({ inputPerMTok: 0.1, outputPerMTok: 2 }))
store.setPricingOverride("42", store.validatePricingUpdate({ inputPerMTok: 1e-7, outputPerMTok: 1e21, cacheWritePerMTok: 3 }))
out.pricingFile = readFileSync(process.env.MERIDIAN_PRICING_CONFIG!, "utf-8")
out.pricingSettings = JSON.stringify({ builtin: pricing.BUILTIN_MODEL_PRICING, overrides: store.getPricingOverrides() })
writeFileSync(process.env.MERIDIAN_PRICING_CONFIG!, '{"b":{"inputPerMTok":1,"outputPerMTok":2},"7":{"inputPerMTok":3,"outputPerMTok":4},"B[1m]":{"inputPerMTok":5,"outputPerMTok":6},"bad":{"inputPerMTok":"x"},"b":{"inputPerMTok":9,"outputPerMTok":9,"cacheReadPerMTok":null}}')
store.resetPricingOverridesCache()
out.pricingParsed = JSON.stringify(store.getPricingOverrides())

// Free resets and cached facts.
const now = Date.UTC(2026, 11, 1, 12, 0, 0)
const H = 3_600_000
const grants = (gs: unknown[], extra: Record<string, unknown> = {}) => ({ eligible: true, grants: gs, ...extra })
const freeCases: [string, unknown, unknown][] = [
  ["full usable", grants([{ id: "full-reset-2611", resetsLeft: 2, expiresAt: now + 3 * 24 * H, usableNow: true }]), undefined],
  ["fable known", grants([{ id: "launch-2610-fable", kind: "fable", resetsLeft: 1, expiresAt: now + 5 * H, usableNow: true, percentUsed: { seven_day_overage_included: 0.4 }, clears: ["five_hour"], description: "Fable launch" }]), undefined],
  ["fable stale", grants([{ id: "launch-2610-fable-6mo", resetsLeft: 1, usableNow: true }]), { stale: true, windows: [{ type: "seven_day_fable", utilization: 0.37 }] }],
  ["fable window", grants([{ id: "launch-2610-fable-12mo", resetsLeft: 3, usableNow: true, startsAt: now - 1 }]), { windows: [{ type: "seven_day_fable", utilization: 0.374 }] }],
  ["fable zero", grants([{ id: "launch-2610-fable", resetsLeft: 1, usableNow: false, paused: true }]), { windows: [{ type: "seven_day_fable", utilization: 0 }] }],
  ["fable unknown", grants([{ id: "launch-2610-fable", resetsLeft: 1, usableNow: true }]), undefined],
  ["mixed", grants([
    { id: "u1", kind: "mystery", resetsLeft: 1, description: "Weird <b>", providerType: "x&y", expiresAt: now + 90_000 },
    { id: "full-reset-2611", resetsLeft: 1, usableNow: true, expiresAt: now + 30_000, clears: ["five_hour"] },
    { id: "f2", kind: "full", resetsLeft: 2, usableNow: true, expiresAt: now + 2 * H },
    { id: "f2", kind: "full", resetsLeft: 9 },
    { id: "gone", kind: "full", resetsLeft: 1, expiresAt: now },
    { id: "zero", kind: "full", resetsLeft: 0 },
    { id: "frac", kind: "full", resetsLeft: 1.5 },
    { resetsLeft: 1, providerType: "anon" },
    { id: "u2", resetsLeft: 2 },
    { id: "u3", resetsLeft: 1 },
  ], { nextGrantId: "f2" }), undefined],
  ["not eligible", { eligible: false, grants: [] }, undefined],
  ["no grants", grants([]), undefined],
  ["not object", "x", undefined],
]
// The fixtures of upstream's free-resets-view.test.ts (NOW = 1_794_900_000_000).
{
  const N = 1_794_900_000_000, D = 24 * H
  const grant = (id: string, over: Record<string, unknown> = {}) => ({ id, resetsLeft: 1, expiresAt: N + 112 * D, startsAt: N - 7 * D, paused: false, usableNow: true, ...over })
  const fullGrant = (over: Record<string, unknown> = {}) => grant("full-reset-2611", { expiresAt: N + 24 * D, startsAt: N - 6 * D, kind: "full", providerType: "weekly", clears: ["seven_day", "seven_day_overage_included"], givesBackWeekly: false, description: "Whole-week grant", percentUsed: { seven_day: 100, seven_day_overage_included: 27.5 }, ...over })
  const fableGrant = (id: string, pct: number | undefined, over: Record<string, unknown> = {}) => grant(id, { kind: "fable", providerType: "full", clears: ["seven_day_overage_included"], givesBackWeekly: true, description: "Fable launch grant", ...(pct === undefined ? {} : { percentUsed: { seven_day_overage_included: pct } }), ...over })
  const teamFable = (pct: number) => fableGrant("launch-2610-fable", pct, { clears: ["five_hour", "seven_day_overage_included"], percentUsed: { five_hour: 80, seven_day_overage_included: pct } })
  const SUB1 = { eligible: true, ineligibleReason: null, nextGrantId: "full-reset-2611", grants: [fullGrant(), fableGrant("launch-2610-fable", 0, { expiresAt: N + 12 * D }), fableGrant("launch-2610-fable-12mo", 0, { expiresAt: N + 300 * D }), fableGrant("launch-2610-fable-6mo", 0, { expiresAt: N + 150 * D })] }
  const LIVE = { stale: false, windows: [] }
  const t: [string, unknown, unknown][] = [
    ["upstream SUB1", SUB1, LIVE],
    ["upstream picks within kind", { ...SUB1, grants: [SUB1.grants[0], fableGrant("launch-2610-fable-6mo", 27.5, { expiresAt: N + 150 * D }), fableGrant("launch-2610-fable", 27.5, { expiresAt: N + 12 * D })] }, LIVE],
    ["upstream team fable", { ...SUB1, grants: [teamFable(27.5)] }, LIVE],
    ["upstream idle team fable", { ...SUB1, grants: [teamFable(0)] }, LIVE],
    ["upstream next within kind", { ...SUB1, nextGrantId: "launch-2610-fable-6mo", grants: [fullGrant(), fableGrant("launch-2610-fable", 5, { expiresAt: N + 12 * D }), fableGrant("launch-2610-fable-6mo", 5)] }, LIVE],
    ["upstream window 0.4", { ...SUB1, nextGrantId: null, grants: [fableGrant("launch-2610-fable", undefined)] }, { stale: false, windows: [{ type: "seven_day_fable", utilization: 0.4 }] }],
    ["upstream stale 60", { ...SUB1, grants: [fableGrant("launch-2610-fable", 60)] }, { stale: true, windows: [] }],
    ["upstream held back", { ...SUB1, grants: [fullGrant({ usableNow: false }), fullGrant({ id: "f-2", startsAt: N + D }), fableGrant("launch-2610-fable", 0.5, { paused: true }), fableGrant("launch-2610-fable-6mo", 0.5)] }, LIVE],
    ["upstream short expiries", { ...SUB1, grants: [fullGrant({ expiresAt: N + 90 * 60_000 }), fableGrant("launch-2610-fable", 3, { expiresAt: N + 59_000 })] }, LIVE],
  ]
  for (const [name, raw, quota] of t) freeCases.push([name, raw, quota])
  ;(globalThis as any).__freeNow = N
}
// toLocaleString depends on the runtime's locale and zone; the golden pins a
// stand-in so the Blood side can inject the same formatter.
const realToLocale = Date.prototype.toLocaleString
Date.prototype.toLocaleString = function () { return `T${this.getTime()}` }
const caseNow = (name: string) => (name.startsWith("upstream") ? (globalThis as any).__freeNow : now)
out.freeResets = freeCases.map(([name, raw, quota]) => [name, raw, quota ?? null, JSON.stringify(free.freeResetView(raw, caseNow(name), quota)), caseNow(name)])
Date.prototype.toLocaleString = realToLocale
out.freeResetNow = now
const outcomes: [number, unknown][] = [
  [200, { result: "reset", cleared: ["five_hour", 3, "seven_day"], resetsLeft: 1 }],
  [200, { result: "reset" }],
  [204, { result: "cooldown" }],
  [200, { result: "" }],
  [200, { result: "odd" }],
  [0, null],
  [500, { error: "boom", indeterminate: true }],
  [404, {}],
]
out.freeOutcomes = outcomes.map(([s, b]) => [s, b, JSON.stringify(free.freeResetOutcomeText(s, b)), JSON.stringify(free.freeResetOutcomeText(s, b, (w: string) => `<${w}>`))])
out.facts = [[null, false], [null, true], ["", true], ["a@b.c", false], ["<x&'\"y>", true]].map(([v, s]) => [v, s, facts.factProvenance(v, s), facts.renderFactValue(v, s), facts.renderFactValue(v, s, "ok")])

console.log(JSON.stringify(out, null, 1))
