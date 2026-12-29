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

function checkSources(scenarios: Scenario[]): string[] {
  const problems: string[] = []
  for (const s of scenarios) {
    for (const src of s.sources) {
      const { file, title } = parseSource(src)
      const path = join(TESTS, file)
      if (!existsSync(path)) {
        problems.push(`${s.name}: cited upstream file is gone: src/__tests__/${file}`)
        continue
      }
      if (title && file.endsWith(".ts")) {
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
  for (const s of scenarios) for (const src of s.sources) cited.add(parseSource(src).file)
  const upstreamFiles: Record<string, string> = {}
  for (const f of [...cited].sort()) {
    const p = join(TESTS, f)
    if (existsSync(p)) upstreamFiles[`src/__tests__/${f}`] = sha(p)
  }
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
