// Reference outputs for Blood Meridian's JavaScript plugin host (plan task
// L3). Runs every scenario in test-fixtures/plugins/scenarios.json through
// upstream's own loader (plugins/loader.ts), stats (plugins/stats.ts),
// pipeline (transform.ts) and built-in adapter transforms
// (transforms/registry.ts), and writes what plugin_host_tests.blood compares
// Blood Meridian against. Run from the repository root, under Bun and a
// temporary HOME (see README.md):
//   HOME="$(mktemp -d)" bun tools/goldens/plugin-host/ref.ts "$PWD/upstream" > test-fixtures/plugins/golden.json
import { mkdtempSync, writeFileSync, readFileSync, realpathSync } from "node:fs"
import { join, resolve } from "node:path"
import { tmpdir } from "node:os"

const UP = process.argv[2]
if (!UP) throw new Error("usage: bun ref.ts <upstream checkout>")
if (!process.env.HOME || !realpathSync(process.env.HOME).startsWith(realpathSync(tmpdir()))) {
  throw new Error("run with HOME set to a temporary directory, such as HOME=\"$(mktemp -d)\"")
}
// The built-in transforms read these; Blood's tests run with them unset.
for (const k of Object.keys(process.env)) {
  if (k.startsWith("MERIDIAN_") || k.startsWith("CLAUDE_PROXY_")) delete process.env[k]
}

const FIXTURES = resolve("test-fixtures/plugins")
const { scenarios } = JSON.parse(readFileSync(join(FIXTURES, "scenarios.json"), "utf8"))
const transform = await import(`${UP}/src/proxy/transform.ts`)
const loader = await import(`${UP}/src/proxy/plugins/loader.ts`)
const stats = await import(`${UP}/src/proxy/plugins/stats.ts`)
const registry = await import(`${UP}/src/proxy/transforms/registry.ts`)

// Meridian's process-level handlers (installProxyProcessErrorHandlers in
// server.ts), which its CLI installs. Copied: importing server.ts would
// start far more than the plugin code.
process.on("uncaughtException", (err) => {
  console.error(`[PROXY] Uncaught exception (recovered): ${err.message}`)
})
process.on("unhandledRejection", (reason) => {
  console.error(`[PROXY] Unhandled rejection (recovered): ${reason instanceof Error ? reason.message : reason}`)
})

// Console capture, per step.
let errLines: string[] = []
let outLines: string[] = []
const fmt = (args: unknown[]) => args.map(a => typeof a === "string" ? a : Bun.inspect(a)).join(" ")
console.error = (...args: unknown[]) => { errLines.push(fmt(args)) }
console.log = (...args: unknown[]) => { outLines.push(fmt(args)) }
console.info = console.log
console.debug = console.log
const takeLogs = () => {
  const failures = errLines.filter(l => l.startsWith("[PLUGIN] Transform "))
  const stderr = errLines.filter(l => !l.startsWith("[PLUGIN] Transform "))
  const stdout = outLines
  errLines = []
  outLines = []
  return { failures, stderr, stdout }
}

const mask = (text: string) => text
  .replace(/"totalMs":[-0-9.e+]+/g, "\"totalMs\":\"<ms>\"")
  .replace(/"lastInvokedAt":[0-9]+/g, "\"lastInvokedAt\":\"<now>\"")
  .replace(/"at":[0-9]+/g, "\"at\":\"<now>\"")
  .split(FIXTURES).join("<FIXTURES>")

// ---- What Blood Meridian's context codecs keep (plugin_host_wire.blood) ----
//
// Blood Meridian holds a context in typed fields, so a hook result that is
// not a plain context (a Promise, undefined, a missing field) reads back the
// way its fields read as undefined. `normalized` is upstream's result seen
// through those rules; `exact` says it is byte for byte upstream's own JSON.

const isRecord = (v: unknown): v is Record<string, any> => v !== null && typeof v === "object" && !Array.isArray(v)
const truthy = (v: unknown) => !!v
const strs = (v: unknown) => Array.isArray(v) ? v.filter(x => typeof x === "string") : undefined
const optBool = (v: unknown) => v === undefined ? undefined : typeof v === "boolean" ? v : !!v

