#!/usr/bin/env bun
/**
 * Regenerate `fixtures/scenarios/*.json` from upstream's test helpers and
 * captured fixtures.
 *
 *   bun fixtures/extract.ts           write the scenario files and manifest
 *   bun fixtures/extract.ts --check   fail if regeneration would change any
 *                                     file, if a cited upstream test title no
 *                                     longer exists, or if a cited upstream
 *                                     file changed since the last extraction
 *
 * `crypto.randomUUID` is replaced by a seeded sequence (reseeded per scenario)
 * while the helpers run, so the output is byte-stable for a given upstream.
 */
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { Scenario } from "../lib/scenario"

const OUT = join(import.meta.dir, "scenarios")
const MANIFEST = join(import.meta.dir, "manifest.json")
const UPSTREAM = join(import.meta.dir, "..", "..", "upstream")
const TESTS = join(UPSTREAM, "src", "__tests__")

let seed = "harness"
let counter = 0
function reseed(name: string): void {
  seed = name
  counter = 0
}
function seededUuid(): string {
  const h = createHash("sha256").update(`${seed}-${counter++}`).digest("hex")
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`
}
Object.defineProperty(globalThis.crypto, "randomUUID", { value: seededUuid, configurable: true, writable: true })

const helpers = await import("../../upstream/src/__tests__/helpers")
const { buildScenarios } = await import("./scenarios")

function sha(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex")
}

/** "file :: describe › title" -> [file, title?] */
function parseSource(source: string): { file: string; title?: string } {
  const [file, rest] = source.split(" :: ")
  const title = rest?.split(" › ").pop()?.trim()
  return { file: file!.trim(), title }
}

/**
 * Where a cited file lives. Test files and their fixtures are cited relative
 * to `upstream/src/__tests__/`; upstream's E2E procedures, docs, scripts and
 * sources are cited relative to `upstream/` (`E2E.md`, `docs/…`, `scripts/…`,
 * `src/…`).
 */
function sourcePath(file: string): { path: string; key: string } {
  if (/^(E2E\.md$|docs\/|scripts\/|src\/)/.test(file)) return { path: join(UPSTREAM, file), key: file }
  return { path: join(TESTS, file), key: `src/__tests__/${file}` }
}

/**
 * The text of a markdown section: from the heading line whose text equals
 * `heading` (any level) up to the next heading of the same or a higher
 * level. A section is cited instead of the whole of E2E.md, which changes in
 * most releases, so the manifest flags only the procedures a scenario uses.
 */
function markdownSection(text: string, heading: string): string | undefined {
  const lines = text.split("\n")
  const start = lines.findIndex((l) => /^#{1,6} /.test(l) && l.replace(/^#+ /, "").trim() === heading)
  if (start < 0) return undefined
  const level = lines[start]!.match(/^#+/)![0].length
  let end = lines.length
  for (let i = start + 1; i < lines.length; i++) {
    const m = lines[i]!.match(/^(#{1,6}) /)
    // Lines inside fenced code blocks such as "# 1. Build" are shell comments, not headings.
    if (m && m[1]!.length <= level && !inFence(lines, i)) {
      end = i
      break
    }
  }
  return lines.slice(start, end).join("\n")
}

function inFence(lines: string[], index: number): boolean {
  let fenced = false
  for (let i = 0; i < index; i++) if (lines[i]!.startsWith("```")) fenced = !fenced
  return fenced
}

function checkSources(scenarios: Scenario[]): string[] {
  const problems: string[] = []
  for (const s of scenarios) {
    for (const src of s.sources) {
      const { file, title } = parseSource(src)
      const { path, key } = sourcePath(file)
      if (!existsSync(path)) {
        problems.push(`${s.name}: cited upstream file is gone: ${key}`)
        continue
      }
      if (title && file.endsWith(".md")) {
        if (markdownSection(readFileSync(path, "utf8"), title) === undefined) problems.push(`${s.name}: section not found in ${key}: "${title}"`)
        continue
      }
      if (title && /\.(ts|mjs|js)$/.test(file)) {
        const text = readFileSync(path, "utf8")
        // Titles may be descriptive ("SDK mock event list …"); only check those that look like test titles.
        const literal = title.replace(/ \(.*\)$/, "")
        const looksLikeTitle = !literal.includes("…") && !literal.startsWith("SDK mock") && !literal.startsWith("/")
        if (looksLikeTitle && !text.includes(literal)) problems.push(`${s.name}: test title not found in ${file}: "${literal}"`)
      }
    }
  }
  return problems
}

