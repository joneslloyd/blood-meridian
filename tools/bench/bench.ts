#!/usr/bin/env bun
/**
 * Memory and startup benchmark: Meridian vs Blood Meridian, measured the same
 * way, in the harness's sandbox, against the harness's stub CLI.
 *
 *   bun bench.ts                                          A = B = Meridian
 *   bun bench.ts --impl-b ./blood_meridian --impl-b-cwd ../.. --no-load-b
 *   bun bench.ts --reps 5 --requests 100 --concurrency 8
 *
 * See README.md for the method and its limits.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { cpus, loadavg, tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { parseArgs } from "node:util"
import { spawnSync } from "node:child_process"
import { baseEnv, freePort, installStub, makeLayout, startImpl, type ImplSpec } from "../../harness/lib/impl"
import { verifySandbox, which } from "../../harness/lib/sandbox"
import { findRealBinaries, UPSTREAM_DIR } from "../../harness/setup"
import { diskSize, footprints, snapshot, vmmapSummary, type Snapshot } from "./lib/procs"
import { DEFAULT_SCENARIOS, loadScenarios, runWorkload, type WorkloadResult } from "./lib/workload"

const BENCH = import.meta.dir
const HARNESS = resolve(BENCH, "..", "..", "harness")
const STUB_SOURCE = join(HARNESS, "stub-cli", "stub.ts")

const { values } = parseArgs({
  options: {
    "impl-a": { type: "string", default: "meridian" },
    "impl-b": { type: "string", default: "meridian" },
    "impl-a-cwd": { type: "string" },
    "impl-b-cwd": { type: "string" },
    "no-load-a": { type: "boolean", default: false },
    "no-load-b": { type: "boolean", default: false },
    reps: { type: "string", default: "3" },
    requests: { type: "string", default: "50" },
    concurrency: { type: "string", default: "4" },
    "idle-wait": { type: "string", default: "60" },
    "after-wait": { type: "string", default: "30" },
    "sample-ms": { type: "string", default: "250" },
    scenario: { type: "string", multiple: true },
    "reference-live": { type: "boolean", default: false },
    out: { type: "string" },
  },
})

const REPS = Number(values.reps)
const REQUESTS = Number(values.requests)
const CONCURRENCY = Number(values.concurrency)
const IDLE_WAIT_S = Number(values["idle-wait"])
const AFTER_WAIT_S = Number(values["after-wait"])
const SAMPLE_MS = Number(values["sample-ms"])
const SCENARIOS = loadScenarios(values.scenario?.length ? values.scenario : DEFAULT_SCENARIOS)

interface Impl {
  label: "A" | "B"
  spec: ImplSpec
  load: boolean
  /** Paths whose size on disk is the implementation's install size. */
  sizePaths: string[]
  describe: string
}

