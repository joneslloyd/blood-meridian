/**
 * P6 scenarios: profiles, per-request profile selection, and routing.
 *
 * Every scenario writes the same `profiles.json` into the sandbox config dir:
 * two synthetic `oauthToken` profiles, `personal` and `work`, as upstream's
 * tests name them. The tokens are fake strings. OAuth-token profiles hand the
 * token to the CLI as `CLAUDE_CODE_OAUTH_TOKEN` (logged by name only, never
 * by value) and pin `CLAUDE_CONFIG_DIR` to `profiles/<id>/`, whose value the
 * stub does log, so the CLI record shows which profile served each request.
 * They never touch the Keychain, which the sandbox blocks regardless, and
 * the sandbox still blocks every non-loopback connection the profile code
 * might attempt (usage and organisation fetches fail closed).
 */
import type { Scenario, ScenarioFile } from "../lib/scenario"
import { frame, once, type Helpers, type Msg } from "./common"

export const PROFILES_FILE: ScenarioFile = {
  path: "home/.config/meridian/profiles.json",
  content: [
    { id: "personal", oauthToken: "sk-ant-oat01-harness-fake-token-personal" },
    { id: "work", oauthToken: "sk-ant-oat01-harness-fake-token-work" },
  ],
  mode: 0o600,
}

const json = { "content-type": "application/json" }
const get = (path: string, headers: Record<string, string> = {}) => ({ method: "GET", path, headers })
const post = (path: string, body: unknown, headers: Record<string, string> = {}) => ({ method: "POST", path, headers: { ...json, ...headers }, body })
const postRaw = (path: string, rawBody: string) => ({ method: "POST", path, headers: json, rawBody })
const none = {}

