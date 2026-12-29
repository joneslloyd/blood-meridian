// Real-SQLite side of the concurrency test. MODE=write inserts N rows into
// diagnostic_logs (one autocommit each, PAUSE ms apart); MODE=read counts
// them N times and reports the distinct counts it saw. ENGINE is bun (bun:sqlite)
// or libsql. Usage: bun fixtures/concurrent.ts ENGINE MODE DB N PAUSE [TAG]
const [engine, mode, db, n, pause, tag = "ext"] = process.argv.slice(2) as string[]
const N = Number(n), P = Number(pause)
let open: (p: string) => { exec(s: string): void; run(s: string, ...a: unknown[]): void; one(s: string): unknown }
if (engine === "libsql") {
  const { default: Database } = await import("libsql")
  open = p => { const d = new Database(p); d.pragma("busy_timeout = 1000")
    return { exec: s => d.exec(s), run: (s, ...a) => { d.prepare(s).run(...a) }, one: s => Object.values(d.prepare(s).get() as object)[0] } }
} else {
  const { Database } = await import("bun:sqlite")
  open = p => { const d = new Database(p); d.exec("PRAGMA busy_timeout = 1000")
    return { exec: s => d.exec(s), run: (s, ...a) => { d.prepare(s).run(...(a as never[])) }, one: s => Object.values(d.prepare(s).get() as object)[0] } }
}
const d = open(db!)
const sleep = (ms: number) => Bun.sleepSync(ms)
let ok = 0, busy = 0, other = ""
const seen: unknown[] = []
for (let i = 0; i < N; i++) {
  try {
    if (mode === "write") { d.run("INSERT INTO diagnostic_logs (timestamp, level, category, request_id, message) VALUES (?, 'info', 'session', NULL, ?)", 1_900_000_000_000 + i, `${tag} ${i}`); ok++ }
    else { const c = d.one(`SELECT count(*) FROM diagnostic_logs WHERE message LIKE '${tag} %'`); ok++; if (seen.at(-1) !== c) seen.push(c) }
  } catch (e) { if (/busy|locked/i.test(String(e))) busy++; else other = String(e) }
  sleep(P)
}
console.log(`${engine} ${mode} ok=${ok} busy=${busy} other=${other} distinct=${seen.length} last=${seen.at(-1) ?? ""}`)
