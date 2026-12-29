#!/usr/bin/env bun
/**
 * Differential runner: start implementation A and B side by side, send each
 * scenario's requests to both, and diff responses, CLI invocations, and
 * on-disk state. Exits non-zero on any difference.
 *
 *   bun run.ts                          Meridian vs Meridian, all scenarios
 *   bun run.ts --impl-b ../blood-meridian --impl-b-cwd ..
 *   bun run.ts --scenario messages-text-stream --scenario models-list
 *   bun run.ts --task P5                the scenarios that gate plan task P5
 *   bun run.ts --mutate                 perturb B's CLI output (must fail)
 *   bun run.ts --self-check             both of the above, asserting outcomes
 *
 * See README.md for the options and every normalisation.
 */
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { parseArgs } from "node:util"
import { armStub, captureState, drainStubLog, send, waitForQuiet, waitForStubs, type CapturedResponse, type StateFile } from "./lib/capture"
import { replaceDerived } from "./lib/derived"
import { diff, formatValue, type Difference } from "./lib/diff"
import { baseEnv, freePort, installStub, makeLayout, startImpl, type ImplSpec, type Running } from "./lib/impl"
import { Normaliser } from "./lib/normalise"
import { isTelemetryPath, normaliseTelemetryTiming, VolatileNormaliser } from "./lib/volatile"
import { verifySandbox, which } from "./lib/sandbox"
import type { Scenario } from "./lib/scenario"
import { findRealBinaries, UPSTREAM_DIR } from "./setup"

const HARNESS = import.meta.dir
const SCENARIOS_DIR = join(HARNESS, "fixtures", "scenarios")
const STUB_SOURCE = join(HARNESS, "stub-cli", "stub.ts")

const PRESETS: Record<string, { command: string[]; cwd: string; needs?: string }> = {
  // How Meridian runs in production: Node on the built dist (see setup.ts --build).
  meridian: { command: ["node", "dist/cli.js"], cwd: UPSTREAM_DIR, needs: join(UPSTREAM_DIR, "dist", "cli.js") },
  // Meridian from source under Bun (upstream's `proxy:direct`).
  "meridian-bun": { command: ["bun", "bin/cli.ts"], cwd: UPSTREAM_DIR },
}

