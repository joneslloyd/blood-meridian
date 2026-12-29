// Interoperability checks between Blood Meridian's JSON session store and
// Meridian's own `sessionStore.ts`, sharing one temporary store directory.
//
//   bun docs/session-reference/interop.ts <path-to-blood-interop-binary>
//
// The binary is a build of `blood_meridian.session.interop_run` (see
// session_interop.blood). Nothing here touches ~/.cache/meridian.

import { spawn, spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync, readdirSync } from "node:fs"
import { hostname, tmpdir } from "node:os"
import { join, resolve } from "node:path"
import {
  lookupSharedSession,
  readSessionStoreSnapshot,
  setSessionStoreDir,
  storeSharedSession,
  withLegacyStoreMaintenanceLock,
} from "../../upstream/src/proxy/sessionStore"
import {
  captureProcessIncarnation,
  parseProcessIncarnation,
  probeProcessIncarnation,
} from "../../upstream/src/proxy/session/processIncarnation"

import {
  abandonFork,
  acquireActiveTranscriptLease,
  attachActiveTranscriptExecutor,
  commitFork,
  parseLegacySidecar,
  prepareFork,
  prepareForkForPublication,
  reconcile,
  registerLiveTranscript,
  releaseActiveTranscriptLease,
  withLegacyLifecycleMaintenanceLock,
} from "../../upstream/src/proxy/sessionLifecycle"
import { CrossProcessTurnCoordinator } from "../../upstream/src/proxy/session/crossProcessTurnCoordinator"
import { createSdkProcessGate } from "../../upstream/src/proxy/session/sdkProcessGate"
import { deleteSession } from "../../upstream/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs"
import { cpSync, mkdirSync, existsSync, statSync, readdirSync as listDir } from "node:fs"

const bin = process.argv[2]
if (!bin) throw new Error("usage: bun interop.ts <blood-interop-binary>")
const results: Array<[string, boolean, string]> = []
const check = (name: string, ok: boolean, detail = ""): void => { results.push([name, ok, detail]) }
const fresh = (): string => mkdtempSync(join(tmpdir(), "bm-interop-"))
const blood = (...args: string[]) => spawnSync(bin, args, { encoding: "utf8" })
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function bloodAsync(args: string[]): { done: Promise<{ code: number | null, out: string, ms: number }>, firstLine: Promise<string> } {
  const started = performance.now()
  const child = spawn(bin, args)
  let out = ""
  let resolveLine: (line: string) => void
  const firstLine = new Promise<string>((resolve) => { resolveLine = resolve })
  child.stdout.on("data", (chunk) => {
    out += chunk
    if (out.includes("\n")) resolveLine(out.split("\n")[0]!)
  })
  const done = new Promise<{ code: number | null, out: string, ms: number }>((resolve) => {
    child.on("close", (code) => resolve({ code, out, ms: performance.now() - started }))
  })
  return { done, firstLine }
}

// A. A Blood-held lock is a Meridian-shaped owner record whose incarnation
//    Meridian's own capture reproduces, and Meridian waits behind it.
{
  const dir = fresh()
  setSessionStoreDir(dir)
  const held = bloodAsync(["hold", dir, "2500"])
  const line = await held.firstLine
  const pid = Number(line.split(" ")[1])
  const raw = readFileSync(join(dir, "sessions.json.lock"), "utf8")
  const owner = JSON.parse(raw)
  check("lock owner keys in Meridian's order", JSON.stringify(Object.keys(owner)) === JSON.stringify(["pid", "hostname", "token", "lockRegistryId", "incarnation"]), Object.keys(owner).join(","))
  check("lock owner hostname is os.hostname()", owner.hostname === hostname(), owner.hostname)
  const parsed = parseProcessIncarnation(owner.incarnation)
  const captured = captureProcessIncarnation(pid)
  check("Meridian parses the Blood incarnation", parsed !== undefined)
  check("Meridian's capture of the Blood pid equals Blood's own", JSON.stringify(parsed) === JSON.stringify(captured), `${JSON.stringify(parsed)} vs ${JSON.stringify(captured)}`)
  check("Meridian never reads the live Blood owner as dead", parsed !== undefined && probeProcessIncarnation(parsed) !== "dead")
  process.env.MERIDIAN_SESSION_LOCK_TIMEOUT_MS = "300"
  let timedOut = false
  try { await storeSharedSession("meridian-while-held", "m") } catch (error) { timedOut = /timed out waiting for lock/.test(String(error)) }
  check("Meridian times out behind a Blood-held lock", timedOut)
  delete process.env.MERIDIAN_SESSION_LOCK_TIMEOUT_MS
  const result = await held.done
  check("Blood releases the lock it held", result.code === 0 && !readdirSync(dir).includes("sessions.json.lock"), result.out)
  check("Meridian writes once Blood released", typeof await storeSharedSession("meridian-after", "m") === "string")
  rmSync(dir, { recursive: true, force: true })
}