function render(): { files: Map<string, string>; manifest: Record<string, unknown>; scenarios: Scenario[] } {
  // Each scenario reseeds the sequence with its own name, so adding or
  // reordering scenarios never shifts another scenario's ids.
  reseed("harness")
  const scenarios = buildScenarios(helpers, reseed)
  const files = new Map<string, string>()
  for (const s of scenarios) {
    files.set(`${s.name}.json`, JSON.stringify(s, null, 2) + "\n")
  }
  const cited = new Set<string>(["helpers.ts"])
  for (const s of scenarios) {
    for (const src of s.sources) {
      const { file, title } = parseSource(src)
      // A markdown source is hashed per cited section; anything else whole.
      cited.add(file.endsWith(".md") && title ? `${file}#${title}` : file)
    }
  }
  const entries: Array<[string, string]> = []
  for (const c of cited) {
    const [file, section] = c.split("#") as [string, string | undefined]
    const { path, key } = sourcePath(file)
    if (!existsSync(path)) continue
    if (section === undefined) entries.push([key, sha(path)])
    else {
      const text = markdownSection(readFileSync(path, "utf8"), section)
      if (text !== undefined) entries.push([`${key}#${section}`, createHash("sha256").update(text).digest("hex")])
    }
  }
  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  const upstreamFiles: Record<string, string> = Object.fromEntries(entries)
  const version = readFileSync(join(UPSTREAM, "..", "UPSTREAM_VERSION"), "utf8").trim()
  const manifest = { upstream: version, scenarios: scenarios.map((s) => s.name), upstreamFiles }
  return { files, manifest, scenarios }
}

const check = process.argv.includes("--check")
const { files, manifest, scenarios } = render()
const problems = checkSources(scenarios)

if (check) {
  const existing = existsSync(OUT) ? readdirSync(OUT).filter((f) => f.endsWith(".json")) : []
  for (const f of existing) if (!files.has(f)) problems.push(`stale fixture file: scenarios/${f}`)
  for (const [f, text] of files) {
    const p = join(OUT, f)
    if (!existsSync(p)) problems.push(`missing fixture file: scenarios/${f}`)
    else if (readFileSync(p, "utf8") !== text) problems.push(`fixture would change on regeneration: scenarios/${f}`)
  }
  if (existsSync(MANIFEST)) {
    const old = JSON.parse(readFileSync(MANIFEST, "utf8"))
    for (const [f, h] of Object.entries(manifest.upstreamFiles as Record<string, string>)) {
      if (old.upstreamFiles?.[f] !== h) problems.push(`cited upstream file changed since extraction: ${f} (re-read it and update fixtures/scenarios.ts if its mocks changed)`)
    }
  } else problems.push("missing fixtures/manifest.json")
  if (problems.length) {
    for (const p of problems) console.error(`✗ ${p}`)
    process.exit(1)
  }
  console.log(`✓ ${files.size} fixtures up to date with ${manifest.upstream}`)
} else {
  if (problems.length) {
    for (const p of problems) console.error(`✗ ${p}`)
    process.exit(1)
  }
  rmSync(OUT, { recursive: true, force: true })
  mkdirSync(OUT, { recursive: true })
  for (const [f, text] of files) writeFileSync(join(OUT, f), text)
  writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2) + "\n")
  console.log(`Wrote ${files.size} scenarios to fixtures/scenarios/ (upstream ${manifest.upstream}).`)
}