function splitCommand(s: string): string[] {
  return (s.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? []).map((t) => t.replace(/^["']|["']$/g, ""))
}

function resolveImpl(label: "A" | "B", spec: string, cwd: string | undefined, load: boolean): Impl {
  if (spec === "meridian") {
    // Exactly how the launchd agent runs it: Node on the built dist.
    const cli = join(UPSTREAM_DIR, "dist", "cli.js")
    if (!existsSync(cli)) throw new Error(`${cli} is missing. Run \`bun setup.ts\` in harness/ first.`)
    return {
      label,
      spec: { label, command: [which("node") ?? "node", "dist/cli.js"], cwd: UPSTREAM_DIR },
      load,
      sizePaths: [join(UPSTREAM_DIR, "dist"), join(UPSTREAM_DIR, "node_modules")],
      describe: "Meridian: node dist/cli.js in upstream/",
    }
  }
  const command = splitCommand(spec)
  const dir = resolve(cwd ?? process.cwd())
  if (!command[0]!.includes("/")) command[0] = which(command[0]!) ?? command[0]!
  const bin = resolve(dir, command[0]!)
  return { label, spec: { label, command, cwd: dir }, load, sizePaths: existsSync(bin) ? [bin] : [], describe: `${command.join(" ")} (cwd ${dir})` }
}

async function pollHealth(url: string, t0: number, deadlineMs = 60_000): Promise<{ ms: number; status: number } | null> {
  while (performance.now() - t0 < deadlineMs) {
    try {
      const r = await fetch(`${url}/health`, { signal: AbortSignal.timeout(500) })
      await r.arrayBuffer()
      if (r.status === 200) return { ms: performance.now() - t0, status: r.status }
    } catch {
      // not listening yet
    }
    await Bun.sleep(10)
  }
  return null
}

interface PhaseMem {
  serverFootprint: number | null
  serverPeak: number | null
  serverRss: number | null
  children: number
  childrenFootprint: number
  childrenRss: number
}

function phaseMem(s: Snapshot): PhaseMem {
  return {
    serverFootprint: s.server?.footprint ?? null,
    serverPeak: s.server?.peak ?? null,
    serverRss: s.server?.rss ?? null,
    children: s.children.length,
    childrenFootprint: s.children.reduce((a, c) => a + (c.footprint ?? 0), 0),
    childrenRss: s.children.reduce((a, c) => a + c.rss, 0),
  }
}

interface LoadMem {
  samples: number
  serverFootprintMax: number | null
  serverPeakAtEnd: number | null
  serverRssMax: number | null
  childrenMaxConcurrent: number
  childrenFootprintMaxSum: number
  childrenRssMaxSum: number
  childPeakMax: number
  childPidsSeen: number
}

function loadMem(samples: Snapshot[], end: Snapshot): LoadMem {
  const max = (xs: (number | null | undefined)[]) => xs.reduce<number | null>((a, x) => (x == null ? a : a == null ? x : Math.max(a, x)), null)
  const pids = new Set<number>()
  for (const s of samples) for (const c of s.children) pids.add(c.pid)
  return {
    samples: samples.length,
    serverFootprintMax: max(samples.map((s) => s.server?.footprint)),
    serverPeakAtEnd: end.server?.peak ?? null,
    serverRssMax: max(samples.map((s) => s.server?.rss)),
    childrenMaxConcurrent: max(samples.map((s) => s.children.length)) ?? 0,
    childrenFootprintMaxSum: max(samples.map((s) => s.children.reduce((a, c) => a + (c.footprint ?? 0), 0))) ?? 0,
    childrenRssMaxSum: max(samples.map((s) => s.children.reduce((a, c) => a + c.rss, 0))) ?? 0,
    childPeakMax: max(samples.flatMap((s) => s.children.map((c) => c.peak))) ?? 0,
    childPidsSeen: pids.size,
  }
}

interface RunResult {
  impl: "A" | "B"
  rep: number
  loadavgAtStart: number[]
  startupMs: number | null
  startImplMs: number
  serverPid: number
  serverCommand: string
  idleStart: PhaseMem
  idle60: PhaseMem
  vmmapIdle60: { footprint: number | null; peak: number | null; raw?: string }
  load?: LoadMem
  workload?: WorkloadResult
  loadEnd?: PhaseMem
  after: PhaseMem | null
  vmmapAfter: { footprint: number | null; peak: number | null; raw?: string } | null
  childCommandsSeen: string[]
}

async function runOnce(impl: Impl, rep: number): Promise<RunResult> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), `bm-bench-${impl.label}-`)))
  const layout = makeLayout(root)
  installStub(layout, which("bun") ?? process.execPath, STUB_SOURCE)
  const port = await freePort()
  const env = baseEnv(layout, port)
  const url = `http://127.0.0.1:${port}`
  const commands = new Set<string>()
  const note = (s: Snapshot) => s.children.forEach((c) => commands.add(c.command.replace(root, "<ROOT>").slice(0, 100)))
  const loadavgAtStart = loadavg()
  const t0 = performance.now()
  const health = pollHealth(url, t0)
  const running = await startImpl(impl.spec, layout, env, true, port)
  const startImplMs = performance.now() - t0
  try {
    const h = await health
    const pid = running.child.pid!
    const s0 = await snapshot(pid, t0)
    note(s0)
    process.stdout.write(`  ${impl.label} rep ${rep}: pid ${pid}, healthy in ${h ? h.ms.toFixed(0) : "?"} ms; idle ${IDLE_WAIT_S} s`)
    await Bun.sleep(IDLE_WAIT_S * 1000)
    const s60 = await snapshot(pid, t0)
    note(s60)
    const vmmapIdle60 = await vmmapSummary(pid)
    const result: RunResult = {
      impl: impl.label,
      rep,
      loadavgAtStart,
      startupMs: h?.ms ?? null,
      startImplMs,
      serverPid: pid,
      serverCommand: s0.server?.command.replace(root, "<ROOT>") ?? "?",
      idleStart: phaseMem(s0),
      idle60: phaseMem(s60),
      vmmapIdle60,
      after: null,
      vmmapAfter: null,
      childCommandsSeen: [],
    }
    if (impl.load) {
      process.stdout.write(`; load ${REQUESTS} @ ${CONCURRENCY}`)
      const samples: Snapshot[] = []
      let sampling = true
      const sampler = (async () => {
        while (sampling) {
          const s = await snapshot(pid, t0)
          samples.push(s)
          note(s)
          await Bun.sleep(SAMPLE_MS)
        }
      })()
      result.workload = await runWorkload(url, layout, SCENARIOS, REQUESTS, CONCURRENCY)
      sampling = false
      await sampler
      const end = await snapshot(pid, t0)
      samples.push(end)
      result.load = loadMem(samples, end)
      result.loadEnd = phaseMem(end)
      process.stdout.write(` (${result.workload.ok} ok, ${result.workload.failed} failed, ${(result.workload.wallMs / 1000).toFixed(1)} s); after ${AFTER_WAIT_S} s`)
      await Bun.sleep(AFTER_WAIT_S * 1000)
      const after = await snapshot(pid, t0)
      note(after)
      result.after = phaseMem(after)
      result.vmmapAfter = await vmmapSummary(pid)
    }
    process.stdout.write("\n")
    result.childCommandsSeen = [...commands]
    return result
  } finally {
    await running.stop()
    const tomb = layout.tombstoneLog
    const tripped = existsSync(tomb) ? readFileSync(tomb, "utf8") : ""
    rmSync(root, { recursive: true, force: true })
    if (tripped) throw new Error(`${impl.label} tried to run a real Claude binary:\n${tripped}`)
  }
}

