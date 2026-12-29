/**
 * SQLite state capture (telemetry.db, the SQLite bookkeeping store).
 *
 * A SQLite file is compared by its contents, never its bytes: page layout,
 * free lists and the WAL differ between two runs that stored the same rows.
 * Each database is copied, with its `-wal` and `-shm` files, to a scratch
 * directory (opening it in place could checkpoint the WAL and change the
 * state being captured), then read with the system `sqlite3`:
 *
 * - `schema`: every line of `sqlite3 .dump` that is not an `INSERT`, so
 *   tables, indexes, triggers, pragmas and the transaction framing compare
 *   as text;
 * - `tables`: each table's rows, the same rows `.dump` inserts, read with
 *   `sqlite3 -json` so every value keeps its column name. That lets the
 *   ordinary normalisation rules (epoch-ms under a time-named key, UUIDs)
 *   apply to rows the same way they apply to JSON files.
 *
 * A text column whose name ends in `_json` is replaced by
 * `{"$json": <parsed value>}` when, and only when, `JSON.stringify` of that value gives back exactly the
 * stored text, so the comparison stays byte-exact while ids and derived keys
 * inside it normalise like any JSON file's. Any other text stays a string.
 *
 * The `-wal`, `-shm` and `-journal` sidecars are listed but their bytes are
 * not compared (their content is already folded into the dump).
 */
import { spawnSync } from "node:child_process"
import { copyFileSync, existsSync, mkdtempSync, openSync, readSync, closeSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"

const MAGIC = "SQLite format 3\0"
export const SIDECARS = ["-wal", "-shm", "-journal"]

export function isSqlite(path: string): boolean {
  let fd: number | undefined
  try {
    fd = openSync(path, "r")
    const buf = Buffer.alloc(16)
    return readSync(fd, buf, 0, 16, 0) === 16 && buf.toString("latin1") === MAGIC
  } catch {
    return false
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

/** A sidecar of a SQLite database that sits beside it. */
export function isSqliteSidecar(path: string): boolean {
  const suffix = SIDECARS.find((s) => path.endsWith(s))
  return !!suffix && isSqlite(path.slice(0, -suffix.length))
}

/** `sqlite3 [-json] <db> <command>`; options must precede the database name. */
function sqlite3(db: string, command: string, json = false): string {
  const args = [...(json ? ["-json"] : []), db, command]
  const r = spawnSync("/usr/bin/sqlite3", args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 })
  if (r.status !== 0) throw new Error(`sqlite3 ${args.join(" ")} failed: ${r.stderr}`)
  return r.stdout
}

export interface SqliteDump {
  schema: string[]
  tables: Record<string, Record<string, unknown>[]>
}

export function dumpSqlite(path: string): SqliteDump {
  const dir = mkdtempSync(join(tmpdir(), "bm-harness-sqlite-"))
  try {
    const copy = join(dir, basename(path))
    copyFileSync(path, copy)
    for (const s of SIDECARS) if (existsSync(path + s)) copyFileSync(path + s, copy + s)
    const dump = sqlite3(copy, ".dump")
    // .dump writes one statement per line except string literals with
    // newlines, which it emits through replace(...,'\n',char(10)); so a line
    // starting with INSERT is a whole row.
    const schema = dump.split("\n").filter((l) => l && !l.startsWith("INSERT INTO "))
    const names = sqlite3(copy, "SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name", true)
    const tables: SqliteDump["tables"] = {}
    for (const { name } of (names.trim() ? JSON.parse(names) : []) as Array<{ name: string }>) {
      const rows = sqlite3(copy, `SELECT * FROM "${name.replaceAll('"', '""')}"`, true)
      tables[name] = (rows.trim() ? JSON.parse(rows) as Record<string, unknown>[] : []).map(parseJsonColumns)
    }
    return { schema, tables }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function parseJsonColumns(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(row)) {
    out[k] = v
    if (!k.endsWith("_json") || typeof v !== "string") continue
    try {
      const parsed = JSON.parse(v)
      if (JSON.stringify(parsed) === v) out[k] = { $json: parsed }
    } catch {
      // not JSON; compared as text
    }
  }
  return out
}
