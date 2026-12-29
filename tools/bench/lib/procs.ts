/**
 * Process-tree memory readings on macOS.
 *
 * - `ps` gives the tree and each process's RSS.
 * - `footprint` gives each process's physical footprint (`phys_footprint`,
 *   what Activity Monitor calls Memory and `vmmap --summary` calls Physical
 *   footprint) and its lifetime peak (`phys_footprint_peak`). It takes about
 *   30 ms for a handful of processes, so it can be sampled under load.
 *   `vmmap --summary` reports the same two numbers but takes about a second,
 *   so it is used only as an idle cross-check.
 */
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

export interface Proc {
  pid: number
  ppid: number
  rss: number // bytes
  zombie: boolean
  command: string
}

export interface ProcMem extends Proc {
  footprint: number | null // bytes
  peak: number | null // bytes
}

export interface Snapshot {
  t: number // ms since the run's t0
  server: ProcMem | null
  children: ProcMem[]
}

/** Run a command without blocking the event loop (the bench drives HTTP load from the same process). */
async function run(cmd: string[]): Promise<{ status: number; stdout: string }> {
  const p = Bun.spawn(cmd, { stdout: "pipe", stderr: "ignore" })
  const stdout = await new Response(p.stdout).text()
  return { status: await p.exited, stdout }
}

export async function psAll(): Promise<Map<number, Proc>> {
  const r = await run(["/bin/ps", "-axo", "pid=,ppid=,rss=,stat=,command="])
  const out = new Map<number, Proc>()
  for (const line of r.stdout.split("\n")) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/)
    if (!m) continue
    out.set(Number(m[1]), { pid: Number(m[1]), ppid: Number(m[2]), rss: Number(m[3]) * 1024, zombie: m[4]!.startsWith("Z"), command: m[5]!.slice(0, 160) })
  }
  return out
}

export function descendants(all: Map<number, Proc>, root: number): Proc[] {
  const kids = new Map<number, Proc[]>()
  for (const p of all.values()) {
    const list = kids.get(p.ppid) ?? []
    list.push(p)
    kids.set(p.ppid, list)
  }
  const out: Proc[] = []
  const stack = [...(kids.get(root) ?? [])]
  while (stack.length) {
    const p = stack.pop()!
    out.push(p)
    stack.push(...(kids.get(p.pid) ?? []))
  }
  return out
}

const scratch = mkdtempSync(join(tmpdir(), "bm-bench-fp-"))
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }))

/**
 * Physical footprint and its lifetime peak per pid. Pids that died meanwhile
 * are absent. `footprint` fails the whole call when any one target has gone
 * (a short-lived stub CLI process often has), so a failed batch is retried
 * one pid at a time, in parallel.
 */
export async function footprints(pids: number[]): Promise<Map<number, { footprint: number; peak: number }>> {
  const out = await footprintBatch(pids)
  const missing = pids.filter((p) => !out.has(p))
  if (missing.length && pids.length > 1) {
    for (const m of await Promise.all(missing.map((p) => footprintBatch([p])))) for (const [k, v] of m) out.set(k, v)
  }
  return out
}

async function footprintBatch(pids: number[]): Promise<Map<number, { footprint: number; peak: number }>> {
  const out = new Map<number, { footprint: number; peak: number }>()
  if (!pids.length) return out
  const file = join(scratch, `fp-${process.pid}-${Math.random().toString(36).slice(2)}.json`)
  const args = ["--noCategories", "-j", file]
  for (const p of pids) args.push("-p", String(p))
  const r = await run(["/usr/bin/footprint", ...args])
  if (r.status !== 0) return out
  try {
    const j = JSON.parse(readFileSync(file, "utf8"))
    for (const p of j.processes ?? []) {
      out.set(p.pid, { footprint: p.auxiliary?.phys_footprint ?? p.footprint, peak: p.auxiliary?.phys_footprint_peak ?? null })
    }
  } catch {
    // process set vanished between ps and footprint
  } finally {
    rmSync(file, { force: true })
  }
  return out
}

export async function snapshot(serverPid: number, t0: number): Promise<Snapshot> {
  const all = await psAll()
  const t = performance.now() - t0
  const server = all.get(serverPid) ?? null
  const kids = descendants(all, serverPid).filter((k) => !k.zombie)
  const fp = await footprints([...(server ? [serverPid] : []), ...kids.map((k) => k.pid)])
  const mem = (p: Proc): ProcMem => ({ ...p, footprint: fp.get(p.pid)?.footprint ?? null, peak: fp.get(p.pid)?.peak ?? null })
  return { t, server: server ? mem(server) : null, children: kids.map(mem) }
}

/** `vmmap --summary` cross-check: Physical footprint and its peak, in bytes. */
export async function vmmapSummary(pid: number): Promise<{ footprint: number | null; peak: number | null; raw?: string }> {
  const r = await run(["/usr/bin/vmmap", "--summary", String(pid)])
  const parse = (label: RegExp): number | null => {
    const m = r.stdout.match(label)
    if (!m) return null
    const n = Number(m[1])
    const unit = (m[2] ?? "").toUpperCase()
    const mult = unit === "G" ? 1024 ** 3 : unit === "M" ? 1024 ** 2 : unit === "K" ? 1024 : 1
    return Math.round(n * mult)
  }
  const footprint = parse(/^Physical footprint:\s+([\d.]+)([KMG]?)/m)
  const peak = parse(/^Physical footprint \(peak\):\s+([\d.]+)([KMG]?)/m)
  return footprint === null ? { footprint, peak, raw: r.stdout.slice(0, 400) } : { footprint, peak }
}

/** Size on disk in bytes (`du -sk`), or null if the path is missing. */
export function diskSize(path: string): number | null {
  const r = spawnSync("/usr/bin/du", ["-sk", path], { encoding: "utf8" })
  if (r.status !== 0) return null
  return Number(r.stdout.trim().split(/\s+/)[0]) * 1024
}