// ---- statistics and report ----

interface Stat { median: number; min: number; max: number; n: number }

function stat(xs: (number | null | undefined)[]): Stat | null {
  const v = xs.filter((x): x is number => typeof x === "number" && Number.isFinite(x)).sort((a, b) => a - b)
  if (!v.length) return null
  const mid = Math.floor(v.length / 2)
  const median = v.length % 2 ? v[mid]! : (v[mid - 1]! + v[mid]!) / 2
  return { median, min: v[0]!, max: v.at(-1)!, n: v.length }
}

const MiB = 1024 * 1024
type Fmt = "mib" | "ms" | "n" | "s"

function fmtNum(x: number, f: Fmt): string {
  if (f === "mib") return (x / MiB).toFixed(1)
  if (f === "ms") return x.toFixed(0)
  if (f === "s") return (x / 1000).toFixed(1)
  return Number.isInteger(x) ? String(x) : x.toFixed(1)
}

function fmtStat(s: Stat | null, f: Fmt): string {
  if (!s) return "n/a"
  if (s.n === 1 || s.min === s.max) return fmtNum(s.median, f)
  return `${fmtNum(s.median, f)} (${fmtNum(s.min, f)}–${fmtNum(s.max, f)})`
}

interface Row { label: string; f: Fmt; get: (r: RunResult) => number | null | undefined }

