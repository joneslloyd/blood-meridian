// Collapses a SQL trace (trace-preload.ts) to unique statements, keeping up to
// three distinct parameter samples each, and drops the in-memory engine probe.
// Usage: bun fixtures/dedupe-trace.ts TRACE.jsonl... > unique.json
import { readFileSync } from "node:fs"

type Entry = { sql: string; ops: string[]; files: string[]; count: number; samples: unknown[][] }
const unique = new Map<string, Entry>()
const norm = (s: string) => s.replace(/\s+/g, " ").trim()
for (const path of process.argv.slice(2)) {
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line) continue
    const r = JSON.parse(line) as { file: string; op: string; sql: string; params: unknown[] }
    const key = norm(r.sql)
    let e = unique.get(key)
    if (!e) unique.set(key, e = { sql: r.sql, ops: [], files: [], count: 0, samples: [] })
    e.count++
    if (!e.ops.includes(r.op)) e.ops.push(r.op)
    const kind = r.file === ":memory:" ? "memory"
      : /maintenance\.sqlite/.test(r.file) ? "guard" : /bookkeeping\.sqlite/.test(r.file) ? "main" : "other"
    if (!e.files.includes(kind)) e.files.push(kind)
    const sample = JSON.stringify(r.params)
    if (e.samples.length < 3 && !e.samples.some(s => JSON.stringify(s) === sample)) e.samples.push(r.params)
  }
}
console.log(JSON.stringify([...unique.values()].sort((a, b) => b.count - a.count), null, 1))
