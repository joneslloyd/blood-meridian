// Differential test: every unique SQL statement upstream's bookkeeping ran
// (from dedupe-trace.ts), with its recorded parameters, executed by real
// SQLite (bun:sqlite) and by Blood (the bsqlite driver) against identical
// copies of a bookkeeping fixture. Reads compare rows; writes run inside
// BEGIN ... ROLLBACK and compare change counts; pragma setters each get a
// fresh copy; DDL runs on an empty database and compares sqlite_master.
//
// Usage: bun fixtures/difftest.ts UNIQUE.json MAIN.sqlite GUARD.sqlite WORK_DIR BSQ
import { Database } from "bun:sqlite"
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { spawnSync } from "node:child_process"

type Entry = { sql: string; ops: string[]; files: string[]; count: number; samples: unknown[][] }
const [uniquePath, mainFixture, guardFixture, work, bsq] = process.argv.slice(2) as [string, string, string, string, string]
const unique = JSON.parse(readFileSync(uniquePath, "utf8")) as Entry[]
mkdirSync(work, { recursive: true })

const norm = (s: string) => s.replace(/\s+/g, " ").trim()
const first = (s: string) => norm(s).split(" ")[0]!.toUpperCase()
const decode = (p: unknown): unknown => p && typeof p === "object"
  ? "bigint" in p ? BigInt((p as { bigint: string }).bigint) : Buffer.from((p as { blob: string }).blob, "hex")
  : p
const hex = (s: string) => Buffer.from(s, "utf8").toString("hex")
function bloodParam(p: unknown): string {
  if (p === null || p === undefined) return "n"
  if (typeof p === "bigint") return `i:${p}`
  if (typeof p === "number") return Number.isInteger(p) ? `i:${p}` : `r:${p}`
  if (typeof p === "string") return /[\n\r]|^\s|\s$/.test(p) || p === "" ? `h:${hex(p)}` : `t:${p}`
  if (p instanceof Uint8Array) return `b:${Buffer.from(p).toString("hex")}`
  throw new Error(`unsupported parameter ${typeof p}`)
}
function render(v: unknown): string {
  if (v === null) return "NULL"
  if (typeof v === "bigint") return String(v)
  if (typeof v === "number") return Number.isInteger(v) ? v.toFixed(1) : String(v)
  if (v instanceof Uint8Array) return `x'${Buffer.from(v).toString("hex")}'`
  return String(v)
}
const errClass = (m: string) => /constraint|UNIQUE|CHECK|FOREIGN KEY|NOT NULL/i.test(m) ? "ERR constraint" : `ERR ${m}`

type Case = { id: string; entry: Entry; kind: "read" | "write" | "pragma-get" | "pragma-set" | "ddl" | "control";
  target: "main" | "guard" | "fresh"; params: unknown[] }
const cases: Case[] = []
unique.forEach((entry, n) => {
  const word = first(entry.sql)
  const s = norm(entry.sql).toUpperCase()
  const kind: Case["kind"] = ["BEGIN", "COMMIT", "ROLLBACK", "END", "SAVEPOINT", "RELEASE"].includes(word) ? "control"
    : word === "CREATE" || word === "DROP" || word === "ALTER" ? "ddl"
    : word === "PRAGMA" ? (s.includes("=") ? "pragma-set" : "pragma-get")
    : word === "SELECT" || word === "WITH" || word === "VALUES" || word === "EXPLAIN" ? "read" : "write"
  const target: Case["target"] = kind === "ddl" || (entry.files.length === 1 && entry.files[0] === "memory") ? "fresh"
    : entry.files.includes("main") ? "main" : entry.files.includes("guard") ? "guard" : "fresh"
  const samples = entry.samples.length ? entry.samples : [[]]
  samples.forEach((params, k) => cases.push({ id: `${n}.${k}`, entry, kind, target, params: params.map(decode) }))
})

function freshCopy(target: Case["target"], tag: string): string {
  const dir = join(work, tag)
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  const path = join(dir, target === "guard" ? "guard.sqlite" : "main.sqlite")
  if (target !== "fresh") copyFileSync(target === "guard" ? guardFixture : mainFixture, path)
  return path
}

