/**
 * P7 scenarios: telemetry JSON routes, `/metrics`, the settings read routes,
 * and the server-rendered pages, after real traffic.
 *
 * Each telemetry scenario first sends two model requests (one streamed, one
 * not, the E11 procedure's "after requests") so the store holds rows, then
 * reads every route. `delayMs` on the first read lets rows recorded after
 * the response land. The persisted variant runs with
 * `MERIDIAN_TELEMETRY_PERSIST=1`, so `telemetry.db` appears in the state and
 * is compared by content (lib/sqlite.ts).
 */
import type { Scenario, ScenarioRequest } from "../lib/scenario"
import { frame, once, type Helpers, type Msg } from "./common"
import { PROFILES_FILE } from "./scenarios-profiles"

const json = { "content-type": "application/json" }
const get = (path: string, headers: Record<string, string> = {}): ScenarioRequest => ({ method: "GET", path, headers })
const html = (path: string) => get(path, { accept: "text/html,application/xhtml+xml" })
const none = {}

/** The telemetry and metrics read routes (docs/routes.md rows 14 to 20 and 45). */
export const TELEMETRY_READS: ScenarioRequest[] = [
  { ...get("/telemetry/requests"), delayMs: 500 },
  get("/telemetry/requests?limit=1"),
  get("/telemetry/requests?model=claude-sonnet-4-5"),
  get("/telemetry/requests?hops=1"),
  get("/telemetry/routes"),
  get("/telemetry/retention"),
  get("/telemetry/summary"),
  get("/telemetry/summary?window=3600000"),
  get("/telemetry/timeseries"),
  get("/telemetry/logs"),
  get("/telemetry/logs?category=token"),
  get("/metrics"),
]

