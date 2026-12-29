#!/usr/bin/env bun
/**
 * Turn a Meridian release into a list of port work.
 *
 *   bun tools/track-upstream/track.ts                    report on the latest release, if newer than UPSTREAM_VERSION
 *   bun tools/track-upstream/track.ts --to <tag>         report on a given release
 *   bun tools/track-upstream/track.ts --from <tag> --to <tag> --out <file>
 *                                                        dry run between any two tags
 *   bun tools/track-upstream/track.ts --bump [--to <tag>]
 *                                                        report, then move upstream/ to the tag and regenerate
 *
 * Options:
 *   --from <tag>         base tag (default: the tag in UPSTREAM_VERSION)
 *   --to <tag>           target tag (default: the latest meridian-v* tag upstream)
 *   --out <file>         report path (default: docs/upstream/<to>.md)
 *   --issue-body <file>  also write a compact copy (no inline diffs, at most 60,000 characters) for a GitHub issue
 *   --repo-url <url>     where to clone Meridian from (default: the submodule URL in .gitmodules)
 *   --keep               keep the temporary clone and print its path
 *
 * The report step clones Meridian into a temporary directory and never
 * touches `upstream/`. Only `--bump` moves the submodule; it leaves every
 * change uncommitted. When `GITHUB_OUTPUT` is set, writes `new_release`,
 * `tag`, `report` and `issue_body` to it.
 */
import { spawnSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, appendFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, relative, resolve } from "node:path"
import { parseArgs } from "node:util"
import {
  architectureModules,
  canonicalEnv,
  changelogBetween,
  citingBlood,
  compareVersions,
  diffSections,
  documentedEnvNames,
  envReads,
  expandBlood,
  latestTag,
  loadModuleMap,
  mdEscape,
  moduleFor,
  parseTag,
  setDiff,
  TAG_RE,
  type ModuleRule,
} from "./lib"

const ROOT = resolve(import.meta.dir, "..", "..")
const HERE = import.meta.dir
const ISSUE_LIMIT = 60_000
const INLINE_DIFF_LINES = 400