// B. Blood waits behind a Meridian-held lock.
{
  const dir = fresh()
  setSessionStoreDir(dir)
  let child: ReturnType<typeof bloodAsync> | undefined
  const heldFor = 1500
  withLegacyStoreMaintenanceLock(dir, () => {
    child = bloodAsync(["store", dir, "blood-wait", "1"])
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, heldFor)
  })
  const result = await child!.done
  check("Blood waits behind a Meridian-held lock, then writes", result.code === 0 && result.ms >= heldFor - 100, `${Math.round(result.ms)} ms, ${result.out.trim()}`)
  check("Meridian reads Blood's write", lookupSharedSession("blood-wait-0")?.claudeSessionId === "blood-blood-wait-0")
  rmSync(dir, { recursive: true, force: true })
}

// C. Concurrent writers in both implementations lose no update.
{
  const dir = fresh()
  setSessionStoreDir(dir)
  const n = 40
  const bloodWriter = bloodAsync(["store", dir, "blood", String(n)])
  for (let i = 0; i < n; i++) await storeSharedSession(`meridian-${i}`, `meridian-meridian-${i}`, i)
  const result = await bloodWriter.done
  const snapshot = readSessionStoreSnapshot()
  const keys = Object.keys(snapshot)
  const missing = [...Array(n).keys()].flatMap((i) => [`blood-${i}`, `meridian-${i}`]).filter((k) => !keys.includes(k))
  check(`${2 * n} interleaved writes from both, none lost`, result.code === 0 && missing.length === 0 && keys.length === 2 * n, `blood: ${result.out.trim()}; missing ${missing.length}`)
  const file = readFileSync(join(dir, "sessions.json"), "utf8")
  const round = blood("roundtrip", join(dir, "sessions.json"))
  check("Blood round-trips the shared file byte for byte", round.stdout === file)
  check("Blood reads Meridian's mapping", blood("lookup", dir, "meridian-7").stdout.trim() === "meridian-meridian-7")
  check("only sessions.json is left behind", JSON.stringify(readdirSync(dir)) === JSON.stringify(["sessions.json"]), readdirSync(dir).join(","))
  rmSync(dir, { recursive: true, force: true })
}

// D. Blood recovers a stale lock whose owner Meridian would also call dead.
{
  const dir = fresh()
  setSessionStoreDir(dir)
  const self = captureProcessIncarnation()!
  const dead = { ...self, bootId: "00000000-0000-4000-8000-000000000000" }
  const lock = join(dir, "sessions.json.lock")
  writeFileSync(lock, JSON.stringify({ pid: self.pid, hostname: hostname(), token: "dead-token", lockRegistryId: "gone", incarnation: dead }))
  const past = new Date(Date.now() - 60_000)
  utimesSync(lock, past, past)
  check("Meridian's probe calls that owner dead", probeProcessIncarnation(dead) === "dead")
  const result = blood("store", dir, "after-stale", "1")
  check("Blood retires the dead owner's stale lock and writes", result.status === 0 && lookupSharedSession("after-stale-0") !== undefined, result.stdout.trim())
  check("no recovery claim or tombstone is left", JSON.stringify(readdirSync(dir)) === JSON.stringify(["sessions.json"]), readdirSync(dir).join(","))
  rmSync(dir, { recursive: true, force: true })
}


// --- P1c: turn locks, the lifecycle, GC, deleteSession and SDK gates ---

const tree = (dir: string): string[] => {
  const out: string[] = []
  const walk = (d: string, rel: string) => {
    for (const name of listDir(d).sort()) {
      const path = join(d, name)
      out.push(`${rel}${name}`)
      if (statSync(path).isDirectory()) walk(path, `${rel}${name}/`)
    }
  }
  if (existsSync(dir)) walk(dir, "")
  return out
}

