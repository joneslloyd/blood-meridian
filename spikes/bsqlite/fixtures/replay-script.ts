// Turns the main-database statements recorded after gen-bookkeeping.ts's
// SNAPSHOT marker into a Blood-driver script, with the exact parameters
// upstream bound, so Blood can redo upstream's own write transactions.
// Usage: bun fixtures/replay-script.ts TRACE.jsonl DB_PATH > replay.bsq
import { readFileSync } from "node:fs"

const [tracePath, db] = process.argv.slice(2) as [string, string]
const lines = readFileSync(tracePath, "utf8").split("\n").filter(Boolean)
const start = lines.findIndex(l => l.includes('"marker":"snapshot"'))
if (start < 0) throw new Error("no snapshot marker")
const param = (p: unknown): string => {
  if (p === null) return "n"
  if (typeof p === "number") return Number.isInteger(p) ? `i:${p}` : `r:${p}`
  if (typeof p === "string") return /[\n\r]|^\s|\s$/.test(p) || p === "" ? `h:${Buffer.from(p).toString("hex")}` : `t:${p}`
  throw new Error(`unsupported parameter ${JSON.stringify(p)}`)
}
const blocks = [`open rw ${db}`]
for (const l of lines.slice(start + 1)) {
  const r = JSON.parse(l) as { file: string; op: string; sql: string; params: unknown[] }
  if (!r.file.endsWith("/session-bookkeeping.sqlite")) continue
  const sql = r.sql.trim()
  const verb = /^(SELECT|PRAGMA)\b/i.test(sql) ? "query" : "exec"
  const params = r.params.length ? `\n--params\n${r.params.map(param).join("\n")}` : ""
  blocks.push(`${verb}\n${sql}${params}`)
}
console.log(blocks.join("\n;;\n"))
