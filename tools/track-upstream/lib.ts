/**
 * Pure helpers for track.ts: tag ordering, Markdown sections, CHANGELOG
 * entries, environment variable extraction, and the module map. Nothing here
 * runs git or touches the network, so `bun test` covers it.
 */
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"

export const TAG_RE = /^meridian-v(\d+)\.(\d+)\.(\d+)$/

export function parseTag(tag: string): [number, number, number] | null {
  const m = TAG_RE.exec(tag)
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}

export function compareVersions(a: [number, number, number], b: [number, number, number]): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2]
}

/** The highest `meridian-vX.Y.Z` among `refs` (lines of `git ls-remote` output or bare tag names). */
export function latestTag(refs: string[]): string | null {
  let best: string | null = null
  for (const line of refs) {
    const name = line.trim().split(/\s+/).pop()!.replace(/^refs\/tags\//, "").replace(/\^\{\}$/, "")
    const v = parseTag(name)
    if (!v) continue
    if (best === null || compareVersions(v, parseTag(best)!) > 0) best = name
  }
  return best
}

// ---------------------------------------------------------------- Markdown

export interface Section {
  /** Heading path, e.g. "Request Flow › Antigravity runtime". "(preamble)" for text before the first heading. */
  path: string
  level: number
  body: string[]
}

/** Split Markdown into sections by ATX heading, ignoring headings inside fenced code. Each section holds only its own text, not its children's. */
export function sections(text: string): Section[] {
  const out: Section[] = []
  const stack: { level: number; title: string }[] = []
  let current: Section = { path: "(preamble)", level: 0, body: [] }
  let fence: string | null = null
  const seen = new Map<string, number>()
  for (const line of text.split("\n")) {
    const f = /^\s{0,3}(`{3,}|~{3,})/.exec(line)
    if (f) {
      if (fence === null) fence = f[1]![0]!
      else if (f[1]![0] === fence) fence = null
    }
    const h = fence === null && !f ? /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line) : null
    if (!h) {
      current.body.push(line)
      continue
    }
    out.push(current)
    const level = h[1]!.length
    while (stack.length && stack[stack.length - 1]!.level >= level) stack.pop()
    stack.push({ level, title: h[2]! })
    let path = stack.map((s) => s.title).join(" › ")
    // Duplicate heading paths (e.g. repeated "### Features") get a counter so they stay distinct.
    const n = (seen.get(path) ?? 0) + 1
    seen.set(path, n)
    if (n > 1) path += ` (${n})`
    current = { path, level, body: [] }
  }
  out.push(current)
  return out.filter((s) => s.level > 0 || s.body.some((l) => l.trim() !== ""))
}

/** Lines added and removed between two line lists, counted as a multiset difference (order-insensitive, good enough for a summary). */
export function lineDelta(a: string[], b: string[]): { added: number; removed: number } {
  const count = new Map<string, number>()
  for (const l of a) count.set(l, (count.get(l) ?? 0) + 1)
  let added = 0
  for (const l of b) {
    const c = count.get(l) ?? 0
    if (c > 0) count.set(l, c - 1)
    else added++
  }
  let removed = 0
  for (const c of count.values()) removed += c
  return { added, removed }
}

export interface SectionChange {
  path: string
  change: "added" | "removed" | "changed"
  added: number
  removed: number
}

export function diffSections(oldText: string, newText: string): SectionChange[] {
  const norm = (s: Section) => s.body.map((l) => l.trimEnd()).join("\n").trim().split("\n")
  const a = new Map(sections(oldText).map((s) => [s.path, norm(s)]))
  const b = new Map(sections(newText).map((s) => [s.path, norm(s)]))
  const out: SectionChange[] = []
  for (const [path, body] of b) {
    const old = a.get(path)
    if (old === undefined) out.push({ path, change: "added", added: body.filter((l) => l !== "").length, removed: 0 })
    else if (old.join("\n") !== body.join("\n")) out.push({ path, change: "changed", ...lineDelta(old, body) })
  }
  for (const [path, body] of a) {
    if (!b.has(path)) out.push({ path, change: "removed", added: 0, removed: body.filter((l) => l !== "").length })
  }
  return out
}

/** Rows of ARCHITECTURE.md's "Module specs" table: module id and spec path. */
export function architectureModules(text: string): { id: string; spec: string }[] {
  const out: { id: string; spec: string }[] = []
  for (const line of text.split("\n")) {
    const m = /^\|[^|]*\|\s*\[`([^`]+)`\]\(([^)]+)\)\s*\|/.exec(line)
    if (m) out.push({ id: m[1]!, spec: m[2]! })
  }
  return out
}

// ---------------------------------------------------------------- CHANGELOG

export interface ChangelogEntry {
  version: string
  heading: string
  body: string
}

/** CHANGELOG.md entries with a version in (from, to], newest first. Headings look like `## [1.101.0](…) (2026-12-24)` or `## 1.2.3`. */
export function changelogBetween(text: string, from: string, to: string): ChangelogEntry[] {
  const lo = parseTag(from)!
  const hi = parseTag(to)!
  const out: ChangelogEntry[] = []
  let cur: ChangelogEntry | null = null
  for (const line of text.split("\n")) {
    const m = /^##\s+\[?v?(\d+)\.(\d+)\.(\d+)\]?/.exec(line)
    if (m) {
      if (cur) out.push(cur)
      cur = null
      const v: [number, number, number] = [Number(m[1]), Number(m[2]), Number(m[3])]
      if (compareVersions(v, lo) > 0 && compareVersions(v, hi) <= 0) cur = { version: v.join("."), heading: line.replace(/^##\s+/, ""), body: "" }
      continue
    }
    if (cur) cur.body += line + "\n"
  }
  if (cur) out.push(cur)
  for (const e of out) e.body = e.body.trim()
  return out
}

// ---------------------------------------------------------------- Environment variables

const ENV_HELPERS = "env|envOr|envBool|envInt|envIntValue|envSource"

export interface EnvRead {
  /** file:line */
  where: string
  line: string
}

function walk(dir: string, root: string, out: string[]): void {
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return
  }
  for (const name of names) {
    if (name === "node_modules" || name === "__tests__" || name === "dist") continue
    const p = join(dir, name)
    const st = statSync(p)
    if (st.isDirectory()) walk(p, root, out)
    else if (/\.(ts|mts|js|mjs)$/.test(name) && !/\.test\.(ts|js)$/.test(name)) out.push(relative(root, p))
  }
}

/**
 * Environment variables the server code in `tree` reads, by name, with each
 * read site. Covers `process.env.X`, `process.env["X"]`, src/env.ts's
 * helpers (`env("X")` reads `MERIDIAN_X`, falling back to `CLAUDE_PROXY_X`),
 * and any `"MERIDIAN_…"`/`"CLAUDE_PROXY_…"` string literal (names held in
 * constants). Names built with template literals are not seen. Tests are
 * excluded.
 */
export function envReads(tree: string): Map<string, EnvRead[]> {
  const files: string[] = []
  for (const top of ["src", "bin"]) walk(join(tree, top), tree, files)
  files.sort()
  const out = new Map<string, EnvRead[]>()
  const add = (name: string, where: string, line: string) => {
    const list = out.get(name) ?? []
    if (!list.some((r) => r.where === where)) list.push({ where, line: line.trim() })
    out.set(name, list)
  }
  const patterns: [RegExp, (m: RegExpExecArray) => string][] = [
    [/process\.env\.([A-Z][A-Z0-9_]*)/g, (m) => m[1]!],
    [/process\.env\[\s*["'`]([A-Z][A-Z0-9_]*)["'`]\s*\]/g, (m) => m[1]!],
    [new RegExp(`\\b(?:${ENV_HELPERS})\\(\\s*["'\`]([A-Z][A-Z0-9_]*)["'\`]`, "g"), (m) => `MERIDIAN_${m[1]}`],
    [/["'`]((?:MERIDIAN|CLAUDE_PROXY)_[A-Z0-9_]*[A-Z0-9])["'`]/g, (m) => m[1]!],
  ]
  for (const f of files) {
    const lines = readFileSync(join(tree, f), "utf8").split("\n")
    lines.forEach((line, i) => {
      for (const [re, name] of patterns) {
        re.lastIndex = 0
        for (let m = re.exec(line); m; m = re.exec(line)) add(name(m), `${f}:${i + 1}`, line)
      }
    })
  }
  return out
}

/** Backticked environment-variable-like names in a Markdown document (`MERIDIAN_PORT`, `LISTEN_FDS`, …). */
export function documentedEnvNames(markdown: string): Set<string> {
  const out = new Set<string>()
  for (const m of markdown.matchAll(/`([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)(?:=[^`]*)?`/g)) out.add(m[1]!)
  return out
}

/** `CLAUDE_PROXY_X` is the legacy alias of `MERIDIAN_X`. */
export function canonicalEnv(name: string): string {
  return name.startsWith("CLAUDE_PROXY_") ? `MERIDIAN_${name.slice("CLAUDE_PROXY_".length)}` : name
}

export function setDiff<T>(a: Set<T>, b: Set<T>): { added: T[]; removed: T[] } {
  return { added: [...b].filter((x) => !a.has(x)).sort(), removed: [...a].filter((x) => !b.has(x)).sort() }
}

// ---------------------------------------------------------------- Module map

export interface ModuleRule {
  id: string
  title?: string
  spec?: string
  upstream: string[]
  plan: string[]
  blood: string[]
  files?: Record<string, string[]>
  note?: string
}

export function loadModuleMap(path: string): ModuleRule[] {
  return (JSON.parse(readFileSync(path, "utf8")) as { modules: ModuleRule[] }).modules
}

export function moduleFor(path: string, rules: ModuleRule[]): ModuleRule | null {
  for (const r of rules) if (r.upstream.some((g) => new Bun.Glob(g).match(path))) return r
  return null
}

/** Root Blood files matching `globs`, by name. Globs that match nothing are returned as-is, marked planned. */
export function expandBlood(globs: string[], rootFiles: string[]): { files: string[]; planned: string[] } {
  const files = new Set<string>()
  const planned: string[] = []
  for (const g of globs) {
    const glob = new Bun.Glob(g)
    const hits = rootFiles.filter((f) => glob.match(f))
    if (hits.length) hits.forEach((h) => files.add(h))
    else planned.push(g)
  }
  return { files: [...files].sort(), planned }
}

/**
 * Root Blood files whose text cites `upstreamPath`: by its full path, by its
 * path under src/proxy/ or src/, or by its bare file name when that name is
 * unique among `allUpstreamFiles`.
 */
export function citingBlood(upstreamPath: string, bloodTexts: Map<string, string>, allUpstreamFiles: string[]): string[] {
  const forms = new Set<string>([upstreamPath])
  for (const prefix of ["src/proxy/", "src/"]) if (upstreamPath.startsWith(prefix)) forms.add(upstreamPath.slice(prefix.length))
  const base = upstreamPath.split("/").pop()!
  if (allUpstreamFiles.filter((f) => f.endsWith("/" + base) || f === base).length === 1) forms.add(base)
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  // The full path may follow "upstream/"; a shortened form must not follow any path segment.
  const res = [...forms].map((f) => new RegExp(`(^|[^A-Za-z0-9_.${f === upstreamPath ? "" : "/"}-])${esc(f)}(?![A-Za-z0-9_])`))
  const out: string[] = []
  for (const [name, text] of bloodTexts) if (res.some((re) => re.test(text))) out.push(name)
  return out.sort()
}

export function mdEscape(s: string): string {
  return s.replace(/\|/g, "\\|").replace(/\n/g, " ")
}