// E. Turn locks exclude each other in both directions and recover crashed owners.
{
  const root = join(fresh(), "turn-locks")
  const coordinator = new CrossProcessTurnCoordinator(root, { acquireTimeoutMs: 300, staleAfterMs: 30_000 })
  const meridianLease = await coordinator.acquire("conversation-1")
  const blocked = blood("turn-try", root, "conversation-1", "300", "30000")
  check("Blood times out behind a Meridian turn lock", blocked.stdout.trim() === "timeout", blocked.stdout.trim())
  await meridianLease.release()
  const held = bloodAsync(["turn-hold", root, "conversation-1", "1500"])
  await held.firstLine
  let meridianTimedOut = false
  try { await (await coordinator.acquire("conversation-1")).release() } catch (error) {
    meridianTimedOut = (error as Error).name === "CrossProcessTurnAcquireTimeoutError"
  }
  check("Meridian times out behind a Blood turn lock", meridianTimedOut)
  const heldResult = await held.done
  check("Blood heartbeats and releases its turn lock", heldResult.code === 0 && heldResult.out.includes("released"), heldResult.out.trim())
  await (await coordinator.acquire("conversation-1")).release()
  check("Meridian acquires once Blood released", true)
  // A Meridian process that dies holding the lock.
  const crash = spawnSync("bun", ["-e", `
    const { CrossProcessTurnCoordinator } = await import(${JSON.stringify(resolve(import.meta.dir, "../../upstream/src/proxy/session/crossProcessTurnCoordinator.ts"))})
    await new CrossProcessTurnCoordinator(${JSON.stringify(root)}).acquire("conversation-2")
    process.exit(0)
  `], { encoding: "utf8" })
  check("a Meridian owner died holding a turn lock", crash.status === 0 && readdirSync(root).length === 1, crash.stderr)
  const recovered = blood("turn-try", root, "conversation-2", "3000", "200")
  check("Blood recovers the dead Meridian owner's turn lock", recovered.stdout.includes("acquired"), recovered.stdout.trim())
  // A Blood process killed holding the lock.
  const victim = bloodAsync(["turn-hold", root, "conversation-3", "60000"])
  const victimLine = await victim.firstLine
  process.kill(Number(victimLine.split(" ")[1]), "SIGKILL")
  await victim.done
  const recoverer = new CrossProcessTurnCoordinator(root, { acquireTimeoutMs: 5_000, staleAfterMs: 200, heartbeatIntervalMs: 50 })
  await (await recoverer.acquire("conversation-3")).release()
  check("Meridian recovers a killed Blood owner's turn lock", true)
  check("no turn-lock residue is left", readdirSync(root).length === 0, readdirSync(root).join(","))
}

// F. The lifecycle lock excludes both ways.
{
  const dir = fresh()
  const held = bloodAsync(["life-hold", dir, "1500"])
  await held.firstLine
  const lockText = readFileSync(join(dir, "session-gc.json.lock"), "utf8")
  const [ownerLine, timeLine, rest] = lockText.split("\n")
  check("the Blood lifecycle lock is `<owner>\\n<ms>\\n` with Meridian's owner fields", rest === "" && /^\d+$/.test(timeLine!)
    && JSON.stringify(Object.keys(JSON.parse(ownerLine!))) === JSON.stringify(["pid", "hostname", "token", "lockRegistryId", "incarnation"]), lockText)
  let lifecycleBlocked = false
  try { await prepareFork({ sessionId: "55555555-5555-4555-8555-555555555555", configDir: dir }, { storeDir: dir, lockWaitMs: 300 }) } catch (error) {
    lifecycleBlocked = /timed out waiting/.test(String(error))
  }
  check("Meridian times out behind a Blood lifecycle lock", lifecycleBlocked)
  await held.done
  let bloodResult: { code: number | null, out: string, ms: number } | undefined
  await withLegacyLifecycleMaintenanceLock(dir, async () => {
    const waiter = bloodAsync(["life-hold", dir, "0"])
    await sleep(1200)
    bloodResult = undefined
    void waiter.done.then((r) => { bloodResult = r })
    await sleep(10)
    check("Blood waits behind a Meridian lifecycle lock", bloodResult === undefined)
  })
  for (let i = 0; i < 200 && !bloodResult; i++) await sleep(10)
  check("Blood takes the lifecycle lock once Meridian released it", bloodResult?.code === 0, bloodResult?.out)
  rmSync(dir, { recursive: true, force: true })
}

