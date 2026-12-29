/** Capture HTTP responses, the stub CLI log, and on-disk state for one side. */
import { createHash } from "node:crypto"
import { existsSync, readdirSync, readFileSync, statSync, truncateSync, rmSync, writeFileSync, mkdirSync } from "node:fs"
import { dirname, join, relative } from "node:path"
import type { Layout } from "./impl"
import type { ScenarioRequest } from "./scenario"
import { dumpSqlite, isSqlite, isSqliteSidecar } from "./sqlite"

/** Response headers that are dropped before comparison (rule header-date). */
export const VOLATILE_HEADERS = new Set(["date"])

/**
 * Rules connection-keep-alive and sse-connection: the `Connection` header is
 * the HTTP transport's, not the route's. Blood's `http` package writes none on
 * a persistent HTTP/1.1 reply (keep-alive is the default) and always writes
 * `close` on a streamed (`Outcome.Pull`) body, where Node writes `keep-alive`.
 */
export function transportConnectionHeader(name: string, value: string, contentType: string): boolean {
  if (name !== "connection") return false
  if (value.toLowerCase() === "keep-alive") return true
  return contentType.includes("text/event-stream")
}

export interface SseEvent {
  event?: string
  id?: string
  data: unknown
  comments?: string[]
}

export interface CapturedResponse {
  status: number
  headers: Record<string, string>
  kind: "sse" | "json" | "text" | "empty"
  body: unknown
}

/** Parse an SSE stream into events; `data` is JSON-parsed when it parses. */
export function parseSse(text: string): SseEvent[] {
  const events: SseEvent[] = []
  for (const frame of text.replaceAll("\r\n", "\n").split(/\n\n/)) {
    if (!frame.trim()) continue
    const ev: SseEvent = { data: undefined }
    const data: string[] = []
    for (const line of frame.split("\n")) {
      if (line.startsWith(":")) (ev.comments ??= []).push(line.slice(1).trim())
      else if (line.startsWith("event:")) ev.event = line.slice(6).trim()
      else if (line.startsWith("id:")) ev.id = line.slice(3).trim()
      else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""))
    }
    const raw = data.join("\n")
    try {
      ev.data = raw === "" ? undefined : JSON.parse(raw)
    } catch {
      ev.data = raw
    }
    events.push(ev)
  }
  return events
}

export async function send(url: string, req: ScenarioRequest): Promise<CapturedResponse> {
  const body = req.rawBody ?? (req.body === undefined ? undefined : JSON.stringify(req.body))
  const res = await fetch(url + req.path, {
    method: req.method,
    headers: req.headers,
    body,
    signal: AbortSignal.timeout(120_000),
  })
  const headers: Record<string, string> = {}
  const ct = res.headers.get("content-type") ?? ""
  for (const [k, v] of res.headers) if (!VOLATILE_HEADERS.has(k) && !transportConnectionHeader(k, v, ct)) headers[k] = v
  const text = await res.text()
  if (ct.includes("text/event-stream")) return { status: res.status, headers, kind: "sse", body: parseSse(text) }
  if (!text) return { status: res.status, headers, kind: "empty", body: "" }
  try {
    return { status: res.status, headers, kind: "json", body: JSON.parse(text) }
  } catch {
    return { status: res.status, headers, kind: "text", body: text }
  }
}

/** Read and truncate the stub log. pid is dropped (rule stub-pid). */
export function drainStubLog(layout: Layout): Record<string, unknown>[] {
  if (!existsSync(layout.stubLog)) return []
  const text = readFileSync(layout.stubLog, "utf8")
  truncateSync(layout.stubLog, 0)
  return text
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const r = JSON.parse(l) as Record<string, unknown>
      delete r.pid
      return r
    })
}

/** Point the stub at a request's CLI script and reset its spawn counter. */
export function armStub(layout: Layout, script: unknown): void {
  rmSync(join(dirname(layout.stubScenario), "spawn-counter"), { recursive: true, force: true })
  mkdirSync(dirname(layout.stubScenario), { recursive: true })
  writeFileSync(layout.stubScenario, JSON.stringify(script ?? {}))
}

