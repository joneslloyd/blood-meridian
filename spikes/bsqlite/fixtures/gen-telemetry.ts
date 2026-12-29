// Builds a telemetry.db through upstream's own createSqliteStores (libsql),
// so the schema, migrations, pragmas and INSERT come from Meridian itself.
//
// Usage: NODE_PATH=fixtures/node_modules bun fixtures/gen-telemetry.ts OUT_DIR [ROWS]
// OUT_DIR must be a temp directory. HOME and MERIDIAN_CONFIG_DIR are pointed
// into it so nothing upstream touches ~/.config/meridian.
import { mkdirSync } from "node:fs"
import { join, resolve } from "node:path"

const out = resolve(process.argv[2] ?? "")
if (!process.argv[2] || !out.includes("/T/") && !out.startsWith("/tmp/") && !out.startsWith("/private/tmp/"))
  throw new Error(`refusing non-temp output dir: ${out}`)
const rows = Number(process.argv[3] ?? 50)
mkdirSync(join(out, "config"), { recursive: true })
process.env.HOME = out
process.env.MERIDIAN_CONFIG_DIR = join(out, "config")

const { createSqliteStores } = await import("../../../upstream/src/telemetry/sqlite.ts")
const dbPath = join(out, "telemetry.db")
const stores = createSqliteStores(dbPath, 7)
const now = Date.now()
for (let i = 0; i < rows; i++) {
  stores.telemetry.record({
    requestId: `req-${String(i).padStart(4, "0")}`,
    timestamp: now - (rows - i) * 1000,
    adapter: i % 2 ? "opencode" : "claude-code",
    requestSource: i % 10 === 9 ? "cache-keepalive" : undefined,
    model: i % 3 ? "claude-sonnet-5-5" : "claude-opus-5-5",
    requestModel: "sonnet",
    resolvedModel: i % 3 ? "claude-sonnet-5-5" : undefined,
    mode: i % 4 ? "stream" : "non-stream",
    isResume: i % 2 === 0,
    isPassthrough: i % 5 === 0,
    lineageType: i % 2 ? "continuation" : "new",
    hasDeferredTools: i % 3 === 0 ? true : i % 3 === 1 ? false : undefined,
    deferredToolCount: i % 3 === 0 ? 2 : undefined,
    toolCount: 7,
    discoveredTools: i % 6 === 0 ? ["Read", "Bash", "café ☕"] : undefined,
    sessionDiscoveredCount: 1,
    messageCount: i + 1,
    sdkSessionId: `sdk-${i % 4}`,
    status: i % 11 === 10 ? 529 : 200,
    queueWaitMs: 1.5,
    sessionQueueWaitMs: 0.25,
    sdkQueueWaitMs: 0,
    proxyOverheadMs: 3.75,
    ttfbMs: i % 7 ? 120.5 + i : null,
    upstreamDurationMs: 900 + i,
    totalDurationMs: 905.125 + i,
    contentBlocks: 2,
    textEvents: 10,
    error: i % 11 === 10 ? "overloaded" : null,
    inputTokens: 1000 + i,
    outputTokens: 200 + i,
    cacheReadInputTokens: 5000,
    cacheCreationInputTokens: i % 2 ? 100 : undefined,
    cacheHitRate: 0.83,
    profileId: i % 2 ? "profile-a" : "profile-b",
    envelopeViolations: i % 8 === 0 ? ["missing_x"] : undefined,
    routeKind: i % 3 ? "primary" : undefined,
    routeGroupId: i % 3 ? `grp-${i}` : undefined,
    routeAttempt: i % 3 ? 1 : undefined,
    routeRefusedBucket: undefined,
    reasoningOutputTokens: i % 2 ? 42 : undefined,
    fallbackFromModel: undefined,
  } as never)
}
stores.diagnostics.session("session started", "req-0000")
stores.diagnostics.lineage("lineage diverged", "req-0001")
stores.diagnostics.error("upstream 529")
const recent = stores.telemetry.getRecent({ limit: 3 })
const last = stores.telemetry.getLastForSession("sdk-1")
console.log(JSON.stringify({
  dbPath,
  size: stores.telemetry.size,
  describe: stores.telemetry.describe(),
  recentIds: recent.map(r => r.requestId),
  lastForSdk1: last?.requestId,
  logs: stores.diagnostics.getRecent({ limit: 5 }).map(l => l.message),
}))
stores.close()