// G. The same lifecycle transactions write the same session-gc.json.
{
  const base = fresh()
  mkdirSync(join(base, "config"))
  mkdirSync(join(base, "project"))
  const ids = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333", "44444444-4444-4444-8444-444444444444"]
  const locs = ids.map((sessionId) => ({ sessionId, configDir: join(base, "config"), projectDir: join(base, "project") }))
  const options = { storeDir: base, preparedGraceMs: 0, retiredGraceMs: 0 }
  const a = await registerLiveTranscript({ ...locs[0]! }, options)
  await prepareForkForPublication({ ...locs[1]! }, options)
  const c = await prepareFork({ ...locs[2]! }, options)
  await commitFork(c, options)
  const d = await prepareFork({ ...locs[3]! }, options)
  await abandonFork(d, options)
  const lease = await acquireActiveTranscriptLease([a], options)
  await attachActiveTranscriptExecutor(lease, captureProcessIncarnation()!, options, true)
  await releaseActiveTranscriptLease(lease, options)
  await reconcile([a, c], options)
  const meridianText = readFileSync(join(base, "session-gc.json"), "utf8")
  rmSync(join(base, "session-gc.json"))
  const script = blood("life-script", base, base)
  const bloodText = readFileSync(join(base, "session-gc.json"), "utf8")
  const normalise = (text: string) => text
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (u) => ids.includes(u) ? u : "U")
    .replace(/\d{13}(\.\d+)?/g, "T")
    .replace(/"pid":\d+/g, "\"pid\":P")
    .replace(/"startId":"[^"]*"/g, "\"startId\":\"S\"")
  check("Blood's lifecycle sequence writes Meridian's session-gc.json (uuids, times, pids normalised)",
    script.status === 0 && normalise(bloodText) === normalise(meridianText), `${script.stdout}\n${normalise(bloodText)}\n${normalise(meridianText)}`)
  const parsed = parseLegacySidecar(bloodText)
  check("Meridian's codec accepts Blood's session-gc.json", Object.keys(parsed.resources).length === 4)
  check("only session-gc.json is left beside the transcripts", JSON.stringify(readdirSync(base).sort()) === JSON.stringify(["config", "project", "session-gc.json"]), readdirSync(base).join(","))
  rmSync(base, { recursive: true, force: true })
}

// H. Blood's fenced GC child deletes what Meridian's lifecycle retired.
{
  const base = fresh()
  const config = join(base, "config")
  const project = join(base, "project")
  mkdirSync(project, { recursive: true })
  const realProject = realpathSync(project)
  const projects = join(config, "projects", realProject.replace(/[^a-zA-Z0-9]/g, "-"))
  mkdirSync(projects, { recursive: true })
  const present = "66666666-6666-4666-8666-666666666666"
  const absent = "77777777-7777-4777-8777-777777777777"
  writeFileSync(join(projects, `${present}.jsonl`), "{\"type\":\"user\"}\n")
  mkdirSync(join(projects, present, "subagents"), { recursive: true })
  const options = { storeDir: base, preparedGraceMs: 0, retiredGraceMs: 0 }
  for (const sessionId of [present, absent]) {
    const exact = await prepareFork({ sessionId, configDir: config, projectDir: project }, options)
    await abandonFork(exact, options)
  }
  const gc = blood("gc", base)
  check("Blood's GC deletes one transcript and tombstones the absent one", gc.stdout.trim() === "deleted=1 notFound=1 failed=0 deferred=0", gc.stdout.trim() + gc.stderr)
  check("the transcript and its directory are gone", !existsSync(join(projects, `${present}.jsonl`)) && !existsSync(join(projects, present)))
  const states = Object.values(parseLegacySidecar(readFileSync(join(base, "session-gc.json"), "utf8")).resources).map((r) => r.state)
  check("Meridian reads both resources as deleted", JSON.stringify(states) === JSON.stringify(["deleted", "deleted"]), JSON.stringify(states))
  check("the deletion gate is removed", readdirSync(join(base, "deletion-gates")).length === 0)
  rmSync(base, { recursive: true, force: true })
}