const { values } = parseArgs({
  options: {
    from: { type: "string" },
    to: { type: "string" },
    out: { type: "string" },
    "issue-body": { type: "string" },
    "repo-url": { type: "string" },
    bump: { type: "boolean", default: false },
    keep: { type: "boolean", default: false },
    help: { type: "boolean", default: false },
  },
})
if (values.help) {
  console.log(readFileSync(import.meta.path, "utf8").split("*/")[0]!.replace(/^#!.*\n\/\*\*\n/, "").replace(/^ \* ?/gm, ""))
  process.exit(0)
}

// ---------------------------------------------------------------- process helpers

interface RunResult {
  status: number
  stdout: string
  stderr: string
}

function sh(cmd: string, args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv; allowFail?: boolean; input?: string } = {}): RunResult {
  const r = spawnSync(cmd, args, { cwd: opts.cwd ?? ROOT, env: opts.env ?? process.env, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, input: opts.input })
  const res = { status: r.status ?? (r.error ? 127 : 1), stdout: r.stdout ?? "", stderr: (r.stderr ?? "") + (r.error ? String(r.error) : "") }
  if (res.status !== 0 && !opts.allowFail) throw new Error(`${cmd} ${args.join(" ")} failed (${res.status}):\n${res.stdout}\n${res.stderr}`)
  return res
}

const git = (cwd: string, ...args: string[]) => sh("git", args, { cwd }).stdout

function setOutput(pairs: Record<string, string>): void {
  const file = process.env.GITHUB_OUTPUT
  if (!file) return
  for (const [k, v] of Object.entries(pairs)) appendFileSync(file, `${k}=${v}\n`)
}

function fence(text: string, lang = ""): string {
  const ticks = text.includes("```") ? "````" : "```"
  return `${ticks}${lang}\n${text.replace(/\n$/, "")}\n${ticks}`
}

const STATUS: Record<string, string> = { A: "added", D: "removed", M: "modified", T: "type changed" }
function stat(c: { added: number | null; removed: number | null }): string {
  return c.added === null ? "binary" : `+${c.added} −${c.removed}`
}

function clip(text: string, maxLines: number): string {
  const lines = text.split("\n")
  return lines.length <= maxLines ? text : lines.slice(0, maxLines).join("\n") + `\n… (${lines.length - maxLines} more lines)`
}

// ---------------------------------------------------------------- inputs

const [pinnedTag, pinnedSha] = readFileSync(join(ROOT, "UPSTREAM_VERSION"), "utf8").trim().split(/\s+/)
if (!pinnedTag || !TAG_RE.test(pinnedTag)) throw new Error(`UPSTREAM_VERSION does not start with a meridian-vX.Y.Z tag`)
const gitmodules = existsSync(join(ROOT, ".gitmodules")) ? readFileSync(join(ROOT, ".gitmodules"), "utf8") : ""
const repoUrl = values["repo-url"] ?? /url\s*=\s*(\S+)/.exec(gitmodules)?.[1] ?? "https://github.com/rynfar/meridian.git"

for (const [flag, tag] of [["--from", values.from], ["--to", values.to]] as const) {
  if (tag !== undefined && !TAG_RE.test(tag)) throw new Error(`${flag} must look like meridian-vX.Y.Z, not ${JSON.stringify(tag)}`)
}
const from = values.from ?? pinnedTag
let to = values.to
if (!to) {
  const refs = sh("git", ["ls-remote", "--tags", repoUrl, "refs/tags/meridian-v*"]).stdout.split("\n").filter(Boolean)
  to = latestTag(refs) ?? ""
  if (!to) throw new Error(`no meridian-v* tags at ${repoUrl}`)
  console.error(`Latest upstream release: ${to} (pinned: ${pinnedTag}).`)
  if (!values.from && compareVersions(parseTag(to)!, parseTag(pinnedTag)!) <= 0) {
    console.log(`Up to date: ${pinnedTag} is the latest release.`)
    setOutput({ new_release: "false", tag: to })
    process.exit(0)
  }
}
if (from === to) throw new Error(`--from and --to are both ${from}; nothing to compare`)
if (values.bump && from !== pinnedTag) throw new Error("--bump compares from the pinned version; do not pass --from with it")

// ---------------------------------------------------------------- temporary clone

const work = mkdtempSync(join(process.env.TRACK_UPSTREAM_TMP ?? tmpdir(), "track-upstream-"))
const clone = join(work, "meridian.git")
const trees: Record<"from" | "to", string> = { from: join(work, "from"), to: join(work, "to") }

// ---------------------------------------------------------------- report

interface Change {
  status: string
  path: string
  added: number | null
  removed: number | null
}

function changes(range: string[], paths: string[] = []): Change[] {
  const ns = git(clone, "diff", "--no-renames", "--name-status", ...range, "--", ...paths).split("\n").filter(Boolean)
  const num = new Map<string, [number | null, number | null]>()
  for (const l of git(clone, "diff", "--no-renames", "--numstat", ...range, "--", ...paths).split("\n").filter(Boolean)) {
    const [a, r, p] = l.split("\t")
    num.set(p!, [a === "-" ? null : Number(a), r === "-" ? null : Number(r)])
  }
  return ns.map((l) => {
    const [status, path] = l.split("\t")
    const [added, removed] = num.get(path!) ?? [null, null]
    return { status: status!, path: path!, added, removed }
  })
}

function read(side: "from" | "to", path: string): string | null {
  const p = join(trees[side], path)
  return existsSync(p) ? readFileSync(p, "utf8") : null
}

function lsTree(side: "from" | "to"): string[] {
  return git(trees[side], "ls-files").split("\n").filter(Boolean)
}

function buildReport(ctx: { from: string; to: string; sha: { from: string; to: string }; warnings: string[] }): { full: string; issue: string; headline: string } {
  const range = [ctx.sha.from, ctx.sha.to]
  const all = changes(range)
  const fromFiles = lsTree("from")
  const toFiles = lsTree("to")
  const rules = loadModuleMap(join(HERE, "module-map.json"))
  const rootFiles = readdirSync(ROOT).filter((f) => f.endsWith(".blood") || f === "package.blood")
  const bloodTexts = new Map(rootFiles.filter((f) => f.endsWith(".blood")).map((f) => [f, readFileSync(join(ROOT, f), "utf8")]))
  const downgrade = compareVersions(parseTag(ctx.to)!, parseTag(ctx.from)!) < 0
  const S: string[] = [] // full report sections
  const summary: [string, string][] = []
  const todo: string[] = []

  // -- Changelog
  const changelog = changelogBetween(read("to", "CHANGELOG.md") ?? "", downgrade ? ctx.to : ctx.from, downgrade ? ctx.from : ctx.to)
  summary.push(["Releases in range", String(changelog.length)])
  S.push("## Changelog\n")
  if (changelog.length === 0) S.push("No CHANGELOG.md entries between the tags.\n")
  for (const e of changelog) S.push(`### ${e.heading}\n\n${e.body.replace(/^### /gm, "#### ")}\n`)

  // -- Spec documents
  const isSpec = (p: string) => /(^|\/)SPEC\.md$/.test(p) || /\.spec\.md$/.test(p)
  const specDocs = [
    ...new Set([
      "goal-and-requirements.md",
      "ARCHITECTURE.md",
      ...[...fromFiles, ...toFiles].filter(isSpec).sort(),
      ".agents/references/api-contract.md",
      "docs/configuration.md",
      "E2E.md",
    ]),
  ]
  const changedSet = new Map(all.map((c) => [c.path, c]))
  const changedSpecs = specDocs.filter((d) => changedSet.has(d))
  summary.push(["Spec documents changed", `${changedSpecs.length} of ${specDocs.length}`])
  S.push("## Specification documents\n")
  S.push(`Unchanged: ${specDocs.filter((d) => !changedSet.has(d)).map((d) => `\`${d}\``).join(", ") || "none"}.\n`)
  for (const doc of changedSpecs) {
    const c = changedSet.get(doc)!
    S.push(`### \`${doc}\` (${STATUS[c.status[0]!] ?? c.status}, ${stat(c)})\n`)
    const secs = diffSections(read("from", doc) ?? "", read("to", doc) ?? "")
    if (secs.length) {
      S.push("Sections that changed:\n")
      S.push("| Section | Change | Lines |\n| --- | --- | --- |")
      for (const s of secs) S.push(`| ${mdEscape(s.path)} | ${s.change} | +${s.added} −${s.removed} |`)
      S.push("")
    }
    const d = git(clone, "diff", "--no-renames", ...range, "--", doc)
    S.push(`<details><summary>Diff of ${doc}</summary>\n\n${fence(clip(d, INLINE_DIFF_LINES), "diff")}\n\n</details>\n`)
    todo.push(`Read the changed sections of \`${doc}\` and update the Blood files that implement them.`)
  }

  // -- Module table drift
  const arch = read("to", "ARCHITECTURE.md")
  if (arch) {
    const tableIds = new Set(architectureModules(arch).map((m) => m.id))
    const mapIds = new Set(rules.filter((r) => r.spec).map((r) => r.id))
    const drift = setDiff(mapIds, tableIds)
    if (drift.added.length || drift.removed.length) {
      ctx.warnings.push(
        `ARCHITECTURE.md's module table and tools/track-upstream/module-map.json disagree: ` +
          [drift.added.length ? `new upstream modules ${drift.added.map((x) => `\`${x}\``).join(", ")}` : "", drift.removed.length ? `modules no longer listed ${drift.removed.map((x) => `\`${x}\``).join(", ")}` : ""].filter(Boolean).join("; ") +
          ". Update the map.",
      )
    }
  }

  // -- Source by module
  const isCode = (p: string) => /^(src|bin|apps\/desktop|plugin)\//.test(p)
  const code = all.filter((c) => isCode(c.path))
  const groups = new Map<string, { rule: ModuleRule | null; items: Change[] }>()
  for (const c of code) {
    const rule = moduleFor(c.path, rules)
    const id = rule?.id ?? "unmapped"
    const g = groups.get(id) ?? { rule, items: [] }
    g.items.push(c)
    groups.set(id, g)
  }
  const ported = new Set<string>()
  S.push("## Source changes by module\n")
  S.push("Modules follow the table in upstream `ARCHITECTURE.md` (plus this project's `tests`, `config` and `shared` groups); Blood files come from `tools/track-upstream/module-map.json`, and **cited by** lists root Blood files whose text names the upstream file.\n")
  const order = [...rules.map((r) => r.id), "unmapped"]
  const moduleRows: string[] = []
  for (const id of order) {
    const g = groups.get(id)
    if (!g) continue
    const rule = g.rule
    const sum = g.items.reduce((n, c) => n + (c.added ?? 0) + (c.removed ?? 0), 0)
    moduleRows.push(`| \`${id}\` | ${g.items.length} | ${sum} | ${rule?.plan.join(", ") || "none"} |`)
    S.push(`### \`${id}\`${rule?.title ? `: ${rule.title}` : ""}\n`)
    const blood = expandBlood(rule?.blood ?? [], rootFiles)
    S.push(
      `${g.items.length} files. Plan: ${rule?.plan.join(", ") || "not planned"}. Blood: ${blood.files.map((f) => `\`${f}\``).join(", ") || "none yet"}${blood.planned.length ? ` (planned: ${blood.planned.map((f) => `\`${f}\``).join(", ")})` : ""}.${rule?.note ? ` ${rule.note}` : ""}\n`,
    )
    S.push("| File | Change | Lines | Blood files | Cited by |\n| --- | --- | --- | --- | --- |")
    for (const c of g.items) {
      const own = rule?.files?.[c.path]
      const mapped = own ? expandBlood(own, rootFiles) : blood
      const cites = c.status === "D" ? citingBlood(c.path, bloodTexts, fromFiles) : citingBlood(c.path, bloodTexts, toFiles)
      for (const f of [...(own ? mapped.files : []), ...cites]) ported.add(f)
      const mappedCell = own ? mapped.files.map((f) => `\`${f}\``).join(", ") || mapped.planned.join(", ") : "module"
      S.push(`| \`${c.path}\` | ${STATUS[c.status[0]!] ?? c.status} | ${stat(c)} | ${mappedCell} | ${cites.map((f) => `\`${f}\``).join(", ") || "none"} |`)
    }
    S.push("")
  }
  if (code.length === 0) S.push("No changes under `src/`, `bin/`, `apps/desktop/` or `plugin/`.\n")
  const otherByTop = new Map<string, number>()
  for (const c of all.filter((c) => !isCode(c.path))) {
    const top = c.path.includes("/") ? c.path.split("/")[0] + "/" : c.path
    otherByTop.set(top, (otherByTop.get(top) ?? 0) + 1)
  }
  if (otherByTop.size) S.push(`Other changed paths: ${[...otherByTop].map(([k, n]) => `\`${k}\` (${n})`).join(", ")}.\n`)
  summary.push(["Source files changed (src, bin, apps/desktop, plugin)", String(code.length)])
  const portedImpl = [...ported].filter((f) => !/_tests\.blood$/.test(f)).sort()
  const portedTests = [...ported].filter((f) => /_tests\.blood$/.test(f)).sort()
  summary.push(["Blood files citing a changed upstream file (implementation / tests)", `${portedImpl.length} / ${portedTests.length}`])
  if (portedImpl.length) todo.push(`Review the Blood files that cite a changed upstream file: ${portedImpl.map((f) => `\`${f}\``).join(", ")}; then their tests (${portedTests.map((f) => `\`${f}\``).join(", ") || "none"}).`)

  // -- Dependencies
  const lockVersions = (side: "from" | "to") => {
    const out = new Map<string, string>()
    const lock = read(side, "bun.lock") ?? ""
    for (const m of lock.matchAll(/^\s{4}"(@anthropic-ai\/[^"]+)": \["@anthropic-ai\/[^@"]+@([^"]+)"/gm)) out.set(m[1]!, m[2]!)
    return out
  }
  const lf = lockVersions("from")
  const lt = lockVersions("to")
  const depRows: string[] = []
  for (const name of [...new Set([...lf.keys(), ...lt.keys()])].sort()) {
    if (lf.get(name) !== lt.get(name)) depRows.push(`| \`${name}\` | ${lf.get(name) ?? "absent"} | ${lt.get(name) ?? "absent"} |`)
  }
  S.push("## Anthropic dependencies (bun.lock)\n")
  if (depRows.length) {
    S.push("The transport port (`transport_*.blood`) reproduces the pinned Agent SDK byte for byte, and the harness stub CLI answers `--version` like the pinned Claude Code:\n")
    S.push("| Package | From | To |\n| --- | --- | --- |\n" + depRows.join("\n") + "\n")
    const sdk = "@anthropic-ai/claude-agent-sdk"
    if (lf.get(sdk) !== lt.get(sdk)) todo.push(`Re-derive \`transport_*.blood\` from Agent SDK ${lt.get(sdk) ?? "(removed)"} (\`sdk.mjs\`) and update the version they name.`)
    const cc = "@anthropic-ai/claude-code"
    if (lf.get(cc) !== lt.get(cc)) todo.push(`Claude Code moved to ${lt.get(cc) ?? "(removed)"}: check what Meridian now expects of the CLI, and whether \`harness/stub-cli\` should report the new version.`)
  } else S.push("No `@anthropic-ai/*` version changed.\n")
  summary.push(["Anthropic packages changed", String(depRows.length)])

  // -- Environment variables
  const readsFrom = envReads(trees.from)
  const readsTo = envReads(trees.to)
  const canon = (m: Map<string, unknown>) => new Set([...m.keys()].map(canonicalEnv))
  const envDiff = setDiff(canon(readsFrom), canon(readsTo))
  const inventoryText = readFileSync(join(ROOT, "docs", "config-inventory.md"), "utf8")
  const inventory = new Set([...documentedEnvNames(inventoryText)].map(canonicalEnv))
  const confDiff = setDiff(
    new Set([...documentedEnvNames(read("from", "docs/configuration.md") ?? "")].map(canonicalEnv)),
    new Set([...documentedEnvNames(read("to", "docs/configuration.md") ?? "")].map(canonicalEnv)),
  )
  const siteChanged: { name: string; files: string[] }[] = []
  const sitesOf = (m: Map<string, { where: string; line: string }[]>, name: string) =>
    [...(m.get(name) ?? []), ...(m.get(name.replace(/^MERIDIAN_/, "CLAUDE_PROXY_")) ?? [])]
  for (const name of [...canon(readsTo)].sort()) {
    if (!canon(readsFrom).has(name)) continue
    const a = sitesOf(readsFrom, name)
    const b = sitesOf(readsTo, name)
    const la = new Set(a.map((r) => `${r.where.replace(/:\d+$/, "")}|${r.line}`))
    const lb = new Set(b.map((r) => `${r.where.replace(/:\d+$/, "")}|${r.line}`))
    const d = setDiff(la, lb)
    if (d.added.length || d.removed.length) siteChanged.push({ name, files: [...new Set([...d.added, ...d.removed].map((x) => x.split("|")[0]!))].sort() })
  }
  const inv = (n: string) => (inventory.has(n) ? "in inventory" : "**not in inventory**")
  S.push("## Environment variables\n")
  S.push("Read sites come from `process.env.X`, `process.env[\"X\"]`, `src/env.ts` helpers (`env(\"X\")` reads `MERIDIAN_X`, then `CLAUDE_PROXY_X`) and `MERIDIAN_*` string literals, outside tests. `CLAUDE_PROXY_X` is folded into `MERIDIAN_X`. Names built with template literals are not seen. The inventory is `docs/config-inventory.md`.\n")
  const envTable = (title: string, names: string[], extra: (n: string) => string) => {
    if (!names.length) return S.push(`${title}: none.\n`)
    S.push(`${title}:\n\n| Variable | Status | Where |\n| --- | --- | --- |`)
    for (const n of names) S.push(`| \`${n}\` | ${inv(n)} | ${extra(n)} |`)
    S.push("")
  }
  const whereTo = (n: string) => sitesOf(readsTo, n).slice(0, 4).map((r) => `\`${r.where}\``).join(", ")
  const whereFrom = (n: string) => sitesOf(readsFrom, n).slice(0, 4).map((r) => `\`${r.where}\``).join(", ")
  envTable("New variables read by the code", envDiff.added, whereTo)
  envTable("Variables no longer read", envDiff.removed, whereFrom)
  if (siteChanged.length) {
    S.push("Variables whose read sites changed (re-check the parsing the inventory records):\n\n| Variable | Status | Files |\n| --- | --- | --- |")
    for (const s of siteChanged) S.push(`| \`${s.name}\` | ${inv(s.name)} | ${s.files.slice(0, 6).map((f) => `\`${f}\``).join(", ")}${s.files.length > 6 ? ", …" : ""} |`)
    S.push("")
  } else S.push("Variables whose read sites changed: none.\n")
  envTable("Newly documented in `docs/configuration.md`", confDiff.added, () => "")
  envTable("No longer documented in `docs/configuration.md`", confDiff.removed, () => "")
  const gaps = [...canon(readsTo)].filter((n) => /^MERIDIAN_/.test(n) && !inventory.has(n) && !envDiff.added.includes(n)).sort()
  if (gaps.length)
    S.push(`<details><summary>${gaps.length} other MERIDIAN_* names read at ${ctx.to} that the inventory does not list (pre-existing; most are later-phase or internal)</summary>\n\n${gaps.map((g) => `\`${g}\``).join(", ")}\n\n</details>\n`)
  const newUninventoried = [...new Set([...envDiff.added, ...confDiff.added])].filter((n) => !inventory.has(n))
  summary.push(["Environment variables added / removed / read sites changed", `${envDiff.added.length} / ${envDiff.removed.length} / ${siteChanged.length}`])
  summary.push(["New variables missing from the inventory", String(newUninventoried.length)])
  if (newUninventoried.length) todo.push(`Add ${newUninventoried.map((n) => `\`${n}\``).join(", ")} to \`docs/config-inventory.md\` and port them in \`config*.blood\`.`)
  const goneInInventory = [...new Set([...envDiff.removed, ...confDiff.removed])].filter((n) => inventory.has(n))
  if (goneInInventory.length) todo.push(`Retire ${goneInInventory.map((n) => `\`${n}\``).join(", ")} from \`docs/config-inventory.md\` and the Blood config.`)
  if (siteChanged.some((s) => inventory.has(s.name))) todo.push(`Re-check the inventory rows of variables whose read sites changed (${siteChanged.filter((s) => inventory.has(s.name)).length}).`)

  // -- Harness fixtures
  S.push("## Harness fixtures\n")
  const manifest = JSON.parse(readFileSync(join(ROOT, "harness", "fixtures", "manifest.json"), "utf8")) as { upstream: string; upstreamFiles: Record<string, string> }
  const citedChanged = Object.keys(manifest.upstreamFiles).filter((f) => changedSet.has(f))
  S.push(`Upstream files the scenarios cite (\`harness/fixtures/manifest.json\`, extracted from ${manifest.upstream.split(" ")[0]}) that changed between the tags: ${citedChanged.map((f) => `\`${f}\` (${stat(changedSet.get(f)!)})`).join(", ") || "none"}.\n`)
  const check = fixtureCheck(trees.to)
  S.push(`\`bun harness/fixtures/extract.ts --check\` against ${ctx.to}, compared with the committed fixtures: **${check.status === 0 ? "pass" : "fail"}** (exit ${check.status}).\n`)
  S.push(fence((check.stdout + check.stderr).trim() || "(no output)", "text") + "\n")
  summary.push(["Fixture check against the new version", check.status === 0 ? "pass" : `fail (${(check.stdout + check.stderr).split("\n").filter((l) => l.startsWith("✗")).length} problems)`])
  if (check.status !== 0) todo.push("After `--bump`, re-read each cited upstream test that changed, update `harness/fixtures/scenarios.ts`, then run `bun fixtures/extract.ts` and `bun run.ts --self-check`.")

  // -- Model goldens
  S.push("## Model golden inputs\n")
  const refSrc = readFileSync(join(ROOT, "tools", "goldens", "models", "ref.ts"), "utf8")
  const goldenInputs = [...refSrc.matchAll(/\$\{UP\}\/([^`'"]+)/g)].map((m) => m[1]!)
  const goldenChanged = goldenInputs.filter((f) => changedSet.has(f))
  S.push(`Upstream files \`tools/goldens/models/ref.ts\` imports: ${goldenInputs.map((f) => `\`${f}\`${changedSet.has(f) ? ` (changed, ${stat(changedSet.get(f)!)})` : ""}`).join(", ")}.\n`)
  const refFrom = goldenRef(trees.from)
  const refTo = goldenRef(trees.to)
  let goldenHeadline = "unchanged"
  if (refTo.status !== 0) {
    goldenHeadline = `ref.ts fails on ${ctx.to}`
    S.push(`\`ref.ts\` fails against ${ctx.to}; update it (and \`gen.ts\`) for the new API:\n\n${fence(clip(refTo.stderr.trim(), 40), "text")}\n`)
    todo.push("Update `tools/goldens/models/ref.ts` and `gen.ts` for the new `models.ts` API, then regenerate `models_golden_tests.blood`.")
  } else {
    if (refFrom.status === 0) {
      const a = JSON.parse(refFrom.stdout)
      const b = JSON.parse(refTo.stdout)
      const diffs: string[] = []
      const walkDiff = (x: unknown, y: unknown, path: string) => {
        if (JSON.stringify(x) === JSON.stringify(y)) return
        if (x && y && typeof x === "object" && typeof y === "object" && !Array.isArray(x)) {
          for (const k of new Set([...Object.keys(x as object), ...Object.keys(y as object)])) walkDiff((x as never)[k], (y as never)[k], `${path}.${k}`)
        } else diffs.push(`${path}: ${JSON.stringify(x)} → ${JSON.stringify(y)}`)
      }
      walkDiff(a, b, "ref")
      S.push(`Golden reference values that differ between ${ctx.from} and ${ctx.to}: ${diffs.length}.\n`)
      if (diffs.length) S.push(fence(clip(diffs.join("\n"), 60), "text") + "\n")
    } else S.push(`\`ref.ts\` does not run against ${ctx.from} (it targets a newer API), so the reference values are compared with the committed goldens only.\n`)
    const genOut = join(work, "models_golden_tests.blood")
    const refJson = join(work, "models-ref.json")
    writeFileSync(refJson, refTo.stdout)
    const gen = sh("bun", [join(ROOT, "tools", "goldens", "models", "gen.ts"), refJson, genOut], { allowFail: true })
    if (gen.status !== 0) {
      goldenHeadline = "gen.ts fails"
      S.push(`\`gen.ts\` fails on the new reference values:\n\n${fence(clip(gen.stderr.trim(), 40), "text")}\n`)
      todo.push("Fix `tools/goldens/models/gen.ts` for the new reference values.")
    } else {
      const d = sh("git", ["diff", "--no-index", "--", join(ROOT, "models_golden_tests.blood"), genOut], { allowFail: true })
      const n = d.stdout.split("\n").filter((l) => /^[+-][^+-]/.test(l)).length
      goldenHeadline = n ? `${n} lines of models_golden_tests.blood would change` : "models_golden_tests.blood unchanged"
      S.push(`Regenerating \`models_golden_tests.blood\` from ${ctx.to}: ${n ? `${n} lines change` : "no change"}.\n`)
      if (n) {
        S.push(`<details><summary>Golden test diff</summary>\n\n${fence(clip(d.stdout.replaceAll(ROOT + "/", "").replaceAll(work + "/", "new/"), INLINE_DIFF_LINES), "diff")}\n\n</details>\n`)
        todo.push("Regenerate `models_golden_tests.blood` (`--bump` does it) and fix `models_*.blood` until `blood test models_golden_tests.blood` passes.")
      }
    }
  }
  summary.push(["Model goldens", goldenHeadline + (goldenChanged.length ? ` (${goldenChanged.length} input files changed)` : "")])

  // -- Assemble
  const headerLines = [
    `# Track upstream ${ctx.to}`,
    "",
    `Upstream Meridian changes from \`${ctx.from}\` (\`${ctx.sha.from.slice(0, 12)}\`) to \`${ctx.to}\` (\`${ctx.sha.to.slice(0, 12)}\`), as port work for Blood Meridian. The repository pins \`${pinnedTag}\`. Generated by \`tools/track-upstream/track.ts\` on ${new Date().toISOString().slice(0, 10)}; compare [${ctx.from}...${ctx.to}](https://github.com/rynfar/meridian/compare/${ctx.from}...${ctx.to}).`,
    "",
    ...(downgrade ? [`> **Note:** ${ctx.to} is older than ${ctx.from}; additions and removals are relative to ${ctx.from}.`, ""] : []),
    ...ctx.warnings.map((w) => `> **Warning:** ${w}\n`),
    "## Summary",
    "",
    "The counts, between the two tags:",
    "",
    "| Item | Count |",
    "| --- | --- |",
    ...summary.map(([k, v]) => `| ${k} | ${v} |`),
    "",
    ...(moduleRows.length ? ["Changed source by module:", "", "| Module | Files | Lines changed | Plan tasks |", "| --- | --- | --- | --- |", ...moduleRows, ""] : []),
    "## Port work",
    "",
    "Work through these in order, then tick them off in the tracking issue:",
    "",
    `- [ ] Run \`bun tools/track-upstream/track.ts --bump${ctx.to ? ` --to ${ctx.to}` : ""}\` and review the uncommitted changes.`,
    ...todo.map((t) => `- [ ] ${t}`),
    "- [ ] Run `bun harness/run.ts --self-check`, then the harness against Blood Meridian, until neither shows differences.",
    "- [ ] Commit the bump with this report.",
    "",
    "",
  ]
  const full = headerLines.join("\n") + S.join("\n").replace(/\n{3,}/g, "\n\n")
  const runUrl = process.env.GITHUB_RUN_ID ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}` : null
  let issue = full.replace(/<details>[\s\S]*?<\/details>\n?/g, "")
  const tail = `\n---\nThe full report, with diffs, is ${runUrl ? `the \`upstream-report\` artifact of [this workflow run](${runUrl})` : `\`docs/upstream/${ctx.to}.md\` once committed`}.\n`
  if (issue.length + tail.length > ISSUE_LIMIT) issue = issue.slice(0, ISSUE_LIMIT - tail.length - 40) + "\n\n… (truncated)\n"
  issue += tail
  const headline = summary.map(([k, v]) => `  ${k}: ${v}`).join("\n")
  return { full, issue, headline }
}

/** Run the committed extract.ts --check against another upstream tree, without touching harness/ or upstream/: a scratch copy of harness/ beside a symlink to the tree. */
function fixtureCheck(tree: string): RunResult {
  const ov = join(work, "overlay")
  mkdirSync(ov, { recursive: true })
  cpSync(join(ROOT, "harness"), join(ov, "harness"), { recursive: true, filter: (src) => !/\/(node_modules|\.out)(\/|$)/.test(src) })
  if (existsSync(join(ROOT, "harness", "node_modules"))) symlinkSync(join(ROOT, "harness", "node_modules"), join(ov, "harness", "node_modules"))
  symlinkSync(tree, join(ov, "upstream"))
  cpSync(join(ROOT, "UPSTREAM_VERSION"), join(ov, "UPSTREAM_VERSION"))
  const r = sh("bun", ["fixtures/extract.ts", "--check"], { cwd: join(ov, "harness"), allowFail: true })
  r.stdout = r.stdout.replaceAll(ov + "/", "")
  r.stderr = r.stderr.replaceAll(ov + "/", "")
  return r
}

/** ref.ts against a tree, with a throwaway HOME so upstream never reads the real Meridian config. */
function goldenRef(tree: string): RunResult {
  const home = mkdtempSync(join(work, "home-"))
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: home, TMPDIR: home, TZ: "UTC", LANG: "C.UTF-8" }
  const r = sh("bun", [join(ROOT, "tools", "goldens", "models", "ref.ts"), tree], { cwd: home, env, allowFail: true })
  r.stderr = r.stderr.replaceAll(tree + "/", "upstream/")
  return r
}

// ---------------------------------------------------------------- bump

function bump(tag: string, sha: string): number {
  const up = join(ROOT, "upstream")
  const dirty = sh("git", ["status", "--porcelain", "--", "upstream", "UPSTREAM_VERSION", "harness/fixtures", "models_golden_tests.blood"]).stdout.trim()
  if (dirty) throw new Error(`--bump needs these paths clean first:\n${dirty}`)
  if (sh("git", ["-C", up, "status", "--porcelain"]).stdout.trim()) throw new Error("upstream/ has local changes")
  console.log(`\nBumping upstream/ to ${tag} (${sha})...`)
  sh("git", ["-C", up, "fetch", "--quiet", "--no-tags", "origin", `+refs/tags/${tag}:refs/tags/${tag}`])
  sh("git", ["-C", up, "checkout", "--quiet", "--detach", sha])
  writeFileSync(join(ROOT, "UPSTREAM_VERSION"), `${tag} ${sha}\n`)

  const harness = join(ROOT, "harness")
  const home = mkdtempSync(join(work, "home-"))
  const refJson = join(work, "models-ref.json")
  const bloodBin = join(process.env.HOME ?? "", ".blood", "bin")
  const steps: { name: string; run: () => RunResult; optional?: string }[] = [
    { name: "bun setup.ts (install, neutralise binaries, build dist)", run: () => sh("bun", ["setup.ts"], { cwd: harness, allowFail: true }) },
    { name: "bun fixtures/extract.ts --check (drift before regenerating)", run: () => sh("bun", ["fixtures/extract.ts", "--check"], { cwd: harness, allowFail: true }), optional: "drift is expected after a bump" },
    { name: "bun fixtures/extract.ts", run: () => sh("bun", ["fixtures/extract.ts"], { cwd: harness, allowFail: true }) },
    {
      name: "ref.ts (model golden reference values)",
      run: () => {
        const r = sh("bun", [join(ROOT, "tools", "goldens", "models", "ref.ts"), up], { cwd: home, env: { PATH: process.env.PATH, HOME: home, TMPDIR: home, TZ: "UTC", LANG: "C.UTF-8" }, allowFail: true })
        if (r.status === 0) writeFileSync(refJson, r.stdout)
        return { ...r, stdout: r.status === 0 ? `${r.stdout.length} bytes of reference values` : r.stdout }
      },
    },
    { name: "gen.ts > models_golden_tests.blood", run: () => (existsSync(refJson) ? sh("bun", [join(ROOT, "tools", "goldens", "models", "gen.ts"), refJson, join(ROOT, "models_golden_tests.blood")], { allowFail: true }) : { status: 1, stdout: "", stderr: "skipped: ref.ts failed" }) },
    {
      name: "blood test models_golden_tests.blood",
      run: () => sh("blood", ["test", "models_golden_tests.blood"], { env: { ...process.env, PATH: `${bloodBin}:${process.env.PATH}` }, allowFail: true }),
      optional: "the Blood port may not match yet; that is the port work",
    },
    {
      name: "bun run.ts --self-check",
      run: () => (process.platform === "darwin" ? sh("bun", ["run.ts", "--self-check"], { cwd: harness, allowFail: true }) : { status: 1, stdout: "", stderr: "skipped: the harness sandbox needs macOS" }),
    },
  ]
  let failed = 0
  const results: string[] = []
  for (const s of steps) {
    console.log(`\n▶ ${s.name}`)
    const r = s.run()
    const out = (r.stdout + r.stderr).trim()
    if (out) console.log(clip(out, 60))
    const ok = r.status === 0
    if (!ok && !s.optional) failed++
    results.push(`${ok ? "✓" : s.optional ? "!" : "✗"} ${s.name}${!ok && s.optional ? ` (exit ${r.status}; ${s.optional})` : !ok ? ` (exit ${r.status})` : ""}`)
  }
  console.log(`\nBump to ${tag}:\n${results.map((r) => `  ${r}`).join("\n")}`)
  console.log(`\nNothing is committed. Review with \`git status\` and \`git diff\`, then work through docs/upstream/${tag}.md.`)
  return failed ? 1 : 0
}

