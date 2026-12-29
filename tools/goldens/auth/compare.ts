// Runs every auth scenario through upstream Meridian and through Blood
// Meridian against the same loopback fake server, and diffs what each sent
// and produced. Exit status 0 means no differences.
//
//   bun tools/goldens/auth/compare.ts [--package DIR] [--port N] [--keep]
//
// --package is the Blood package to test (default: the repository root; use
// an isolated copy while other work leaves the root unloadable).
// See README.md for what is compared and what is normalised away.

import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const repo = resolve(import.meta.dir, "../../..")
const arg = (name: string, fallback: string) => {
  const at = process.argv.indexOf(name)
  return at >= 0 && process.argv[at + 1] ? process.argv[at + 1] : fallback
}
const pkg = resolve(arg("--package", repo))
const port = Number(arg("--port", "47831"))
const keep = process.argv.includes("--keep")
const origin = `http://127.0.0.1:${port}`
const root = mkdtempSync(join(tmpdir(), "meridian-auth-parity-"))
const upstreamDir = join(repo, "upstream")
const claudeVersion = JSON.parse(readFileSync(join(upstreamDir, "node_modules/@anthropic-ai/claude-code/package.json"), "utf-8")).version

const fake = Bun.spawn(["bun", join(repo, "test-fixtures/auth/fake-anthropic.ts"), "--port", String(port)], { stdout: "pipe", stderr: "inherit" })
for (let i = 0; i < 50; i++) {
  try { if ((await fetch(`${origin}/__fake/health`)).ok) break } catch {}
  await Bun.sleep(100)
}

function side(name: string) {
  const work = join(root, name)
  const config = join(work, "config")
  mkdirSync(join(work, "home"), { recursive: true })
  mkdirSync(config, { recursive: true })
  return { work, config, out: join(work, "out") }
}

let failed = false
try {
  const up = side("upstream")
  const upRun = Bun.spawnSync(["bun", join(import.meta.dir, "upstream.ts"), upstreamDir, origin, up.out, up.work], {
    cwd: upstreamDir,
    env: { ...process.env, HOME: join(up.work, "home"), MERIDIAN_CONFIG_DIR: up.config, CLAUDE_CONFIG_DIR: "", MERIDIAN_CREDENTIALS_READONLY: "" },
    stdout: "inherit", stderr: "pipe",
  })
  if (upRun.exitCode !== 0) throw new Error(`upstream run failed:\n${upRun.stderr}`)

  const bl = side("blood")
  const blRun = Bun.spawnSync(["blood", "test", "profile_auth_parity_tests.blood"], {
    cwd: pkg,
    env: {
      ...process.env, HOME: process.env.HOME,
      P6B_FAKE_ORIGIN: origin, P6B_OUT: bl.out, P6B_WORK: bl.work, P6B_CONFIG_DIR: bl.config,
      P6B_CLAUDE_VERSION: claudeVersion, P6B_SCENARIOS: join(repo, "test-fixtures/auth/scenarios.json"),
    },
    stdout: "pipe", stderr: "pipe",
  })
  if (blRun.exitCode !== 0) throw new Error(`blood run failed:\n${blRun.stdout}\n${blRun.stderr}`)

  const TIME_KEYS = new Set(["at", "lastRefreshAt", "authObtainedAt", "firstUnauthedAt", "fetchedAt", "planCheckedAt"])
  // Headers the transport adds, not the code: compared as "a default was sent".
  const TRANSPORT = new Set(["host", "connection", "content-length", "accept-encoding", "accept-language", "sec-fetch-mode"])
  const normaliseText = (s: string, work: string) => s.split(work).join("<work>")
  const normalise = (v: unknown, work: string): unknown => {
    if (typeof v === "string") {
      const t = normaliseText(v, work)
      if ((t.startsWith("{") || t.startsWith("[")) && t.length > 1) {
        try { return { json: normalise(JSON.parse(t), work), bytes: t.replace(/("(?:at|lastRefreshAt|authObtainedAt|firstUnauthedAt|fetchedAt|planCheckedAt)": ?)\d+/g, "$1<time>") } } catch {}
      }
      return t
    }
    if (Array.isArray(v)) return v.map(x => normalise(x, work))
    if (v && typeof v === "object") {
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [normaliseText(k, work), TIME_KEYS.has(k) && typeof x === "number" ? "<time>" : normalise(x, work)]))
    }
    return v
  }
  const requestView = (r: { method: string; path: string; headers: [string, string][]; body: string }) => ({
    method: r.method,
    path: r.path,
    headers: r.headers
      .filter(([k]) => !TRANSPORT.has(k))
      .map(([k, v]) => [k, k === "user-agent" && (/^Bun\//.test(v) || v === "node") ? "<runtime default>" : v]),
    body: r.body,
  })

  for (const file of readdirSync(up.out).sort()) {
    const a = JSON.parse(readFileSync(join(up.out, file), "utf-8"))
    let b: { outcome: unknown; requests: never[] }
    try { b = JSON.parse(readFileSync(join(bl.out, file), "utf-8")) } catch { console.log(`✗ ${file}: Blood wrote nothing`); failed = true; continue }
    const left = JSON.stringify({ outcome: normalise(a.outcome, up.work), requests: a.requests.map(requestView) }, null, 2)
    const right = JSON.stringify({ outcome: normalise(b.outcome, bl.work), requests: b.requests.map(requestView) }, null, 2)
    if (left === right) {
      console.log(`✓ ${file.replace(/\.json$/, "")}`)
    } else {
      failed = true
      console.log(`✗ ${file.replace(/\.json$/, "")}`)
      const l = left.split("\n"), r = right.split("\n")
      for (let i = 0; i < Math.max(l.length, r.length); i++) {
        if (l[i] !== r[i]) console.log(`  line ${i + 1}\n    upstream: ${l[i]}\n    blood:    ${r[i]}`)
      }
    }
  }
} finally {
  fake.kill()
  if (keep) console.log(`kept ${root}`)
  else rmSync(root, { recursive: true, force: true })
}
process.exit(failed ? 1 : 0)