function normalizeRequest(result: unknown): string {
  const j = result === undefined || typeof result === "function" ? undefined : JSON.parse(JSON.stringify(result))
  const v: Record<string, any> = isRecord(j) ? j : {}
  const src: Record<string, any> = isRecord(result) ? result as any : {}
  const o: Record<string, unknown> = {}
  o.adapter = typeof v.adapter === "string" ? v.adapter : ""
  o.body = v.body ?? null
  // Bun's Headers#toJSON, as Blood's plain encoding writes it.
  o.headers = src.headers instanceof Headers ? JSON.parse(JSON.stringify(src.headers)) : {}
  o.model = typeof v.model === "string" ? v.model : ""
  o.messages = Array.isArray(v.messages) ? v.messages : []
  if (typeof v.systemContext === "string") o.systemContext = v.systemContext
  if (Array.isArray(v.tools)) o.tools = v.tools
  o.stream = truthy(v.stream)
  o.workingDirectory = typeof v.workingDirectory === "string" ? v.workingDirectory : ""
  o.blockedTools = strs(v.blockedTools) ?? []
  o.incompatibleTools = strs(v.incompatibleTools) ?? []
  o.allowedMcpTools = strs(v.allowedMcpTools) ?? []
  const agents: Record<string, unknown> = {}
  if (isRecord(v.sdkAgents)) {
    for (const [k, d] of Object.entries(v.sdkAgents)) {
      const def: Record<string, unknown> = {
        description: typeof d?.description === "string" ? d.description : "",
        prompt: typeof d?.prompt === "string" ? d.prompt : "",
        model: typeof d?.model === "string" ? d.model : "",
      }
      if (Array.isArray(d?.tools)) def.tools = strs(d.tools)
      agents[k] = def
    }
  }
  o.sdkAgents = agents
  o.supportsThinking = truthy(v.supportsThinking)
  o.shouldTrackFileChanges = truthy(v.shouldTrackFileChanges)
  o.leaksCwdViaSystemReminder = truthy(v.leaksCwdViaSystemReminder)
  o.metadata = v.metadata === undefined ? null : v.metadata
  if (Array.isArray(v.coreToolNames)) o.coreToolNames = strs(v.coreToolNames)
  if (optBool(v.passthrough) !== undefined) o.passthrough = optBool(v.passthrough)
  if (isRecord(src.sdkHooks)) o.sdkHooks = { PreToolUse: [{ matcher: "Task", hooks: [null] }] }
  if (Array.isArray(v.settingSources)) o.settingSources = strs(v.settingSources)
  if (optBool(v.hidesInternalTools) !== undefined) o.hidesInternalTools = optBool(v.hidesInternalTools)
  if (optBool(v.prefersStreaming) !== undefined) o.prefersStreaming = optBool(v.prefersStreaming)
  return JSON.stringify(o)
}

const SESSION_KEYS = ["adapter", "lineage", "reason", "sessionKey", "storedCount", "incomingCount", "prefixOverlap", "mismatch"]

function normalizeSession(result: unknown): string {
  const j = result === undefined ? undefined : JSON.parse(JSON.stringify(result))
  const v: Record<string, any> = isRecord(j) ? j : {}
  const o: Record<string, unknown> = {
    adapter: typeof v.adapter === "string" ? v.adapter : "",
    lineage: typeof v.lineage === "string" ? v.lineage : "",
  }
  for (const k of ["reason", "sessionKey"]) if (typeof v[k] === "string") o[k] = v[k]
  for (const k of ["storedCount", "incomingCount", "prefixOverlap"]) if (typeof v[k] === "number") o[k] = Math.trunc(v[k])
  if (v.mismatch !== undefined && v.mismatch !== null) o.mismatch = v.mismatch
  for (const k of Object.keys(v)) if (!SESSION_KEYS.includes(k)) o[k] = v[k]
  return JSON.stringify(o)
}

