/**
 * Admin and probe routes (docs/routes.md). `admin-routes-ported` covers the
 * routes Blood Meridian already answers itself (P3), and is expected to pass
 * once its auth facts arrive from P6 (`/health` is `degraded` until then).
 * The others reach routes still answered `501` by Blood Meridian; they are
 * the definition of done for the task routes.md names.
 */
import type { Scenario, ScenarioRequest } from "../lib/scenario"
import { frame, once, type Helpers, type Msg } from "./common"

const json = { "content-type": "application/json" }
const get = (path: string, headers: Record<string, string> = {}): ScenarioRequest => ({ method: "GET", path, headers })

export function buildAdminScenarios(h: Helpers, reseed: (name: string) => void): Scenario[] {
  const out: Scenario[] = []

  {
    reseed("admin-routes-ported")
    const requests: ScenarioRequest[] = [
      get("/livez"),
      get("/readyz"),
      get("/health"),
      { method: "HEAD", path: "/health" },
      get("/inflight"),
      get("/", { accept: "application/json" }),
      { method: "OPTIONS", path: "/v1/messages", headers: { origin: "http://example.test", "access-control-request-method": "POST", "access-control-request-headers": "content-type, x-api-key" } },
      { method: "POST", path: "/v1/sessions/harness-unknown-key/cancel" },
      { method: "POST", path: "/v1/sessions/harness-unknown-key/cache-beat" },
      get("/antigravity/v1/models"),
      get("/health/"),
      get("/no/such/route"),
      { method: "POST", path: "/drain", headers: json, body: {} },
      get("/inflight"),
      { method: "POST", path: "/drain", headers: json, rawBody: "{ not json" },
      { method: "DELETE", path: "/drain" },
      get("/inflight"),
    ]
    out.push({
      name: "admin-routes-ported",
      task: "P3",
      description: "The routes docs/routes.md lists as ported, with no traffic: probes, /health (GET and HEAD), /inflight, the JSON landing, CORS preflight, session cancel and cache-beat for an unknown key, the disabled Antigravity provider, strict trailing slashes and the catch-all, and a restart drain started, refused a malformed body, and ended.",
      sources: [
        "drain.test.ts :: POST /drain",
        "inflight.test.ts :: InflightRegistry › is empty, with every reported upstream at zero, once everything ends",
        "proxy-health-degraded.test.ts",
        "E2E.md :: E12: Health Check",
        "E2E.md :: E16: Error Handling",
        "src/proxy/server.ts",
      ],
      requests,
      cli: requests.map(() => ({})),
    })
  }

  {
    reseed("admin-session-routes")
    const requests: ScenarioRequest[] = [
      { method: "POST", path: "/v1/messages", headers: { ...json, "x-opencode-session": "oc-admin-1", "x-request-id": "harness-req-admin-1" }, body: { model: "claude-sonnet-4-5", max_tokens: 64, stream: false, messages: [{ role: "user", content: "hello" }] } },
      get("/v1/sessions/recover"),
      get("/v1/sessions/oc-admin-1/recover"),
      get("/v1/sessions/harness-unknown-key/recover"),
      get("/v1/sessions/00000000-0000-4000-8000-000000000000/context-usage"),
    ]
    out.push({
      name: "admin-session-routes",
      task: "P1",
      description: "Session recovery and context-usage routes after one keyed request: the recover listing, recovery commands for a known and an unknown key, and context usage for an unknown SDK session.",
      sources: ["proxy-session-recovery.test.ts", "proxy-context-usage-store.test.ts", "E2E.md :: E29: Context Usage Endpoint"],
      requests,
      cli: [once(frame([h.assistantMessage([{ type: "text", text: "Hello" }])] as Msg[], "Hello")), {}, {}, {}, {}],
    })
  }

  {
    reseed("admin-upstream-reachability")
    const put = (body: unknown): ScenarioRequest => ({ method: "PUT", path: "/upstream-reachability", headers: json, body })
    const requests: ScenarioRequest[] = [
      put({ upstream: "claude", state: "unreachable" }),
      get("/readyz"),
      get("/health"),
      put({ upstream: "claude", state: null }),
      get("/readyz"),
      put({ upstream: "chatgpt", state: "ok" }),
      put({ upstream: "claude", state: "sideways" }),
      { method: "PUT", path: "/upstream-reachability", headers: json, rawBody: "{ not json" },
      put({ upstream: "claude", state: "ok" }),
      get("/health"),
    ]
    out.push({
      name: "admin-upstream-reachability",
      task: "P4",
      description: "PUT /upstream-reachability forcing claude unreachable, clearing it, and its validation errors, with /readyz and /health reflecting the override.",
      sources: ["upstream-reachability-routes.test.ts", "upstream-reachability.test.ts"],
      requests,
      cli: requests.map(() => ({})),
    })
  }

  return out
}