export function buildProfileScenarios(h: Helpers, reseed: (name: string) => void): Scenario[] {
  const out: Scenario[] = []
  const ok = (text = "ok") => once(frame([h.assistantMessage([{ type: "text", text }])] as Msg[], text))
  const message = (content: string, headers: Record<string, string> = {}) =>
    post("/v1/messages", { model: "claude-sonnet-4-5", max_tokens: 64, stream: false, messages: [{ role: "user", content }] }, headers)

  {
    reseed("profiles-admin-routes")
    const SW = "profile-switch-integration.test.ts"
    out.push({
      name: "profiles-admin-routes",
      task: "P6",
      description: "Profile JSON routes with two profiles: list, health, switch active (and back), unknown profile 400, rename validation and the read-only refusal, routing settings, and /health naming the active profile.",
      sources: [
        `${SW} :: Profile switch API › GET /profiles/list returns all profiles with active status`,
        `${SW} :: Profile switch API › POST /profiles/active switches profile`,
        `${SW} :: Profile switch API › GET /profiles/list reflects switched profile`,
        `${SW} :: Profile switch API › POST /profiles/active rejects unknown profile`,
        `${SW} :: Profile rename API › POST /profiles/rename requires both names`,
        `${SW} :: Profile rename API › POST /profiles/rename rejects a malformed body`,
        `${SW} :: Profile rename API › POST /profiles/rename refuses when credentials are read-only`,
        "routing-settings-routes.test.ts :: routing settings route › with no env var set, reports the saved values and no env source",
        "E2E.md :: P1: Profile List & Auth Status",
        "E2E.md :: P2: Profile Switch via API",
        "E2E.md :: P7: Profile Invalid Profile Rejection",
        "E2E.md :: P9: Profile Health Reflects Active",
      ],
      files: [PROFILES_FILE],
      requests: [
        get("/profiles/list"),
        get("/profiles/health"),
        get("/health"),
        post("/profiles/active", { profile: "work" }),
        get("/profiles/list"),
        get("/health"),
        post("/profiles/active", { profile: "nonexistent" }),
        post("/profiles/rename", { from: "personal" }),
        postRaw("/profiles/rename", "{ not json"),
        post("/profiles/rename", { from: "personal", to: "renamed" }),
        get("/settings/api/routing"),
        post("/profiles/active", { profile: "personal" }),
        get("/profiles/list"),
      ],
      cli: Array(13).fill(none),
    })
  }

  {
    reseed("profiles-header-selection")
    const SW = "profile-switch-integration.test.ts"
    out.push({
      name: "profiles-header-selection",
      task: "P6",
      description: "x-meridian-profile overrides the active profile per request without changing it; the same messages on the other profile start a fresh session.",
      sources: [
        `${SW} :: Profile-scoped request routing › x-meridian-profile header overrides active profile`,
        "E2E.md :: P4: Profile Request Routing",
        "E2E.md :: P5: Profile Per-Request Header Override",
        "E2E.md :: P6: Profile Session Isolation",
      ],
      files: [PROFILES_FILE],
      requests: [
        message("session isolation test e2e-p6", { "x-request-id": "harness-req-profile-default" }),
        message("session isolation test e2e-p6", { "x-meridian-profile": "work", "x-request-id": "harness-req-profile-work" }),
        get("/profiles/list"),
        post("/profiles/active", { profile: "work" }),
        message("session isolation test e2e-p6", { "x-request-id": "harness-req-profile-active-work" }),
      ],
      cli: [ok("ok from personal"), ok("ok from work"), none, none, ok("ok from work again")],
    })
  }

  {
    reseed("profiles-pinned-strict")
    const SRC = "pinned-profile-strict.test.ts :: a pinned request never reaches another account"
    out.push({
      name: "profiles-pinned-strict",
      task: "P6",
      description: "Priority routing (work, personal): a pin naming no profile is a 400 unknown_profile with no spawn (messages, /auth/refresh, /v1/design); a pin on a real profile is served there.",
      sources: [
        `${SRC} › refuses a pin naming no profile instead of serving it from the first one`,
        `${SRC} › serves a pin on the profile it names`,
        `${SRC} › refuses a token refresh pinned to a profile that does not exist`,
        `${SRC} › refuses a design request pinned to a profile that does not exist`,
      ],
      serverEnv: { MERIDIAN_ROUTING: "priority", MERIDIAN_PROFILE_ORDER: "work,personal", MERIDIAN_DEFAULT_PROFILE: "work" },
      files: [PROFILES_FILE],
      requests: [
        { ...message("hello", { "x-meridian-profile": "no-such-profile" }), body: { model: "claude-sonnet-4-5", max_tokens: 128, stream: false, messages: [{ role: "user", content: "hello" }] } },
        { ...message("hello", { "x-meridian-profile": "personal" }), body: { model: "claude-sonnet-4-5", max_tokens: 128, stream: false, messages: [{ role: "user", content: "hello" }] } },
        { method: "POST", path: "/auth/refresh", headers: { "x-meridian-profile": "no-such-profile" } },
        { method: "POST", path: "/v1/design/mcp", headers: { ...json, "x-meridian-profile": "no-such-profile" }, rawBody: "{}" },
      ],
      cli: [none, ok("ok from personal"), none, none],
    })
  }

  {
    reseed("profiles-sticky-routing")
    const SRC = "sticky-routing-integration.test.ts :: Integration: sticky profile routing (#383)"
    const oc = (session: string, extra: Record<string, string> = {}) =>
      post("/v1/messages", { model: "claude-sonnet-4-5", max_tokens: 64, stream: false, messages: [{ role: "user", content: `hello from ${session}` }] },
        { "x-api-key": "dummy", "x-opencode-session": session, "user-agent": "opencode/1.0.0", ...extra })
    const sessions = ["sess-a", "sess-b", "sess-c", "sess-d", "sess-e", "sess-f"]
    out.push({
      name: "profiles-sticky-routing",
      task: "P6",
      description: "MERIDIAN_ROUTING=sticky: six sessions spread across both profiles by hash, a repeat of two stays on its arm, the header still wins, and a subagent with the same session header shares its parent's arm.",
      sources: [
        `${SRC} › sticky: sessions distribute across profiles and stay sticky`,
        `${SRC} › sticky: x-meridian-profile header still wins`,
        `${SRC} › sticky: subagent requests with the same session header share the arm`,
      ],
      serverEnv: { MERIDIAN_ROUTING: "sticky", MERIDIAN_PASSTHROUGH: "0" },
      files: [PROFILES_FILE],
      requests: [
        ...sessions.map((s) => oc(s)),
        oc("sess-a"), oc("sess-b"),
        oc("sess-a", { "x-meridian-profile": "personal" }),
        oc("sess-c", { "x-meridian-source": "subagent-scout" }),
      ],
      cli: Array(10).fill(0).map(() => ok()),
    })
  }

  {
    reseed("profiles-active-routing-golden")
    out.push({
      name: "profiles-active-routing-golden",
      task: "P6",
      description: "Default (active) routing: every session lands on the first profile.",
      sources: ["sticky-routing-integration.test.ts :: Integration: sticky profile routing (#383) › GOLDEN: without MERIDIAN_ROUTING every session lands on the first profile (current behavior)"],
      serverEnv: { MERIDIAN_PASSTHROUGH: "0" },
      files: [PROFILES_FILE],
      requests: ["sess-a", "sess-b", "sess-c"].map((session) =>
        post("/v1/messages", { model: "claude-sonnet-4-5", max_tokens: 64, stream: false, messages: [{ role: "user", content: `hello from ${session}` }] },
          { "x-api-key": "dummy", "x-opencode-session": session, "user-agent": "opencode/1.0.0" })),
      cli: [ok(), ok(), ok()],
    })
  }

  return out
}