function normalizeResponse(result: unknown): string {
  const j = result === undefined ? undefined : JSON.parse(JSON.stringify(result))
  const v: Record<string, any> = isRecord(j) ? j : {}
  const o: Record<string, unknown> = {
    adapter: typeof v.adapter === "string" ? v.adapter : "",
    content: Array.isArray(v.content) ? v.content : [],
  }
  if (v.usage !== undefined) o.usage = v.usage
  o.metadata = v.metadata === undefined ? null : v.metadata
  return JSON.stringify(o)
}

const raw = (v: unknown) => v === undefined ? "undefined" : JSON.stringify(v) ?? "undefined"

// ---- The scenarios ----

const out: unknown[] = []
for (const sc of scenarios) {
  const dir = mkdtempSync(join(tmpdir(), "bm-plugin-host-"))
  const pluginDir = join(dir, "plugins")
  const configPath = join(dir, "plugins.json")
  writeFileSync(configPath, JSON.stringify({ plugins: sc.plugins.map((p: any) => ({ ...p, path: join(FIXTURES, p.path) })) }))
  const loaded = await loader.loadPlugins(pluginDir, configPath)
  const plugins = loader.getActiveTransforms(loaded)
  const active = loaded.filter((p: any) => p.status === "active").length
  const disabled = loaded.filter((p: any) => p.status === "disabled").length
  const errors = loaded.filter((p: any) => p.status === "error").length
  const loadedLine = `[PROXY] Plugins loaded: ${active} active, ${disabled} disabled, ${errors} errors`
  const loadLogs = takeLogs()

  const steps: unknown[] = []
  for (const step of sc.steps) {
    const pipeline = transform.buildPipeline(registry.getAdapterTransforms(step.adapter), plugins)
    let ctx = "", normalized = "", exact = false
    if (step.hook === "onRequest") {
      const r = step.request
      const result = transform.runTransformHook(pipeline, "onRequest", transform.createRequestContext({
        adapter: step.adapter,
        body: r.body,
        headers: new Headers(r.headers),
        model: r.model,
        messages: structuredClone(r.body.messages),
        systemContext: r.system ?? undefined,
        tools: r.body.tools,
        stream: r.body.stream ?? false,
        workingDirectory: r.workingDirectory,
      }), step.adapter)
      ctx = raw(result)
      normalized = normalizeRequest(result)
    } else if (step.hook === "onSession") {
      const result = transform.runTransformHook(pipeline, "onSession", { ...step.session }, step.adapter)
      ctx = raw(result)
      normalized = normalizeSession(result)
    } else if (step.hook === "onResponse") {
      const result = transform.runTransformHook(pipeline, "onResponse", { ...step.response }, step.adapter)
      ctx = raw(result)
      normalized = normalizeResponse(result)
    } else if (step.hook === "onTelemetry") {
      transform.runObserveHook(pipeline, "onTelemetry", { ...step.telemetry }, step.adapter)
    }
    exact = ctx === normalized
    // Let rejected async hooks reach the unhandled-rejection handler.
    await new Promise(r => setTimeout(r, 30))
    steps.push({ hook: step.hook, adapter: step.adapter, ctx: mask(ctx), normalized: mask(normalized), exact, ...takeLogs() })
  }

  const list = JSON.stringify({
    plugins: loaded.map((p: any) => ({
      name: p.name,
      description: p.description,
      version: p.version,
      adapters: p.adapters,
      hooks: p.hooks,
      status: p.status,
      path: p.path,
      ...(p.error ? { error: p.error } : {}),
      ...(p.status === "active" ? { stats: stats.getPluginStats(p.name) } : {}),
    })),
  })
  const slow = stats.getPluginStats("slow")
  out.push({
    name: sc.name,
    loadedLine,
    loadLogs,
    list: mask(list),
    slowMs: slow ? Object.values(slow.hooks).reduce((a: number, h: any) => a + h.totalMs, 0) : 0,
    steps,
  })
}

process.stdout.write(JSON.stringify({ runtime: `bun ${Bun.version}`, upstream: readFileSync(`${UP}/package.json`, "utf8").match(/"version": "([^"]+)"/)?.[1], scenarios: out }, null, 2) + "\n")
process.exit(0)
