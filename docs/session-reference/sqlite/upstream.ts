// Upstream's own SQLite bookkeeping, driven from the Blood parity tests
// (task P1b). Every command opens the session directory through upstream's
// strict runtime open (initializeSessionBookkeeping), so a file it accepts is
// a file upstream accepts. Run under a temporary HOME only.
//
//   bun docs/session-reference/sqlite/upstream.ts verify DIR KEY... [route:ROUTE...]
//       prints one JSON line per lookup
//   bun docs/session-reference/sqlite/upstream.ts write DIR TAG
//       upstream writes: a mapping, a priority publication and an attempt
//   bun docs/session-reference/sqlite/upstream.ts interop DIR COUNT GO DONE
//       waits for the GO file, then admits COUNT store writes ("up-<i>")
//       through upstream's async admission while another process writes
//       too, then writes DONE

import { existsSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

const [command, directory, ...rest] = process.argv.slice(2) as [string, string, ...string[]]
if (!command || !directory) throw new Error("usage: upstream.ts verify|write|interop DIR ...")
if (!process.env.HOME || !directory.startsWith(process.env.HOME))
  throw new Error("run with HOME set to a temporary directory holding DIR")
process.env.MERIDIAN_CONFIG_DIR = join(dirname(directory), "config")
process.env.MERIDIAN_SESSION_DIR = directory
process.env.MERIDIAN_BOOKKEEPING = "sqlite"

const up = "../../../upstream/src/proxy"
const store = await import(`${up}/sessionStore.ts`)
const { initializeSessionBookkeeping } = await import(`${up}/session/bookkeeping/database.ts`)
const { sqliteSessionStoreBackend } = await import(`${up}/session/bookkeeping/sqliteStoreBackend.ts`)
const { withBookkeepingWriteAsync } = await import(`${up}/session/bookkeeping/transaction.ts`)

store.setSessionStoreDir(directory)
const handle = initializeSessionBookkeeping(directory)
store.setSessionStoreBackendForTest(sqliteSessionStoreBackend)
const admit = <T>(operation: () => T): Promise<T> =>
  withBookkeepingWriteAsync(directory, { scope: "store" }, operation)
try {
  if (command === "verify") {
    for (const arg of rest) {
      if (arg.startsWith("route:")) {
        const route = arg.slice("route:".length)
        const r = store.lookupPriorityAssignmentResult(route)
        console.log(JSON.stringify({ route, status: r.status, generation: r.generation,
          mappingKey: r.assignment?.mappingKey, blocked: r.attempt?.blocked ?? null }))
      } else {
        const r = store.lookupSharedSessionResult(arg)
        console.log(JSON.stringify({ key: arg, status: r.status, generation: r.generation,
          claudeSessionId: r.session?.claudeSessionId ?? null, messageCount: r.session?.messageCount ?? null,
          currentTranscript: r.session?.currentTranscript ?? null }))
      }
    }
  } else if (command === "write") {
    const tag = rest[0] ?? "up"
    const generation = (key: string) => {
      const r = store.lookupSharedSessionResult(key)
      if (r.status === "error") throw r.error
      return r.generation
    }
    const priority = (route: string) => {
      const r = store.lookupPriorityAssignmentResult(route)
      if (r.status === "error") throw r.error
      return r.generation
    }
    const stored = await admit(() => store.storeSharedSession(`${tag}-a`, `sdk-${tag}-a`, 3, "lin", ["h1", "h2", "h3"],
      [null, "u1", null], { input_tokens: 5 }, [["b1"], ["b2"], ["b3"]], undefined, undefined,
      { sessionId: `sdk-${tag}-a`, configDir: directory }))
    const published = await admit(() => store.storeSharedSessionAndPriorityAssignment({
      key: `${tag}-b`, claudeSessionId: `sdk-${tag}-b`, messageCount: 2, lineageHash: "lineage",
      messageHashes: ["a", "b"], messageBlockHashes: [["a"], ["b"]], expectedMappingGeneration: generation(`${tag}-b`),
      priority: { routeKey: `${tag}-route`, profileId: "p", lastHumanTurnDigest: "c".repeat(43),
        lastHumanTurnIssuedAt: 7, expectedAssignmentGeneration: priority(`${tag}-route`) } }))
    const claim = await admit(() => store.claimPriorityAttempt({ routeKey: `${tag}-route`,
      expectedAssignmentGeneration: priority(`${tag}-route`), turn: { turnId: "d".repeat(43), issuedAt: 8 } }))
    console.log(JSON.stringify({ stored, published: !!published, claim: !!claim }))
  } else if (command === "interop") {
    const [count, go, done] = rest as [string, string, string]
    while (!existsSync(go)) await Bun.sleep(5)
    let written = 0
    for (let i = 0; i < Number(count); i++) {
      const g = await admit(() => store.storeSharedSession(`up-${i}`, `sdk-up-${i}`, i + 1, `lin-${i}`))
      if (g) written++
      await Bun.sleep(1)
    }
    writeFileSync(done, JSON.stringify({ written }))
  } else {
    throw new Error(`unknown command ${command}`)
  }
} finally {
  store.setSessionStoreBackendForTest(null)
  handle.close()
}