// --- reference side (real SQLite) ---
function refRun(db: Database, c: Case): string {
  try {
    if (c.kind === "write") {
      db.exec("BEGIN")
      try {
        if (/\bRETURNING\b/i.test(c.entry.sql)) return rows(db.prepare(c.entry.sql), c.params)
        db.prepare(c.entry.sql).run(...(c.params as never[]))
        // SQLite's own changes(), as upstream's NativeStatement.run reads it.
        return `ok changes=${db.prepare("SELECT changes() AS changes").values()[0]![0]}`
      } finally { db.exec("ROLLBACK") }
    }
    if (c.kind === "ddl") {
      db.exec(c.entry.sql)
      return rows(db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_master ORDER BY type,name"), [])
    }
    return rows(db.prepare(c.entry.sql), c.params)
  } catch (e) {
    return errClass((e as Error).message)
  }
}
function rows(st: ReturnType<Database["prepare"]>, params: unknown[]): string {
  const out = (st as unknown as { values: (...a: unknown[]) => unknown[][] }).values(...params)
  const cols = st.columnNames.join("|")
  return [`cols: ${cols}`, ...out.map(r => r.map(render).join("|"))].join("\n")
}

// --- Blood side ---
function bloodBlock(c: Case): string {
  const params = c.params.length ? `\n--params\n${c.params.map(bloodParam).join("\n")}` : ""
  const sql = c.entry.sql.trim()
  if (c.kind === "write") {
    const verb = /\bRETURNING\b/i.test(sql) ? "returning" : "exec"
    const changes = verb === "exec" ? "\n;;\nquery\nSELECT changes() AS changes" : ""
    return `print #${c.id}\n;;\nexec\nBEGIN\n;;\n${verb}\n${sql}${params}${changes}\n;;\nexec\nROLLBACK`
  }
  if (c.kind === "ddl")
    return `print #${c.id}\n;;\nexec\n${sql}\n;;\nquery\nSELECT type,name,tbl_name,sql FROM sqlite_master ORDER BY type,name`
  return `print #${c.id}\n;;\nquery\n${sql}${params}`
}
function runBlood(path: string, blocks: string[]): Map<string, string> {
  const script = join(work, `script-${Math.random().toString(36).slice(2)}.bsq`)
  writeFileSync(script, [`open rw ${path}`, ...blocks].join("\n;;\n") + "\n")
  const r = spawnSync(bsq, [script], { encoding: "utf8", maxBuffer: 1 << 28 })
  const out = new Map<string, string>()
  if (r.stdout.startsWith("ERR open")) { out.set("__open__", r.stdout.trim()); return out }
  let id = ""
  let buf: string[] = []
  for (const line of r.stdout.split("\n")) {
    const m = /^== #(\S+)$/.exec(line)
    if (m) { if (id) out.set(id, buf.join("\n").trim()); id = m[1]!; buf = []; continue }
    buf.push(line)
  }
  if (id) out.set(id, buf.join("\n").trim())
  return out
}
function normaliseBlood(c: Case, raw: string | undefined): string {
  if (raw === undefined) return "<missing>"
  let lines = raw.split("\n")
  if (c.kind === "write") {
    lines = lines.slice(1, lines.length - 1) // drop BEGIN's and ROLLBACK's lines
    const l = lines[0] ?? ""
    if (l.startsWith("ok changes=") && lines[1] === "cols: changes") return `ok changes=${lines[2]}`
  }
  if (c.kind === "ddl") lines = lines.filter(l => !l.startsWith("ok changes="))
  const text = lines.join("\n")
  if (text.startsWith("ERR ")) return errClass(text.slice(4))
  return text
}

const results: Array<{ id: string; kind: string; target: string; status: string; sql: string; ref: string; blood: string }> = []
function record(c: Case, ref: string, blood: string) {
  const status = ref === blood ? "same" : blood.startsWith("ERR unsupported") ? "unsupported"
    : blood.startsWith("ERR SQL syntax") ? "syntax" : "differs"
  results.push({ id: c.id, kind: c.kind, target: c.target, status, sql: norm(c.entry.sql), ref, blood })
}

// Batched targets: reads and rolled-back writes share one copy per target.
for (const target of ["main", "guard"] as const) {
  const batch = cases.filter(c => c.target === target && (c.kind === "read" || c.kind === "write" || c.kind === "pragma-get"))
  const refPath = freshCopy(target, `ref-${target}`)
  const ref = new Database(refPath, { safeIntegers: true })
  const refOut = batch.map(c => refRun(ref, c))
  ref.close()
  const bloodPath = freshCopy(target, `blood-${target}`)
  const bloodOut = runBlood(bloodPath, batch.map(bloodBlock))
  if (bloodOut.has("__open__")) console.error(`${target}: ${bloodOut.get("__open__")}`)
  batch.forEach((c, i) => record(c, refOut[i]!, normaliseBlood(c, bloodOut.get(c.id) ?? bloodOut.get("__open__"))))
}
// One fresh copy each: pragma setters, DDL, and anything aimed at a fresh db.
for (const c of cases.filter(c => c.kind === "pragma-set" || c.kind === "ddl" || (c.target === "fresh" && c.kind !== "control"))) {
  const refPath = freshCopy(c.target, `ref-one`)
  const ref = new Database(refPath, { safeIntegers: true, create: true })
  const refOut = refRun(ref, c)
  ref.close()
  const bloodPath = freshCopy(c.target, `blood-one`)
  const out = runBlood(bloodPath, [bloodBlock(c)])
  record(c, refOut, normaliseBlood(c, out.get(c.id) ?? out.get("__open__")))
}
for (const c of cases.filter(c => c.kind === "control")) record(c, "control", "control")

writeFileSync(join(work, "results.json"), JSON.stringify(results, null, 1))
const tally: Record<string, number> = {}
for (const r of results) tally[r.status] = (tally[r.status] ?? 0) + 1
const stmts = new Map<string, string>()
for (const r of results) {
  const prev = stmts.get(r.sql)
  if (!prev || prev === "same" || prev === "control") stmts.set(r.sql, r.status)
}
const byStmt: Record<string, number> = {}
for (const s of stmts.values()) byStmt[s] = (byStmt[s] ?? 0) + 1
console.log(JSON.stringify({ cases: results.length, tally, statements: stmts.size, byStatement: byStmt }))
for (const r of results) if (r.status !== "same" && r.status !== "control")
  console.log(`\n[${r.status}] #${r.id} ${r.kind}/${r.target}: ${r.sql.slice(0, 300)}\n  ref:   ${r.ref.replace(/\n/g, " / ").slice(0, 200)}\n  blood: ${r.blood.replace(/\n/g, " / ").slice(0, 200)}`)
if (existsSync(join(work, "ref-one"))) rmSync(join(work, "ref-one"), { recursive: true })