/** Directories under the side root that are harness plumbing, not implementation state. */
export const STATE_EXCLUDES = [
  "harness", // the stub, its log, the sandbox profile, the server log
  "xdg/cache/bun", // Bun's transpiler cache, written by the stub's own runtime
]

export interface StateFile {
  path: string
  kind: "json" | "jsonl" | "text" | "binary" | "sqlite" | "sqlite-sidecar"
  content: unknown
}

function walk(root: string, dir: string, out: string[], excludes: string[] = STATE_EXCLUDES): void {
  let names: string[]
  try {
    names = readdirSync(dir).sort()
  } catch {
    return // removed while we looked (lock directories come and go)
  }
  for (const name of names) {
    const full = join(dir, name)
    const rel = relative(root, full)
    if (excludes.some((x) => rel === x || rel.startsWith(x + "/"))) continue
    let st
    try {
      st = statSync(full)
    } catch {
      continue
    }
    if (st.isDirectory()) {
      out.push(rel + "/")
      walk(root, full, out, excludes)
    } else out.push(rel)
  }
}

/**
 * Snapshot every file under the side root. `extraExcludes` are root-relative
 * prefixes a scenario copied in as input (a vendored plugin package).
 * SQLite databases are compared by content (lib/sqlite.ts), and their
 * `-wal`/`-shm`/`-journal` sidecars by presence only.
 */
export function captureState(root: string, extraExcludes: string[] = []): StateFile[] {
  const paths: string[] = []
  walk(root, root, paths, [...STATE_EXCLUDES, ...extraExcludes])
  const files: StateFile[] = []
  for (const rel of paths) {
    if (rel.endsWith("/")) {
      files.push({ path: rel, kind: "text", content: "<dir>" })
      continue
    }
    const full = join(root, rel)
    if (isSqlite(full)) {
      files.push({ path: rel, kind: "sqlite", content: dumpSqlite(full) })
      continue
    }
    if (isSqliteSidecar(full)) {
      files.push({ path: rel, kind: "sqlite-sidecar", content: "<sqlite sidecar>" })
      continue
    }
    const buf = readFileSync(full)
    if (rel.endsWith(".json")) {
      try {
        files.push({ path: rel, kind: "json", content: JSON.parse(buf.toString("utf8")) })
        continue
      } catch {
        // fall through
      }
    }
    if (rel.endsWith(".jsonl")) {
      try {
        files.push({ path: rel, kind: "jsonl", content: buf.toString("utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) })
        continue
      } catch {
        // fall through
      }
    }
    const isText = !buf.includes(0)
    files.push(isText
      ? { path: rel, kind: "text", content: buf.toString("utf8") }
      : { path: rel, kind: "binary", content: { size: buf.length, sha256: createHash("sha256").update(buf).digest("hex") } })
  }
  return files
}

/** Wait until every spawned stub has logged its exit, up to a deadline. */
export async function waitForStubs(layout: Layout, timeoutMs = 15_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const text = existsSync(layout.stubLog) ? readFileSync(layout.stubLog, "utf8") : ""
    const spawns = (text.match(/"kind":"spawn"/g) ?? []).length
    const exits = (text.match(/"kind":"(exit|timeout)"/g) ?? []).length
    if (exits >= spawns) return true
    if (Date.now() > deadline) return false
    await Bun.sleep(50)
  }
}

/** Wait until no file under root has changed for `quietMs`. */
export async function waitForQuiet(root: string, quietMs = 300, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  let last = ""
  let since = Date.now()
  for (;;) {
    const paths: string[] = []
    walk(root, root, paths)
    const sig = paths.map((p) => {
      try {
        const s = statSync(join(root, p))
        return `${p}:${s.size}:${s.mtimeMs}`
      } catch {
        return p
      }
    }).join("|")
    if (sig !== last) {
      last = sig
      since = Date.now()
    } else if (Date.now() - since >= quietMs) return
    if (Date.now() > deadline) return
    await Bun.sleep(50)
  }
}
