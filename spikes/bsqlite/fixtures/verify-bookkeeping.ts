// Opens a session directory through upstream's own bookkeeping runtime, which
// validates application_id, user_version, the exact sqlite_master text,
// quick_check, foreign_key_check, the counters, pins and resource rows, then
// prints a lookup through upstream's store API.
// Usage: bun fixtures/verify-bookkeeping.ts SESSION_DIR KEY
import { dirname, join } from "node:path"

const [sessionDir, key] = process.argv.slice(2) as [string, string]
process.env.HOME = dirname(sessionDir)
process.env.MERIDIAN_CONFIG_DIR = join(dirname(sessionDir), "config")
process.env.MERIDIAN_SESSION_DIR = sessionDir
const up = "../../../upstream/src/proxy/session/bookkeeping"
const legacy = await import("../../../upstream/src/proxy/sessionStore.ts")
legacy.setSessionStoreDir(sessionDir)
const { initializeSessionBookkeeping } = await import(`${up}/database.ts`)
const { lookupSharedSessionResult } = await import(`${up}/storeMappingsSql.ts`)
const handle = initializeSessionBookkeeping(sessionDir)
const result = lookupSharedSessionResult(sessionDir, key)
console.log(JSON.stringify({ opened: true, status: result.status, generation: result.generation,
  claudeSessionId: result.session?.claudeSessionId, currentTranscript: result.session?.currentTranscript }))
handle.close()