// I. deleteSession: Blood's port against the SDK's own, on identical trees.
{
  const base = fresh()
  const project = join(base, "work", "proj")
  mkdirSync(project, { recursive: true })
  const real = realpathSync(project)
  const longProject = join(base, "x".repeat(220))
  mkdirSync(longProject)
  const sid = (n: number) => `${String(n).repeat(8)}-aaaa-4aaa-8aaa-${String(n).repeat(12)}`
  const seed = (config: string) => {
    const dirFor = (path: string) => join(config, "projects", path.replace(/[^a-zA-Z0-9]/g, "-"))
    const normal = dirFor(real)
    mkdirSync(normal, { recursive: true })
    writeFileSync(join(normal, `${sid(1)}.jsonl`), "x\n")
    writeFileSync(join(normal, `${sid(2)}.jsonl`), "")
    mkdirSync(join(normal, sid(1)))
    const other = dirFor("/somewhere/else")
    mkdirSync(other, { recursive: true })
    writeFileSync(join(other, `${sid(3)}.jsonl`), "y\n")
  }
  const cases: Array<[string, string | undefined]> = [
    [sid(1), project], [sid(2), project], [sid(3), project], [sid(3), undefined], [sid(4), undefined], ["not-a-uuid", undefined], [sid(5), longProject],
  ]
  for (const [id, dir] of cases) {
    const sdkConfig = join(base, `sdk-${id}-${dir ? "dir" : "nodir"}`)
    const bloodConfig = join(base, `blood-${id}-${dir ? "dir" : "nodir"}`)
    seed(sdkConfig)
    seed(bloodConfig)
    process.env.CLAUDE_CONFIG_DIR = sdkConfig
    let sdkVerdict = "ok"
    try { await deleteSession(id, dir ? { dir } : undefined) } catch (error) { sdkVerdict = (error as Error).message }
    delete process.env.CLAUDE_CONFIG_DIR
    const bloodVerdict = blood("delete-session", bloodConfig, id, dir ?? "").stdout.trim()
    check(`deleteSession(${id.slice(0, 8)}, ${dir ? "dir" : "no dir"}) matches the SDK`,
      bloodVerdict === sdkVerdict && JSON.stringify(tree(sdkConfig)) === JSON.stringify(tree(bloodConfig)), `${bloodVerdict} vs ${sdkVerdict}`)
  }
  rmSync(base, { recursive: true, force: true })
}

// J. SDK process gates: Meridian's wrapper and gate script, byte for byte.
{
  const root = join(fresh(), "sdk-process-gates")
  const gate = await createSdkProcessGate(root, async () => undefined)
  const spec = { command: "/bin/echo", args: ["it's", "a b", "$HOME", ""], cwd: realpathSync(tmpdir()), env: { A: "1", "B": "x'y", PATH: "/usr/bin:/bin" } }
  const child = gate.spawnClaudeCodeProcess({ ...spec, signal: new AbortController().signal } as never) as unknown as { spawnargs: string[] }
  let gateText = ""
  for (let i = 0; i < 200 && !gateText; i++) {
    const name = readdirSync(root).find((n) => n.endsWith(".gate"))
    if (name) gateText = readFileSync(join(root, name), "utf8")
    else await sleep(5)
  }
  check("the Blood gate wrapper is Meridian's", blood("gate-wrapper").stdout === child.spawnargs[2], JSON.stringify(child.spawnargs))
  await gate.closeAndJoin()
  const specPath = join(root, "..", "spec.json")
  writeFileSync(specPath, JSON.stringify(spec))
  check("the Blood gate script is Meridian's", blood("gate-script", specPath).stdout === gateText, `${JSON.stringify(blood("gate-script", specPath).stdout)} vs ${JSON.stringify(gateText)}`)
  check("closeAndJoin leaves the gate root empty", readdirSync(root).length === 0)
}

setSessionStoreDir(null)
let failed = 0
for (const [name, ok, detail] of results) {
  if (!ok) failed++
  console.log(`${ok ? "pass" : "FAIL"}  ${name}${ok || !detail ? "" : `  (${detail})`}`)
}
console.log(`${results.length - failed}/${results.length} interop checks passed`)
process.exit(failed ? 1 : 0)