const ROWS: Array<{ section: string; rows: Row[] }> = [
  { section: "Startup", rows: [
    { label: "Start to first 200 from `/health` (ms)", f: "ms", get: (r) => r.startupMs },
  ] },
  { section: "Server process, idle right after start", rows: [
    { label: "Physical footprint (MiB)", f: "mib", get: (r) => r.idleStart.serverFootprint },
    { label: "Physical footprint peak so far (MiB)", f: "mib", get: (r) => r.idleStart.serverPeak },
    { label: "RSS (MiB)", f: "mib", get: (r) => r.idleStart.serverRss },
  ] },
  { section: `Server process, idle after ${IDLE_WAIT_S} s`, rows: [
    { label: "Physical footprint (MiB)", f: "mib", get: (r) => r.idle60.serverFootprint },
    { label: "Physical footprint, `vmmap --summary` cross-check (MiB)", f: "mib", get: (r) => r.vmmapIdle60.footprint },
    { label: "Physical footprint peak so far (MiB)", f: "mib", get: (r) => r.idle60.serverPeak },
    { label: "RSS (MiB)", f: "mib", get: (r) => r.idle60.serverRss },
  ] },
  { section: `Server process, under load (${REQUESTS} requests, concurrency ${CONCURRENCY})`, rows: [
    { label: "Physical footprint, highest sample (MiB)", f: "mib", get: (r) => r.load?.serverFootprintMax },
    { label: "Physical footprint peak, lifetime (MiB)", f: "mib", get: (r) => r.load?.serverPeakAtEnd },
    { label: "RSS, highest sample (MiB)", f: "mib", get: (r) => r.load?.serverRssMax },
  ] },
  { section: `Server process, idle ${AFTER_WAIT_S} s after the load`, rows: [
    { label: "Physical footprint (MiB)", f: "mib", get: (r) => r.after?.serverFootprint },
    { label: "Physical footprint, `vmmap --summary` cross-check (MiB)", f: "mib", get: (r) => r.vmmapAfter?.footprint },
    { label: "RSS (MiB)", f: "mib", get: (r) => r.after?.serverRss },
  ] },
  { section: "Child processes (stub CLI; excluded from the comparison)", rows: [
    { label: `Children alive, idle after ${IDLE_WAIT_S} s`, f: "n", get: (r) => r.idle60.children },
    { label: "Children alive at once under load, highest sample", f: "n", get: (r) => r.load?.childrenMaxConcurrent },
    { label: "Children's summed footprint under load, highest sample (MiB)", f: "mib", get: (r) => r.load?.childrenFootprintMaxSum },
    { label: "Children's summed RSS under load, highest sample (MiB)", f: "mib", get: (r) => r.load?.childrenRssMaxSum },
    { label: "One child's footprint peak, highest seen (MiB)", f: "mib", get: (r) => r.load?.childPeakMax },
  ] },
  { section: "Workload", rows: [
    { label: "Requests succeeded", f: "n", get: (r) => r.workload?.ok },
    { label: "Requests failed", f: "n", get: (r) => r.workload?.failed },
    { label: "Wall time (s)", f: "s", get: (r) => r.workload?.wallMs },
    { label: "Latency p50 (ms)", f: "ms", get: (r) => r.workload?.latencyMs.p50 },
    { label: "Latency p95 (ms)", f: "ms", get: (r) => r.workload?.latencyMs.p95 },
  ] },
]

