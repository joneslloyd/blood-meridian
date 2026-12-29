// bun --preload hook: records every SQL statement upstream's bookkeeping runs
// through bun:sqlite (file, SQL, positional parameters) to $SQL_TRACE as
// JSONL. Upstream code is not modified; only bun:sqlite's prototypes are.
import { Database } from "bun:sqlite"
import { appendFileSync } from "node:fs"

const trace = process.env.SQL_TRACE
if (!trace) throw new Error("SQL_TRACE is not set")
const fileOf = new WeakMap<object, string>()
const proto = Database.prototype as unknown as Record<string, (...a: unknown[]) => unknown>

function log(db: object, op: string, sql: string, params: unknown[]): void {
  const enc = params.map(p => typeof p === "bigint" ? { bigint: String(p) }
    : p instanceof Uint8Array ? { blob: Buffer.from(p).toString("hex") } : p)
  appendFileSync(trace!, JSON.stringify({ pid: process.pid, file: fileOf.get(db) ?? (db as { filename?: string }).filename,
    op, sql, params: enc }) + "\n")
}

const origPrepare = proto.prepare!
proto.prepare = function (this: object, sql: unknown, ...rest: unknown[]) {
  const st = origPrepare.call(this, sql, ...rest) as Record<string, (...a: unknown[]) => unknown>
  const db = this
  for (const op of ["get", "all", "run", "values"]) {
    const orig = st[op]
    if (typeof orig !== "function") continue
    st[op] = function (this: unknown, ...params: unknown[]) {
      log(db, op, String(sql), params)
      return orig.apply(this, params)
    }
  }
  return st
}
const origExec = proto.exec ?? proto.run
proto.exec = function (this: object, sql: unknown, ...params: unknown[]) {
  log(this, "exec", String(sql), params)
  return origExec!.call(this, sql, ...params)
}