function splitCommand(s: string): string[] {
  return (s.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? []).map((t) => t.replace(/^["']|["']$/g, ""))
}

function resolveImpl(label: string, spec: string, cwd: string | undefined): ImplSpec {
  const preset = PRESETS[spec]
  if (preset) {
    if (preset.needs && !existsSync(preset.needs)) throw new Error(`${label}: ${preset.needs} is missing. Run \`bun setup.ts\` first.`)
    const command = [...preset.command]
    command[0] = which(command[0]!) ?? command[0]!
    return { label, command, cwd: preset.cwd }
  }
  const command = splitCommand(spec)
  if (!command[0]!.includes("/")) command[0] = which(command[0]!) ?? command[0]!
  return { label, command, cwd: resolve(cwd ?? process.cwd()) }
}

const { values } = parseArgs({
  options: {
    "impl-a": { type: "string", default: "meridian" },
    "impl-b": { type: "string", default: "meridian" },
    "impl-a-cwd": { type: "string" },
    "impl-b-cwd": { type: "string" },
    scenario: { type: "string", multiple: true },
    task: { type: "string", multiple: true },
    mutate: { type: "boolean", default: false },
    "self-check": { type: "boolean", default: false },
    "no-sandbox": { type: "boolean", default: false },
    keep: { type: "boolean", default: false },
    "max-diffs": { type: "string", default: "25" },
    out: { type: "string" },
  },
})

interface SideResult {
  responses: CapturedResponse[]
  cli: Record<string, unknown>[][]
  probes: string[]
  state: unknown
  exit: { code: number | null; signal: string | null }
}

interface ScenarioResult {
  name: string
  /** A's normalised responses, for the self-check's expectations. */
  aResponses?: string
  differences: Array<Difference & { section: string }>
  error?: string
}

function loadScenarios(names?: string[], tasks?: string[]): Scenario[] {
  const all = readdirSync(SCENARIOS_DIR).filter((f) => f.endsWith(".json")).sort()
    .map((f) => JSON.parse(readFileSync(join(SCENARIOS_DIR, f), "utf8")) as Scenario)
  if (!names?.length && !tasks?.length) return all
  // --scenario and --task select the union of what each names.
  const missing = (names ?? []).filter((n) => !all.some((s) => s.name === n))
  if (missing.length) throw new Error(`Unknown scenario(s): ${missing.join(", ")}`)
  return all.filter((s) => names?.includes(s.name) || (s.task !== undefined && tasks?.includes(s.task)))
}

/** Split stub records: `--version` and `auth status` probes are compared as a set (see README). */
function splitProbes(records: Record<string, unknown>[]): { turn: Record<string, unknown>[]; probes: string[] } {
  const turn: Record<string, unknown>[] = []
  const probes: string[] = []
  for (const r of records) {
    if (r.kind === "version" || r.kind === "auth-status") probes.push(`${r.kind} ${(r.argv as string[]).join(" ")}`)
    else turn.push(r)
  }
  // Order of records from concurrent spawns is not meaningful; order within a spawn is.
  turn.sort((a, b) => Number(a.spawnIndex ?? 0) - Number(b.spawnIndex ?? 0))
  return { turn, probes }
}

/** Write a scenario's config files and copy its vendored trees under the side root. */
function placeInputs(scenario: Scenario, root: string): void {
  const sub = (s: string) => s.replaceAll("{ROOT}", root)
  for (const c of scenario.copies ?? []) {
    const from = join(HARNESS, c.from)
    if (!existsSync(from)) throw new Error(`${scenario.name}: ${c.from} is missing. Run \`bun setup.ts\` first.`)
    cpSync(from, join(root, c.to), { recursive: true })
  }
  for (const f of scenario.files ?? []) {
    const path = join(root, f.path)
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    writeFileSync(path, sub(typeof f.content === "string" ? f.content : JSON.stringify(f.content, null, 2) + "\n"))
    if (f.mode !== undefined) chmodSync(path, f.mode)
  }
}

/**
 * Run one side of a scenario at `root`. Both sides use the same root path and
 * port, one after the other, so values Meridian derives from paths (session
 * fingerprints hash the working directory) are directly comparable.
 */
async function runSide(spec: ImplSpec, scenario: Scenario, root: string, port: number, sandbox: boolean, mutate: boolean): Promise<{ side: SideResult; running: Running }> {
  mkdirSync(root, { recursive: true })
  const layout = makeLayout(root)
  installStub(layout, which("bun") ?? process.execPath, STUB_SOURCE)
  placeInputs(scenario, root)
  const serverEnv = Object.fromEntries(Object.entries(scenario.serverEnv ?? {}).map(([k, v]) => [k, v.replaceAll("{ROOT}", root)]))
  const env = baseEnv(layout, port, serverEnv)
  if (mutate) writeFileSync(join(dirname(layout.stubScenario), "mutate"), "")
  const running = await startImpl(spec, layout, env, sandbox, port)
  const side: SideResult = { responses: [], cli: [], probes: [], state: null, exit: { code: null, signal: null } }
  const addProbes = (p: string[]) => (side.probes = [...new Set([...side.probes, ...p])].sort())
  try {
    // Let boot-time probes land, then keep them apart from the first request's records.
    await Bun.sleep(300)
    addProbes(splitProbes(drainStubLog(layout)).probes)
    for (let i = 0; i < scenario.requests.length; i++) {
      const delay = scenario.requests[i]!.delayMs
      if (delay) await Bun.sleep(delay)
      armStub(layout, scenario.cli[i])
      side.responses.push(await send(running.url, scenario.requests[i]!))
      await waitForStubs(layout)
      await waitForQuiet(root)
      const { turn, probes } = splitProbes(drainStubLog(layout))
      side.cli.push(turn)
      addProbes(probes)
    }
  } finally {
    await running.stop()
  }
  side.exit = { code: running.child.exitCode, signal: running.child.signalCode }
  addProbes(splitProbes(drainStubLog(layout)).probes)
  side.state = captureState(root, scenario.stateExcludes)
  if (existsSync(layout.tombstoneLog)) throw new Error(`${spec.label} tried to run a real Claude binary:\n${readFileSync(layout.tombstoneLog, "utf8")}`)
  return { side, running }
}

/** Rule telemetry-timing (lib/volatile.ts), scoped to telemetry routes and telemetry.db. */
function scopeTelemetryTiming(side: SideResult, scenario: Scenario): SideResult {
  const responses = side.responses.map((r, i) => {
    if (!isTelemetryPath(scenario.requests[i]?.path ?? "")) return r
    const { "content-length": _, ...headers } = r.headers
    return { ...r, headers, body: normaliseTelemetryTiming(r.body) }
  })
  const state = (side.state as StateFile[]).map((f) => (f.kind === "sqlite" && f.path.endsWith("telemetry.db") ? { ...f, content: normaliseTelemetryTiming(f.content) } : f))
  return { ...side, responses, state }
}

function normaliseSide(raw: SideResult, scenario: Scenario, root: string, port: number): unknown {
  const side = scopeTelemetryTiming(raw, scenario)
  const n = new Normaliser(root, port)
  // lib/derived.ts, then lib/volatile.ts (responses, CLI, state, in that order for numbering), then lib/normalise.ts.
  const d = new VolatileNormaliser().value(replaceDerived({ responses: side.responses, cli: side.cli, state: side.state })) as { responses: unknown[]; cli: unknown[]; state: unknown }
  // Order matters for <uuid:N> numbering: responses first, then CLI, then state.
  return {
    responses: d.responses.map((r) => n.value(r)),
    cli: d.cli.map((records) => n.value(records)),
    probes: n.value(side.probes),
    state: n.value(d.state),
    exit: side.exit,
  }
}

async function runScenario(scenario: Scenario, a: ImplSpec, b: ImplSpec, opts: { sandbox: boolean; mutate: boolean; keep: boolean; outDir: string }): Promise<ScenarioResult> {
  const runRoot = realpathSync(mkdtempSync(join(tmpdir(), `bm-harness-${scenario.name}-`)))
  const root = join(runRoot, "side")
  const port = await freePort()
  const normalised: unknown[] = []
  mkdirSync(opts.outDir, { recursive: true })
  try {
    for (const [spec, mutate] of [[a, false], [b, opts.mutate]] as const) {
      let result: { side: SideResult; running: Running } | undefined
      try {
        result = await runSide(spec, scenario, root, port, opts.sandbox, mutate)
      } finally {
        const log = join(root, "harness", "server.log")
        if (existsSync(log)) writeFileSync(join(opts.outDir, `${scenario.name}.${spec.label}.server.log`), readFileSync(log))
      }
      normalised.push(normaliseSide(result.side, scenario, root, port))
      renameSync(root, join(runRoot, spec.label))
    }
    const [na, nb] = normalised as [any, any]
    writeFileSync(join(opts.outDir, `${scenario.name}.A.json`), JSON.stringify(na, null, 2))
    writeFileSync(join(opts.outDir, `${scenario.name}.B.json`), JSON.stringify(nb, null, 2))
    const differences: ScenarioResult["differences"] = []
    for (const section of ["responses", "cli", "probes", "state", "exit"] as const) {
      for (const d of diff(na[section], nb[section], section)) differences.push({ ...d, section })
    }
    return { name: scenario.name, differences, aResponses: JSON.stringify(na.responses) }
  } catch (e) {
    return { name: scenario.name, differences: [], error: e instanceof Error ? e.message : String(e) }
  } finally {
    if (!opts.keep) rmSync(runRoot, { recursive: true, force: true })
    else console.log(`  kept ${runRoot}`)
  }
}

function report(results: ScenarioResult[], maxDiffs: number): { failed: number; differing: number } {
  let failed = 0
  let differing = 0
  for (const r of results) {
    if (r.error) {
      failed++
      console.log(`✗ ${r.name}: ERROR ${r.error.split("\n")[0]}`)
      continue
    }
    if (!r.differences.length) {
      console.log(`✓ ${r.name}`)
      continue
    }
    differing++
    console.log(`✗ ${r.name}: ${r.differences.length} difference(s)`)
    for (const d of r.differences.slice(0, maxDiffs)) {
      console.log(`    ${d.path}\n      A: ${formatValue(d.a)}\n      B: ${formatValue(d.b)}`)
    }
    if (r.differences.length > maxDiffs) console.log(`    … ${r.differences.length - maxDiffs} more`)
  }
  return { failed, differing }
}

async function runAll(mutate: boolean): Promise<{ results: ScenarioResult[]; failed: number; differing: number }> {
  const a = resolveImpl("A", values["impl-a"]!, values["impl-a-cwd"])
  const b = resolveImpl("B", values["impl-b"]!, values["impl-b-cwd"])
  const outDir = resolve(values.out ?? join(HARNESS, ".out", new Date().toISOString().replace(/[:.]/g, "-")))
  console.log(`A: ${a.command.join(" ")}  (cwd ${a.cwd})`)
  console.log(`B: ${b.command.join(" ")}  (cwd ${b.cwd})${mutate ? "  [mutated: B's stub perturbs the first text it emits]" : ""}`)
  console.log(`Sandbox: ${values["no-sandbox"] ? "OFF" : "on"}.  Normalised artefacts: ${outDir}\n`)
  const results: ScenarioResult[] = []
  for (const s of loadScenarios(values.scenario, values.task)) {
    results.push(await runScenario(s, a, b, { sandbox: !values["no-sandbox"], mutate, keep: values.keep!, outDir }))
  }
  const { failed, differing } = report(results, Number(values["max-diffs"]))
  console.log(`\n${results.length} scenario(s): ${results.length - failed - differing} identical, ${differing} differing, ${failed} errored.`)
  writeFileSync(join(outDir, "report.json"), JSON.stringify(results, null, 2))
  return { results, failed, differing }
}

if (findRealBinaries().length) {
  console.error("A real Claude binary is present under upstream/node_modules. Run `bun setup.ts` first.")
  process.exit(2)
}

if (!values["no-sandbox"]) {
  if (process.platform !== "darwin") {
    console.error("The kernel sandbox needs macOS sandbox-exec. Elsewhere, run with --no-sandbox only inside a disposable container with no network and no real credentials.")
    process.exit(2)
  }
  const escapes = verifySandbox(which("bun") ?? process.execPath)
  if (escapes.length) {
    console.error(`Sandbox check failed; refusing to run. Not blocked:\n  ${escapes.join("\n  ")}`)
    process.exit(2)
  }
}

if (values["self-check"]) {
  console.log("== Self-check 1/2: A vs B, unmodified. Expect zero differences.\n")
  const clean = await runAll(false)
  console.log("\n== Self-check 2/2: B's CLI output perturbed. Expect every scenario with model text to differ.\n")
  const mutated = await runAll(true)
  // A scenario must differ under mutation exactly when A's response shows model
  // text from the CLI script (passthrough suppresses some, errors carry none).
  const scriptTexts = (sc: Scenario): string[] => {
    const out: string[] = []
    const walk = (v: any) => {
      if (Array.isArray(v)) v.forEach(walk)
      else if (v && typeof v === "object") {
        if (v.type === "text" && typeof v.text === "string" && v.text) out.push(v.text)
        if (v.type === "text_delta" && typeof v.text === "string" && v.text) out.push(v.text)
        Object.values(v).forEach(walk)
      }
    }
    walk(sc.cli)
    return out
  }
  const scenarios = loadScenarios(values.scenario, values.task)
  const expected = scenarios.filter((sc) => {
    const a = mutated.results.find((r) => r.name === sc.name)?.aResponses ?? ""
    return scriptTexts(sc).some((t) => a.includes(JSON.stringify(t).slice(1, -1)))
  }).map((sc) => sc.name)
  const detected = (n: string) => !!mutated.results.find((r) => r.name === n)?.differences.some((d) => d.section === "responses")
  const missed = expected.filter((n) => !detected(n))
  const spurious = scenarios.map((sc) => sc.name).filter((n) => !expected.includes(n) && mutated.results.find((r) => r.name === n)?.differences.length)
  const ok = clean.failed === 0 && clean.differing === 0 && mutated.failed === 0 && missed.length === 0 && spurious.length === 0
  console.log(`\nSelf-check: unmodified run ${clean.differing + clean.failed === 0 ? "identical" : "NOT identical"}; ` +
    `mutation caught in the responses of ${expected.length - missed.length}/${expected.length} scenarios that return model text` +
    (missed.length ? ` (missed: ${missed.join(", ")})` : "") +
    (spurious.length ? `; unexpected differences in: ${spurious.join(", ")}` : "") + `. ${ok ? "PASS" : "FAIL"}`)
  process.exit(ok ? 0 : 1)
} else {
  const { failed, differing } = await runAll(values.mutate!)
  process.exit(failed || differing ? 1 : 0)
}
