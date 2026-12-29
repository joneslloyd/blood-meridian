// Reads a telemetry.db back through upstream's own store (libsql) and prints
// what Meridian's dashboard code would see: getRecent's mapped rows (JSON
// columns parsed), getLastForSession, describe() and the diagnostic logs.
// Usage: NODE_PATH=fixtures/node_modules bun fixtures/read-telemetry.ts DB_PATH [REQUEST_ID]
import { dirname, join } from "node:path"

const path = process.argv[2]!
process.env.HOME = dirname(path)
process.env.MERIDIAN_CONFIG_DIR = join(dirname(path), "config")
const { createSqliteStores } = await import("../../../upstream/src/telemetry/sqlite.ts")
const stores = createSqliteStores(path, 3650)
const wanted = process.argv[3]
const recent = stores.telemetry.getRecent({ limit: 100_000 })
console.log(JSON.stringify({
  size: stores.telemetry.size,
  row: wanted ? recent.find(r => r.requestId === wanted) : recent[0],
  lastForSdk1: stores.telemetry.getLastForSession("sdk-1")?.requestId,
  logs: stores.diagnostics.getRecent({ limit: 10 }).map(l => `${l.level}/${l.category}/${l.requestId ?? "-"}: ${l.message}`),
}, null, 1))
stores.close()
