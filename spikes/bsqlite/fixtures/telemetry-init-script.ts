// Emits a Blood-driver script that replays upstream telemetry/sqlite.ts's
// initializeDatabase() verbatim: the pragmas, METRICS_SCHEMA, LOGS_SCHEMA and
// every METRICS_MIGRATIONS entry, each as its own exec (as upstream does).
// Usage: bun fixtures/telemetry-init-script.ts DB_PATH > script.bsq
import { readFileSync } from "node:fs"

const db = process.argv[2]
const src = readFileSync(new URL("../../../upstream/src/telemetry/sqlite.ts", import.meta.url), "utf8")
const block = (name: string) => {
  const m = new RegExp(`const ${name} = \`([\\s\\S]*?)\``).exec(src)
  if (!m) throw new Error(`no ${name}`)
  return m[1]!.trim()
}
const migrations = /const METRICS_MIGRATIONS = \[([\s\S]*?)\]/.exec(src)![1]!
  .split("\n").map(l => /"([^"]+)"/.exec(l)?.[1]).filter((s): s is string => !!s)

const parts = [
  `open rw ${db}`,
  "exec\nPRAGMA busy_timeout = 1000",
  "exec\nPRAGMA journal_mode = DELETE",
  "query\nPRAGMA journal_mode",
  "exec\nPRAGMA synchronous = NORMAL",
  `exec\n${block("METRICS_SCHEMA")}`,
  `exec\n${block("LOGS_SCHEMA")}`,
  ...migrations.map(sql => `print ${sql}\n;;\nexec\n${sql}`),
  "query\nSELECT name, type, \"notnull\", dflt_value FROM pragma_table_info('metrics') ORDER BY cid",
  "query\nSELECT type, name FROM sqlite_master ORDER BY type, name",
  "query\nPRAGMA integrity_check",
]
console.log(parts.join("\n;;\n"))
