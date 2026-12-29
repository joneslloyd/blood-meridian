// Builds the two legacy telemetry shapes a Blood port must upgrade in place,
// with libsql (the engine upstream uses):
//   old-schema.db : metrics without the 12 columns METRICS_MIGRATIONS adds
//   wal.db        : current schema in WAL mode (pre-DELETE-journal builds),
//                   left with uncheckpointed frames by a SIGKILL
// Usage: NODE_PATH=fixtures/node_modules bun fixtures/gen-telemetry-legacy.ts OUT_DIR
import { mkdirSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import Database from "libsql"

const out = resolve(process.argv[2] ?? "")
if (!process.argv[2] || !out.includes("/T/") && !out.startsWith("/tmp/") && !out.startsWith("/private/tmp/"))
  throw new Error(`refusing non-temp output dir: ${out}`)
mkdirSync(out, { recursive: true })
const src = readFileSync(new URL("../../../upstream/src/telemetry/sqlite.ts", import.meta.url), "utf8")
const block = (name: string) => new RegExp(`const ${name} = \`([\\s\\S]*?)\``).exec(src)![1]!
const migrated = /const METRICS_MIGRATIONS = \[([\s\S]*?)\]/.exec(src)![1]!
  .split("\n").map(l => /ADD COLUMN (\w+)/.exec(l)?.[1]).filter((s): s is string => !!s)

let oldSchema = block("METRICS_SCHEMA")
for (const col of migrated) oldSchema = oldSchema.replace(new RegExp(`\\n\\s*${col}\\s[^\\n]*`), "")
oldSchema = oldSchema.replace(/,(\s*\);)/, "$1")
const old = new Database(join(out, "old-schema.db"))
old.exec(oldSchema.replace(/CREATE INDEX IF NOT EXISTS idx_metrics_session_success[^\n]*\n/, ""))
old.exec(block("LOGS_SCHEMA"))
old.prepare(`INSERT INTO metrics (request_id, timestamp, model, mode, is_resume, is_passthrough, status,
  queue_wait_ms, proxy_overhead_ms, upstream_duration_ms, total_duration_ms, content_blocks, text_events)
  VALUES ('old-1', 1798000000000, 'claude-3', 'stream', 0, 0, 200, 1, 2, 3, 4, 1, 1)`).run()
old.close()

const wal = new Database(join(out, "wal.db"))
wal.pragma("journal_mode = WAL")
wal.exec(block("METRICS_SCHEMA"))
wal.exec(block("LOGS_SCHEMA"))
wal.pragma("wal_checkpoint(TRUNCATE)")
for (let i = 0; i < 20; i++)
  wal.prepare("INSERT INTO diagnostic_logs (timestamp, level, category, request_id, message) VALUES (?, 'info', 'session', NULL, ?)")
    .run(1798000000000 + i, `wal row ${i}`)
console.log(JSON.stringify({ migrated, sqlite: (wal.prepare("select sqlite_version() v").get() as { v: string }).v }))
process.kill(process.pid, "SIGKILL")
