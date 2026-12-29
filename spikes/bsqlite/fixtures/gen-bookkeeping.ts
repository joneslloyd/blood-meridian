// Builds session-bookkeeping.sqlite (+ the maintenance guard) through
// upstream's own bookkeeping code under bun:sqlite: fresh READY bootstrap,
// storeSharedSession writes, lifecycle resource registration and a PASSIVE
// checkpoint. With KEEP_WAL=1 the process exits without closing, leaving
// uncheckpointed WAL frames and a live -shm, as after a crash.
//
// Usage: bun fixtures/gen-bookkeeping.ts OUT_DIR
import { mkdirSync, chmodSync } from "node:fs"
import { join, resolve } from "node:path"

const out = resolve(process.argv[2] ?? "")
if (!process.argv[2] || !out.includes("/T/") && !out.startsWith("/tmp/") && !out.startsWith("/private/tmp/"))
  throw new Error(`refusing non-temp output dir: ${out}`)
const sessionDir = join(out, "sessions")
mkdirSync(sessionDir, { recursive: true, mode: 0o700 })
chmodSync(sessionDir, 0o700)
mkdirSync(join(out, "config"), { recursive: true })
process.env.HOME = out
process.env.MERIDIAN_CONFIG_DIR = join(out, "config")
process.env.MERIDIAN_SESSION_DIR = sessionDir
process.env.MERIDIAN_BOOKKEEPING = "sqlite"

const up = "../../../upstream/src/proxy/session/bookkeeping"
const legacy = await import("../../../upstream/src/proxy/sessionStore.ts")
legacy.setSessionStoreDir(sessionDir)
const { initializeSessionBookkeeping, checkpointBookkeeping } = await import(`${up}/database.ts`)
const { storeSharedSession } = await import(`${up}/storeWriteSql.ts`)
const { registerLiveTranscript } = await import(`${up}/lifecycleRegisterSql.ts`)
const { lookupSharedSessionResult } = await import(`${up}/storeMappingsSql.ts`)

const handle = initializeSessionBookkeeping(sessionDir)
const generations: Record<string, unknown> = {}
for (let i = 0; i < 5; i++) {
  const key = `ses_${i}`
  const claude = `claude-${i}`
  const current = { sessionId: claude, configDir: sessionDir }
  await registerLiveTranscript({ ...current }, { storeDir: sessionDir })
  generations[key] = storeSharedSession(sessionDir, key, claude, i + 1, `lineage-${i}`, [`h${i}a`, `h${i}b`],
    [null], { inputTokens: 10 * i }, undefined, undefined, undefined, current)
}
// A replaced mapping gives previous_* columns and a second pin.
await registerLiveTranscript({ sessionId: "claude-0b", configDir: sessionDir }, { storeDir: sessionDir })
generations["ses_0'"] = storeSharedSession(sessionDir, "ses_0", "claude-0b", 9, "lineage-0b", ["x"], [null],
  undefined, undefined, undefined, undefined, { sessionId: "claude-0b", configDir: sessionDir },
  { sessionId: "claude-0", configDir: sessionDir })
const lookup = lookupSharedSessionResult(sessionDir, "ses_0")
const checkpoint = checkpointBookkeeping(sessionDir, "PASSIVE")
// SNAPSHOT=path copies the fully checkpointed main file here and marks the
// SQL trace, so replay.ts can re-run the next transaction from Blood.
if (process.env.SNAPSHOT) {
  const { copyFileSync, appendFileSync } = await import("node:fs")
  copyFileSync(join(sessionDir, "session-bookkeeping.sqlite"), process.env.SNAPSHOT)
  if (process.env.SQL_TRACE) appendFileSync(process.env.SQL_TRACE, JSON.stringify({ marker: "snapshot" }) + "\n")
}
// One more write after the checkpoint, so the WAL holds frames main lacks.
await registerLiveTranscript({ sessionId: "claude-tail", configDir: sessionDir }, { storeDir: sessionDir })
storeSharedSession(sessionDir, "ses_tail", "claude-tail", 1, "lineage-tail", ["t"], [null], undefined, undefined,
  undefined, undefined, { sessionId: "claude-tail", configDir: sessionDir })
console.log(JSON.stringify({ sessionDir, generations, lookup, checkpoint }, null, 0))
if (process.env.KEEP_WAL === "1") process.kill(process.pid, "SIGKILL")
handle.close()
