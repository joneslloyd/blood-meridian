// Interoperability checks between Blood Meridian's JSON session store and
// Meridian's own `sessionStore.ts`, sharing one temporary store directory.
//
//   bun docs/session-reference/interop.ts <path-to-blood-interop-binary>
//
// The binary is a build of `blood_meridian.session.interop_run` (see
// session_interop.blood). Nothing here touches ~/.cache/meridian.

import { spawn, spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync, readdirSync } from "node:fs"
import { hostname, tmpdir } from "node:os"
import { join } from "node:path"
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

setSessionStoreDir(null)
let failed = 0
for (const [name, ok, detail] of results) {
  if (!ok) failed++
  console.log(`${ok ? "pass" : "FAIL"}  ${name}${ok || !detail ? "" : `  (${detail})`}`)
}
console.log(`${results.length - failed}/${results.length} interop checks passed`)
process.exit(failed ? 1 : 0)
