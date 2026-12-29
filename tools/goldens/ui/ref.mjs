// Reference outputs for the Blood port of Meridian's server-rendered pages.
//
// Run with node (not bun): production Meridian is `node dist/cli.js`, and the
// pages embed client functions through Function.prototype.toString(), whose
// text is the bundled dist source. Bun's runtime transpiler prints the same
// functions differently, so only the built dist gives production's bytes.
//
//   TZ=UTC HOME="$(mktemp -d)" node tools/goldens/ui/ref.mjs "$PWD/upstream" > /tmp/ui-ref.json
//
// The dist bundle does not export the page constants, so this copies
// upstream/dist into a temporary directory, appends an export line to each
// chunk that defines one, and imports the copies. upstream/ is never written.
import { cpSync, mkdtempSync, readdirSync, readFileSync, appendFileSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { pathToFileURL } from "node:url"

const UP = process.argv[2]
if (!UP) throw new Error("usage: node ref.mjs <upstream dir>")
for (const k of Object.keys(process.env)) if (k.startsWith("MERIDIAN_") || k.startsWith("CLAUDE_PROXY_")) delete process.env[k]

const work = mkdtempSync(join(tmpdir(), "blood-meridian-ui-ref-"))
cpSync(join(UP, "dist"), join(work, "dist"), { recursive: true })
symlinkSync(join(UP, "node_modules"), join(work, "node_modules"))
writeFileSync(join(work, "package.json"), JSON.stringify({ type: "module" }))
process.env.MERIDIAN_CONFIG_DIR = join(work, "config")

const chunks = readdirSync(join(work, "dist")).filter(f => f.endsWith(".js"))
const texts = Object.fromEntries(chunks.map(f => [f, readFileSync(join(work, "dist", f), "utf8")]))

// Where the bundle defines `name` (possibly renamed `name2`), and the lazy
// __esm initialiser that assigns it, if any.
function locate(name) {
  const re = new RegExp(`(^var |^  |^\`, |^\\}, |\`, )(${name}\\d*) = |^(?:async )?function (${name}\\d*)\\(`, "m")
  for (const f of chunks) {
    const t = texts[f]
    const m = re.exec(t)
    if (!m) continue
    const actual = m[2] ?? m[3]
    let init = null
    if (m[1] === "  ") {
      const before = t.slice(0, m.index)
      const inits = [...before.matchAll(/^var (init_\w+) = __esm\(/gm)]
      init = inits.length ? inits[inits.length - 1][1] : null
    }
    return { file: f, actual, init }
  }
  throw new Error(`not found in dist: ${name}`)
}

const wanted = [
  "themeCss", "meridianLogoSvg", "profileBarCss", "profileBarHtml", "profileBarJs",
  "landingHtml", "dashboardHtml", "profilePageHtml", "providerPageHtml", "settingsPageHtml",
  "providerViewCss", "providerSetupJs",
  "renderLoginPage", "renderLoginCallbackPage", "renderCliDashboard",
  "providerOverview", "providerSetupHtml", "settingRowHtml", "envOverrideText",
  "withPageLayout", "resolvePageLayout",
  "formatResetCountdown", "computeWeeklyPace", "classifyUtilization", "WINDOW_LABELS",
]
const located = Object.fromEntries(wanted.map(n => [n, locate(n)]))
const perFile = {}
for (const [n, l] of Object.entries(located)) {
  (perFile[l.file] ??= []).push(`${l.actual} as __ui_${n}`)
  if (l.init) perFile[l.file].push(`${l.init} as __ui_init_${n}`)
}
for (const [f, names] of Object.entries(perFile)) appendFileSync(join(work, "dist", f), `\nexport { ${[...new Set(names)].join(", ")} };\n`)

const U = {}
for (const f of Object.keys(perFile)) {
  const mod = await import(pathToFileURL(join(work, "dist", f)).href)
  for (const [k, v] of Object.entries(mod)) if (k.startsWith("__ui_init_")) v()
  for (const [k, v] of Object.entries(mod)) if (k.startsWith("__ui_") && !k.startsWith("__ui_init_")) U[k.slice(5)] = v
}
for (const n of wanted) if (U[n] === undefined) throw new Error(`unresolved: ${n}`)

const out = { tz: process.env.TZ ?? null, located }

out.assets = {
  THEME_CSS: U.themeCss,
  MERIDIAN_LOGO_SVG: U.meridianLogoSvg,
  PROFILE_BAR_CSS: U.profileBarCss,
  PROFILE_BAR_HTML: U.profileBarHtml,
  PROFILE_BAR_JS: U.profileBarJs,
  LANDING_HTML: U.landingHtml,
  DASHBOARD_HTML: U.dashboardHtml,
  PROFILE_PAGE_HTML: U.profilePageHtml,
  PROVIDER_PAGE_HTML: U.providerPageHtml,
  SETTINGS_PAGE_HTML: U.settingsPageHtml,
  PROVIDER_VIEW_CSS: U.providerViewCss,
  PROVIDER_SETUP_JS: U.providerSetupJs,
  ICON_SVG: readFileSync(join(UP, "assets", "icon.svg"), "utf8"),
}

// --- page layout -------------------------------------------------------------
out.layout = {
  resolve: [["wide", undefined], ["wide", "wide"], ["WIDE", "WIDE"], ["full", "full"], ["", ""], ["contained", "contained"]]
    .map(([label, v]) => [label, U.resolvePageLayout(v)]),
  wide: Object.fromEntries(["LANDING_HTML", "DASHBOARD_HTML", "PROFILE_PAGE_HTML", "PROVIDER_PAGE_HTML", "SETTINGS_PAGE_HTML"]
    .map(k => [k, U.withPageLayout(out.assets[k], "wide")])),
  odd: ["<HTML>", "<html", "<htmlx>", "x<html\tlang=en><html>", "<p>no root</p>", "<Html\n>"].map(s => [s, U.withPageLayout(s, "wide")]),
}
out.layout.resolve[0][0] = null

// --- login pages ---------------------------------------------------------------
const loginCases = [
  { next: "/" },
  { next: "/profiles?tab=a&b=\"c\"<'d'>", error: "That key was not accepted." },
  { next: "/settings", error: "" },
  { next: "/x", error: "<b>&amp;</b> 'q' \"r\"" },
]
out.login = loginCases.map(p => ({ params: p, html: U.renderLoginPage(p) }))
const callbackCases = [
  { ok: true, profileId: "work" },
  { ok: true, profileId: "<i>a&b</i>" },
  { ok: true },
  { ok: true, okMessage: "ChatGPT seat <x> connected." },
  { ok: true, okMessage: "" },
  { ok: false, message: "State mismatch & <expired>" },
  { ok: false },
  { ok: false, message: "" },
  { ok: true, profileId: "p", backHref: "http://127.0.0.1:3456/profiles?a=1&b=2" },
]
out.callback = callbackCases.map(p => ({ params: p, html: U.renderLoginCallbackPage(p) }))

// --- settings rows ------------------------------------------------------------
const envCases = [
  [{ name: "MERIDIAN_TELEMETRY_RETENTION_DAYS", value: "30", secret: false }, "30 days", "14 days"],
  [{ name: "MERIDIAN_ROUTING", value: "priority", secret: false }, "priority", null],
  [null, "7 days", "7 days"],
  [{ value: "30" }, "30 days", null],
  [{ name: "", value: "30" }, "30 days", null],
  [{ name: "MERIDIAN_API_KEY", value: null, secret: true }, null, null],
  [{ name: "MERIDIAN_HOOK_TOKEN", value: "s3cr3t-value", secret: true }, null, null],
  [{ name: "MERIDIAN_TELEMETRY_PERSIST", value: "", secret: false, use: "value" }, "memory", "SQLite"],
  [{ name: "MERIDIAN_TELEMETRY_RETENTION_DAYS", value: "abc", secret: false, use: "ignored" }, "14 days", "14 days"],
  [{ name: "MERIDIAN_TELEMETRY_SIZE", value: "", secret: false, use: "ignored" }, "3,000 rows", "3,000 rows"],
  [{ name: "MERIDIAN_TELEMETRY_RETENTION_DAYS", value: "", secret: false, use: "ignored" }, "7 days", null],
  [{ name: "MERIDIAN_X", value: null, use: "ignored" }, null, null],
  [{ name: "MERIDIAN_X", value: "v", secret: true, use: "ignored" }, null, ""],
  [{ name: "MERIDIAN_TELEMETRY_SIZE", value: "lots", secret: false, use: "default" }, "1,000 rows", "3,000 rows"],
  [{ name: "MERIDIAN_DIAGNOSTIC_LOG_SIZE", value: "", secret: false, use: "default" }, "500 entries", null],
  [{ name: "MERIDIAN_Y", value: null, use: "default" }, null, null],
  [{ name: "MERIDIAN_Y", value: null }, "", ""],
  [{ name: "MERIDIAN_Z", secret: true, use: "default" }, "on", "off"],
]
out.envOverride = envCases.map(([s, i, v]) => ({ source: s, inUse: i, saved: v, text: U.envOverrideText(s, i, v) }))
const rowCases = [
  { label: "Retention", controlHtml: "<input id=\"r\" type=\"number\"> days" },
  { label: "A & <b>", controlHtml: "<select></select>", desc: "Keep \"rows\" <here> & 'there'", statusHtml: ["now: <b>1</b>", "", "second"], envText: "In use: x & y", forId: "id\"<" },
  { label: "L", controlHtml: "", desc: "", statusHtml: [], envText: "", forId: "" },
  { label: "L", controlHtml: "c", desc: null, envText: null },
]
out.settingRow = rowCases.map(r => ({ row: r, html: U.settingRowHtml(r) }))

// --- provider overview --------------------------------------------------------
const disabled = (id) => ({ id, name: { claude: "Claude", antigravity: "Antigravity", chatgpt: "ChatGPT" }[id], enabled: false, status: "disabled", endpoint: id === "antigravity" ? "/antigravity/v1/messages" : "/v1/messages", accounts: [] })
const T0 = Date.UTC(2026, 11, 29, 9, 5, 3)
const sample = { fetchedAt: T0, providers: [
  { ...disabled("claude"), enabled: true, status: "healthy", activity: { requests: 1234567, errors: 3, inputTokens: 10500, outputTokens: 2, cacheReadTokens: 0 },
    accounts: [
      { id: "<script>alert(1)</script>", fetchedAt: T0, windows: [{ type: "five_hour", utilization: 0.25, resetsAt: T0 + 3600000 }, { type: "seven_day", group: "Max", utilization: 0.861, resetsAt: T0 + 5 * 86400000 }] },
      { id: "second", label: "Second & co", active: true, fetchedAt: T0 - 100000, windows: [{ type: "seven_day_fable", utilization: 0.6, resetsAt: T0 + 7200000 }] },
      { id: "third", error: "usage unavailable", windows: [{ type: "5h", utilization: 1, resetsAt: T0 - 1 }] },
      { id: "fourth", error: "token expired", windows: [] },
      { id: "fifth", fetchedAt: T0, windows: [] },
    ] },
  { ...disabled("antigravity"), enabled: true, status: "unavailable", error: "quota unavailable", models: ["gemini-3-pro-low", "bad<script>", "gemini-3-pro-high"],
    capabilities: [{ name: "Tools", status: "supported", detail: "Client <tools> run" }], accounts: [] },
] }
const served = { ...sample, providers: [...sample.providers, { ...disabled("chatgpt"), enabled: true, status: "healthy", activity: { requests: 0, errors: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 }, accounts: [{ id: "seat", fetchedAt: T0, windows: [{ type: "30d", utilization: 0.059999999999999995, resetsAt: T0 + 1 }] }] }] }
const offline = { fetchedAt: T0, providers: [disabled("claude"), disabled("antigravity"), { ...disabled("chatgpt") }] }
const noModels = { fetchedAt: T0, providers: [{ ...disabled("antigravity"), enabled: true, status: "healthy", models: [], accounts: [{ id: "g", fetchedAt: T0, windows: [{ type: "gemini-weekly", utilization: 0.333, resetsAt: Date.UTC(2026, 6, 4, 23, 59, 59) }, { type: "3p-5h", utilization: 0, resetsAt: Date.UTC(2027, 0, 1, 0, 0, 0) }, { type: "odd_window_type", utilization: 0.995, resetsAt: Date.UTC(2026, 11, 31, 12, 0, 0) }] }] }] }
const snapshots = { sample, served, offline, noModels }
const filters = ["all", "claude", "antigravity", "chatgpt"]
const tzs = ["UTC", "Europe/Budapest", "America/Los_Angeles", "Asia/Kolkata"]
out.providers = []
for (const tz of tzs) {
  process.env.TZ = tz
  for (const [name, snap] of Object.entries(snapshots)) for (const filter of filters) {
    if (tz !== "UTC" && filter !== "all") continue
    const instants = snap.providers.flatMap(p => p.accounts.flatMap(a => a.windows.map(w => w.resetsAt)))
    out.providers.push({ tz, name, filter, snapshot: snap, offsets: instants.map(ms => [ms, -new Date(ms).getTimezoneOffset()]), html: U.providerOverview(snap, filter) })
  }
}
process.env.TZ = "UTC"
out.setupHtml = [
  [["bad<script>", "gemini-test-high", "gemini-test-low"], "/antigravity/v1/messages"],
  [undefined, "/v1/messages"],
  [[], "/v1/messages"],
  [["a", "b"], "/x?<y>&\"z\""],
  [["-bad", "ok.model:1_2-3"], "/v1/messages"],
].map(([m, r]) => ({ models: m ?? null, route: r, html: U.providerSetupHtml(m, r) }))

// --- profile usage ------------------------------------------------------------
const NOW = 1_754_600_000_000
out.usage = {
  now: NOW,
  countdown: [null, NOW, NOW - 1, NOW + 1, NOW + 59_999, NOW + 60_000, NOW + 3_599_999, NOW + 3_600_000, NOW + 3_660_000, NOW + 86_399_999, NOW + 86_400_000, NOW + 90_000_000, NOW + 30 * 86_400_000]
    .map(r => [r, U.formatResetCountdown(r, NOW)]),
  classify: [null, -1, 0, 0.59, 0.6, 0.849, 0.85, 1, 7].map(u => [u, U.classifyUtilization(u)]),
  pace: [[0.5, NOW + 3.5 * 86_400_000], [0.9, NOW + 6.9 * 86_400_000], [0.1, NOW + 86_400_000], [-0.2, NOW + 3 * 86_400_000], [1.3, NOW - 1000], [0.42, NOW + 10 * 86_400_000], [0.33, NOW + 4 * 86_400_000 + 1234567], [null, NOW], [0.5, null]]
    .map(([u, r]) => [u, r, U.computeWeeklyPace(u, r, NOW)]),
  labels: U.WINDOW_LABELS,
}

// --- terminal landing ---------------------------------------------------------
const HOUR = 3_600_000, DAY = 86_400_000
const health = { status: "healthy", auth: { loggedIn: true, email: "someone@example.com", subscriptionType: "max" }, mode: "internal" }
const profileList = { profiles: [{ id: "primary", type: "claude-max", isActive: true }, { id: "weekend", type: "claude-max", isActive: false }, { id: "borrowed", type: "claude-max", isActive: false }], routing: "sticky" }
const quota = { profiles: [
  { id: "primary", windows: [{ type: "five_hour", utilization: 0.66, resetsAt: NOW + 2 * HOUR + 14 * 60_000 }, { type: "seven_day", utilization: 0.74, resetsAt: NOW + 3 * DAY + 6 * HOUR }] },
  { id: "weekend", windows: [], error: "no_token" },
  { id: "borrowed", windows: [{ type: "seven_day", utilization: 0.3, resetsAt: NOW + DAY }, { type: "seven_day_opus", utilization: 0.91, resetsAt: NOW + DAY }] },
] }
const summary = { totalRequests: 1714, errorCount: 3, envelopeViolationCount: 0, totalDuration: { p50: 4200, p95: 18_300 }, tokenUsage: { totalInputTokens: 1_240_000, totalOutputTokens: 2_300_000, avgCacheHitRate: 0.87 },
  costEstimate: { totalUsd: 312.45, byProfile: { primary: { requests: 1700, estimatedUsd: 310.2 }, borrowed: { requests: 14, estimatedUsd: 2.25 } } } }
const cliCases = {
  healthy: { host: "127.0.0.1", port: 3456, health, profileList, quota, summary, now: NOW },
  priority: { host: "0.0.0.0", port: 8080, health: { status: "degraded", auth: { loggedIn: false } }, profileList: { ...profileList, routing: "priority", profileOrder: ["borrowed", "primary"], exhausted: [{ id: "borrowed", until: NOW + 90 * 60_000 }, { id: "primary" }] }, quota, summary: { ...summary, envelopeViolationCount: 2, errorCount: 1, tokenUsage: { totalInputTokens: 999, totalOutputTokens: 1000, avgCacheHitRate: 0.4 } }, now: NOW },
  single: { host: "localhost", port: 3456, health: { status: "healthy", auth: { loggedIn: true, email: "solo@example.com" } }, profileList: { profiles: [] },
    quota: { profiles: [{ profile: "default", windows: [{ type: "seven_day_cowork_extra", utilization: 1.4, resetsAt: NOW + 2 * HOUR }, { type: "five_hour", utilization: null }, { type: "seven_day", utilization: 0.05, resetsAt: NOW + 6.95 * DAY }] }] },
    summary: { totalRequests: 1, errorCount: 1, totalDuration: { p50: 999, p95: 0 }, tokenUsage: { totalInputTokens: 12, totalOutputTokens: 1e6 }, costEstimate: { totalUsd: 0.004, byProfile: { default: { requests: 1, estimatedUsd: 0.004 } } } }, now: NOW },
  empty: { host: "127.0.0.1", port: 3456, health: null, profileList: null, quota: null, summary: null, now: NOW },
  unavailable: { host: "127.0.0.1", port: 3456, health: null, profileList: null, quota: null, summary: null, now: NOW, unavailable: { accounts: "Could not read accounts: connection refused", traffic: "Could not read telemetry: timeout" } },
  chatgptOnly: { host: "127.0.0.1", port: 3456, health: { status: "healthy", auth: { loggedIn: false } }, profileList: { profiles: [], chatgpt: {} }, quota: { profiles: [] }, summary: { totalRequests: 0, errorCount: 0, costEstimate: { totalUsd: 1234567.5, byProfile: {} } }, now: NOW },
  unicode: { host: "::1", port: 1, health: { status: "unhealthy", mode: "passthrough", auth: { loggedIn: true, email: null, subscriptionType: "pro" } },
    profileList: { profiles: [{ id: "élan-😀", type: "", isActive: true }, { isActive: false }], routing: "active+priority" },
    quota: { profiles: [{ id: "élan-😀", windows: [{ type: "seven_day", utilization: 0.995, resetsAt: NOW + 0.2 * DAY }] }, { windows: [{ type: "five_hour", utilization: 0.125, resetsAt: NOW - 5 }] }] },
    summary: { totalRequests: 5, errorCount: 0, totalDuration: { p50: 1500, p95: 123456 }, tokenUsage: { totalInputTokens: 1500, totalOutputTokens: 0.5, avgCacheHitRate: 0.5 }, costEstimate: { totalUsd: 99.999, byProfile: { "élan-😀": { requests: 5, estimatedUsd: 100.5 }, default: { estimatedUsd: 3 } } } }, now: NOW },
}
out.cli = []
for (const [name, input] of Object.entries(cliCases)) for (const color of [false, true]) out.cli.push({ name, color, input, text: U.renderCliDashboard(input, { color }) })

// --- JavaScript number and date text the renderers rely on --------------------
const nums = [0, -0, 1, -1, 0.5, 1.5, 2.5, -2.5, 0.1 + 0.2, 1 / 3, 100, 1e6, 123456789, 1234567.891, 1e20, 1e21, 1.5e21, 1e-6, 1.5e-7, 1e-7, 0.000001234,
  5e-324, 1.7976931348623157e308, 1.005, 0.125, 0.0049, 0.00999, 99.995, 99.999, 312.45, 2.25, 1240000, 18300, 4200.5, 0.87, 0.059999999999999995, 1.4, 0.995,
  12345.6785, 0.0005, 999.9996, 1234.5, -1234.5678, 9007199254740993, 4.35, 1.45, 8.345]
const rep = n => Object.is(n, -0) ? "-0" : String(n)
out.js = {
  str: nums.map(n => [rep(n), String(n)]),
  fixed: nums.flatMap(n => [0, 1, 2, 4].map(d => [rep(n), d, n.toFixed(d)])),
  round: nums.map(n => [rep(n), rep(Math.round(n))]),
  locale: nums.map(n => [rep(n), n.toLocaleString()]),
  dates: [0, 1767225600000, 1767225599999, Date.UTC(2026, 11, 29, 0, 5, 3), Date.UTC(2026, 11, 29, 12, 0, 0), Date.UTC(2026, 6, 4, 23, 59, 59), Date.UTC(1999, 0, 9, 13, 1, 2), 253402300799000]
    .map(ms => [ms, new Date(ms).toLocaleString()]),
  nonFinite: [[NaN, String(NaN), NaN.toFixed(2), NaN.toLocaleString()], [Infinity, String(Infinity), Infinity.toFixed(2), Infinity.toLocaleString()]],
}

process.stdout.write(JSON.stringify(out))