function markdown(meta: Record<string, any>, impls: Impl[], runs: RunResult[], sizes: Record<string, Record<string, number | null>>): string {
  const lines: string[] = []
  lines.push(`# Blood Meridian memory and startup benchmark`, "")
  lines.push(`Run ${meta.startedAt} on ${meta.cores} cores, ${(meta.memBytes / 1024 ** 3).toFixed(0)} GiB. Load at start: \`${meta.uptime}\`.`, "")
  for (const w of meta.warnings as string[]) lines.push(`> **Warning:** ${w}`, "")
  if (meta.reference) {
    const r = meta.reference
    lines.push(`For reference only, not part of the comparison: the live Meridian listening on port 3456 (pid ${r.pid}, \`${r.command}\`, up since ${r.started}) had a physical footprint of ${fmtNum(r.footprint, "mib")} MiB, peak ${fmtNum(r.peak, "mib")} MiB, RSS ${fmtNum(r.rss, "mib")} MiB, read with \`footprint\` when this run started. It runs with real config, profiles, and telemetry over a long uptime, so it is not comparable with the fresh, sandboxed processes below.`, "")
  }
  lines.push("The implementations were:", "")
  for (const i of impls) lines.push(`* **${i.label}**: ${i.describe}${i.load ? "." : ". Load phases skipped (`--no-load-" + i.label.toLowerCase() + "`)."}`)
  lines.push("", `Each cell is the median over ${REPS} repetitions, with the range in brackets. MiB is 2^20 bytes.`, "")
  lines.push("| Metric | A | B |", "| --- | --- | --- |")
  for (const { section, rows } of ROWS) {
    lines.push(`| **${section}** | | |`)
    for (const row of rows) {
      const cells = (["A", "B"] as const).map((l) => fmtStat(stat(runs.filter((r) => r.impl === l).map(row.get)), row.f))
      lines.push(`| ${row.label} | ${cells[0]} | ${cells[1]} |`)
    }
  }
  lines.push(`| **Size on disk** | | |`)
  const keys = [...new Set(Object.values(sizes).flatMap((s) => Object.keys(s)))]
  for (const k of keys) lines.push(`| ${k} (MiB) | ${sizes.A?.[k] != null ? fmtNum(sizes.A[k]!, "mib") : "n/a"} | ${sizes.B?.[k] != null ? fmtNum(sizes.B[k]!, "mib") : "n/a"} |`)
  lines.push("", "Per-run load average (1, 5, 15 min) at the start of each run:", "")
  lines.push("| Run | Load | Start (ms) | Idle 60 s footprint (MiB) |", "| --- | --- | --- | --- |")
  for (const r of runs) lines.push(`| ${r.impl} rep ${r.rep} | ${r.loadavgAtStart.map((x) => x.toFixed(2)).join(", ")} | ${r.startupMs?.toFixed(0) ?? "n/a"} | ${r.idle60.serverFootprint != null ? fmtNum(r.idle60.serverFootprint, "mib") : "n/a"} |`)
  const failed = runs.filter((r) => r.workload?.failed)
  if (failed.length) {
    lines.push("", "First workload errors:", "")
    for (const r of failed) for (const e of r.workload!.firstErrors) lines.push(`* ${r.impl} rep ${r.rep}: \`${e.replaceAll("`", "'").slice(0, 200)}\`.`)
  }
  lines.push("")
  return lines.join("\n")
}

// ---- main ----

if (findRealBinaries().length) {
  console.error("A real Claude binary is present under upstream/node_modules. Run `bun setup.ts` in harness/ first.")
  process.exit(2)
}
if (process.platform !== "darwin") {
  console.error("The benchmark needs macOS: sandbox-exec, footprint, and vmmap.")
  process.exit(2)
}
const escapes = verifySandbox(which("bun") ?? process.execPath)
if (escapes.length) {
  console.error(`Sandbox check failed; refusing to run. Not blocked:\n  ${escapes.join("\n  ")}`)
  process.exit(2)
}

const impls = [
  resolveImpl("A", values["impl-a"]!, values["impl-a-cwd"], !values["no-load-a"]),
  resolveImpl("B", values["impl-b"]!, values["impl-b-cwd"], !values["no-load-b"]),
]
const cores = cpus().length
const uptime = spawnSync("/usr/bin/uptime", { encoding: "utf8" }).stdout.trim()
const startedAt = new Date().toISOString()
const warnings: string[] = []
if (loadavg()[0]! > cores) warnings.push(`the 1-minute load average (${loadavg()[0]!.toFixed(2)}) exceeds the core count (${cores}); timings and sampled peaks are noisy. Compare medians and ranges, and rerun when the machine is quieter.`)
/**
 * Read-only reading of the operator's live Meridian, for context. It is never
 * signalled or contacted: lsof finds the listener on 3456, ps and footprint
 * read it.
 */
async function liveReference(): Promise<Record<string, unknown> | null> {
  const pid = Number(spawnSync("/usr/sbin/lsof", ["-nP", "-iTCP:3456", "-sTCP:LISTEN", "-t"], { encoding: "utf8" }).stdout.trim().split("\n")[0])
  if (!pid) return null
  const fp = (await footprints([pid])).get(pid)
  const ps = spawnSync("/bin/ps", ["-o", "rss=,lstart=,command=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim()
  const m = ps.match(/^(\d+)\s+(.+? \d{4})\s+(.*)$/)
  if (!fp || !m) return null
  return { pid, footprint: fp.footprint, peak: fp.peak, rss: Number(m[1]) * 1024, started: m[2], command: m[3]!.slice(0, 80) }
}
const reference = values["reference-live"] ? await liveReference() : null

const outDir = resolve(values.out ?? join(BENCH, ".out", startedAt.replace(/[:.]/g, "-")))
mkdirSync(outDir, { recursive: true })

console.log(`A: ${impls[0]!.describe}\nB: ${impls[1]!.describe}`)
console.log(`${REPS} reps; idle ${IDLE_WAIT_S} s; ${REQUESTS} requests at concurrency ${CONCURRENCY} over ${SCENARIOS.map((s) => s.name).join(", ")}; after-load wait ${AFTER_WAIT_S} s.`)
console.log(`Load at start: ${uptime}  (${cores} cores)`)
for (const w of warnings) console.log(`WARNING: ${w}`)

const sizes: Record<string, Record<string, number | null>> = {}
for (const i of impls) {
  const s: Record<string, number | null> = {}
  let total = 0
  for (const p of i.sizePaths) {
    const n = diskSize(p)
    const name = p.startsWith(UPSTREAM_DIR) ? `\`${p.slice(UPSTREAM_DIR.length + 1)}/\`` : `binary \`${p.split("/").pop()}\``
    s[name] = n
    total += n ?? 0
  }
  s["Total install"] = total
  sizes[i.label] = s
}

const runs: RunResult[] = []
for (let rep = 1; rep <= REPS; rep++) {
  // Alternate which side goes first, so drift in machine load does not favour one.
  const order = rep % 2 ? impls : [...impls].reverse()
  for (const impl of order) {
    const r = await runOnce(impl, rep)
    runs.push(r)
    if (r.loadavgAtStart[0]! > cores) warnings.push(`${impl.label} rep ${rep} started with a 1-minute load of ${r.loadavgAtStart[0]!.toFixed(2)} on ${cores} cores.`)
    writeFileSync(join(outDir, "results.json"), JSON.stringify({ startedAt, uptime, cores, impls, runs, sizes, warnings }, null, 2))
  }
}

const meta = { reference, startedAt, cores, memBytes: Number(spawnSync("/usr/sbin/sysctl", ["-n", "hw.memsize"], { encoding: "utf8" }).stdout.trim()), uptime, warnings }
const md = markdown(meta, impls, runs, sizes)
writeFileSync(join(outDir, "results.md"), md)
writeFileSync(join(outDir, "results.json"), JSON.stringify({
  startedAt,
  uptime,
  cores,
  config: { reps: REPS, requests: REQUESTS, concurrency: CONCURRENCY, idleWaitS: IDLE_WAIT_S, afterWaitS: AFTER_WAIT_S, sampleMs: SAMPLE_MS, scenarios: SCENARIOS.map((s) => s.name) },
  impls: impls.map((i) => ({ label: i.label, describe: i.describe, command: i.spec.command, cwd: i.spec.cwd, load: i.load })),
  sizes,
  liveReference: reference,
  runs,
  warnings,
}, null, 2))
console.log("\n" + md)
console.log(`Results: ${outDir}`)