// ---------------------------------------------------------------- main

let exitCode = 0
try {
  console.error(`Cloning ${repoUrl} into ${clone} (blobs on demand)...`)
  sh("git", ["clone", "--quiet", "--no-checkout", "--filter=blob:none", repoUrl, clone])
  const sha = { from: git(clone, "rev-parse", `${from}^{commit}`).trim(), to: git(clone, "rev-parse", `${to}^{commit}`).trim() }
  for (const side of ["from", "to"] as const) git(clone, "worktree", "add", "--quiet", "--detach", trees[side], sha[side])
  const warnings: string[] = []
  if (from === pinnedTag && pinnedSha && sha.from !== pinnedSha) warnings.push(`UPSTREAM_VERSION records ${pinnedSha} for ${from}, but the tag points at ${sha.from}.`)

  const report = buildReport({ from, to, sha, warnings })
  const outPath = resolve(values.out ?? join(ROOT, "docs", "upstream", `${to}.md`))
  mkdirSync(dirname(outPath), { recursive: true })
  writeFileSync(outPath, report.full)
  const shown = relative(process.cwd(), outPath)
  console.log(`Wrote ${shown.startsWith("..") ? outPath : shown}`)
  console.log(report.headline)
  const isNew = compareVersions(parseTag(to)!, parseTag(pinnedTag)!) > 0
  const outputs: Record<string, string> = { new_release: String(isNew), tag: to, report: outPath }
  if (values["issue-body"]) {
    const p = resolve(values["issue-body"])
    writeFileSync(p, report.issue)
    outputs.issue_body = p
    console.log(`Wrote the issue body to ${p} (${report.issue.length} characters).`)
  }
  setOutput(outputs)

  if (values.bump) exitCode = bump(to, sha.to)
} finally {
  if (values.keep) console.error(`Kept the temporary clone at ${work}.`)
  else rmSync(work, { recursive: true, force: true })
}
process.exit(exitCode)