export function buildTelemetryScenarios(h: Helpers, reseed: (name: string) => void): Scenario[] {
  const out: Scenario[] = []
  const traffic = (): { requests: ScenarioRequest[]; cli: any[] } => ({
    requests: [
      { method: "POST", path: "/v1/messages", headers: { ...json, "x-request-id": "harness-req-telemetry-1" }, body: { model: "claude-sonnet-4-5", max_tokens: 64, stream: false, messages: [{ role: "user", content: "ping" }] } },
      { method: "POST", path: "/v1/messages", headers: { ...json, "x-request-id": "harness-req-telemetry-2" }, body: { model: "claude-sonnet-4-5", max_tokens: 64, stream: true, messages: [{ role: "user", content: "pong" }] } },
    ],
    cli: [
      once(frame([h.assistantMessage([{ type: "text", text: "Done." }])] as Msg[], "Done.")),
      once(frame([h.messageStart(), h.textBlockStart(0), h.textDelta(0, "ok"), h.blockStop(0), h.messageDelta(), h.messageStop(), h.assistantMessage([{ type: "text", text: "ok" }])] as Msg[], "ok")),
    ],
  })
  const sources = [
    "telemetry-routes.test.ts :: Telemetry routes › GET /telemetry/requests returns recent metrics as JSON",
    "telemetry-routes.test.ts :: Telemetry routes › GET /telemetry/requests respects limit param",
    "telemetry-routes.test.ts :: Telemetry routes › GET /telemetry/requests filters by model",
    "telemetry-routes.test.ts :: Telemetry routes › GET /telemetry/requests?hops=1 returns the raw per-account attempts",
    "telemetry-routes.test.ts :: Telemetry routes › GET /telemetry/routes honours the window and is empty when nothing is in it",
    "telemetry-routes.test.ts :: Telemetry routes › GET /telemetry/retention says what the store actually holds",
    "telemetry-routes.test.ts :: Telemetry routes › GET /telemetry/summary returns aggregate stats",
    "telemetry-routes.test.ts :: Telemetry routes › GET /telemetry/summary respects window param",
    "telemetry-routes.test.ts :: Telemetry routes › GET /telemetry/logs filters by token category",
    "telemetry-routes.test.ts :: Telemetry routes › GET /metrics returns Prometheus format with correct content type",
    "telemetry-timeseries.test.ts",
    "E2E.md :: E11: Telemetry",
  ]

  for (const persist of [false, true]) {
    const name = `telemetry-json-${persist ? "persisted" : "memory"}`
    reseed(name)
    const t = traffic()
    out.push({
      name,
      task: "P7",
      description: `Two model requests, then every telemetry JSON route and /metrics, with telemetry ${persist ? "persisted to telemetry.db (MERIDIAN_TELEMETRY_PERSIST=1), compared by content" : "in memory (MERIDIAN_TELEMETRY_PERSIST=0)"}.`,
      sources: persist ? [...sources, "telemetry-sqlite.test.ts", "telemetry-settings-routes.test.ts :: telemetry config precedence › puts the database inside MERIDIAN_CONFIG_DIR, not beside another instance's"] : sources,
      ...(persist ? { serverEnv: { MERIDIAN_TELEMETRY_PERSIST: "1" } } : {}),
      requests: [...t.requests, ...TELEMETRY_READS, get("/settings/api/telemetry")],
      cli: [...t.cli, ...TELEMETRY_READS.map(() => none), none],
    })
  }

  {
    reseed("telemetry-empty")
    out.push({
      name: "telemetry-empty",
      task: "P7",
      description: "Telemetry routes and /metrics on an empty store.",
      sources: [
        "telemetry-routes.test.ts :: Telemetry routes › GET /metrics returns 200 with valid output when store is empty",
        "telemetry-routes.test.ts :: Telemetry routes › GET /telemetry/retention reports an empty store as bounding nothing",
        "telemetry-prometheus.test.ts :: renderPrometheusMetrics › returns valid output for empty store",
      ],
      requests: TELEMETRY_READS.map((r) => ({ ...r, delayMs: undefined })),
      cli: TELEMETRY_READS.map(() => none),
    })
  }

  {
    reseed("settings-api-read")
    const routes = ["features", "routing", "telemetry", "updates", "header", "chatgpt", "layout", "claude-executable", "transcripts", "pricing"]
    out.push({
      name: "settings-api-read",
      task: "P7",
      description: "Every GET /settings/api/* route on a fresh config dir (features and claude-executable for P4 and P2, routing for P6, chatgpt for L2, the rest P7).",
      sources: [
        "telemetry-settings-routes.test.ts :: telemetry settings routes › reports saved, wanted and effective separately",
        "routing-settings-routes.test.ts :: routing settings route › reports nothing saved as null",
        "update-settings-routes.test.ts :: update settings routes › reports the running version, and is off until asked",
        "header-settings-routes.test.ts :: defaults off, exposes the OS name only to settings, and prevents cached consent",
        "claude-executable-settings.test.ts",
      ],
      requests: routes.map((r) => get(`/settings/api/${r}`)),
      cli: routes.map(() => none),
    })
  }

  {
    reseed("dashboard-pages")
    const pages = ["/", "/telemetry", "/profiles", "/providers", "/settings", "/plugins", "/telemetry/icon.svg"]
    out.push({
      name: "dashboard-pages",
      task: "P7",
      description: "The server-rendered pages (landing, telemetry, profiles, providers, settings, plugins) and the telemetry icon, with two profiles configured; also the providers JSON the pages poll.",
      sources: [
        "telemetry-routes.test.ts :: Telemetry routes › GET /telemetry returns HTML dashboard",
        "telemetry-icon.test.ts",
        "landing-selection-click.test.ts",
        "settings-page-env-lines.test.ts",
        "E2E.md :: Responsive contained/wide pages",
      ],
      files: [PROFILES_FILE],
      requests: [...pages.map(html), get("/providers/status"), get("/providers/view"), get("/", { accept: "application/json" })],
      cli: [...pages.map(() => none), none, none, none],
    })
  }

  return out
}
