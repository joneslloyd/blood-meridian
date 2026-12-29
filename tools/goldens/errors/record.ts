// Runs upstream's own unit tests for errors.ts and retryAfter.ts against shim.ts, which records
// every call they make to the ported functions, with upstream's answer, one JSON line each.
//
//   bun record.ts UPSTREAM_DIR CALLS.jsonl
//
// The tests run from a fresh temporary directory, so nothing is written inside upstream/.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"

const [upstreamArg, outArg] = process.argv.slice(2)
if (!upstreamArg || !outArg) {
  console.error("usage: bun record.ts UPSTREAM_DIR CALLS.jsonl")
  process.exit(2)
}
const upstream = resolve(upstreamArg)
const out = resolve(outArg)
const here = dirname(new URL(import.meta.url).pathname)

// Order matters: gen.ts keeps the first occurrence of each call.
const TESTS = ["errors.test.ts", "retry-after-unit.test.ts"]

const work = mkdtempSync(join(tmpdir(), "errors-goldens-"))
try {
  const shim = readFileSync(join(here, "shim.ts"), "utf8").replaceAll("__UPSTREAM__", upstream)
  writeFileSync(join(work, "shim.ts"), shim)
  for (const name of TESTS) {
    const src = readFileSync(join(upstream, "src", "__tests__", name), "utf8")
      .replaceAll('"../proxy/errors"', '"./shim"')
      .replaceAll('"../proxy/retryAfter"', '"./shim"')
    writeFileSync(join(work, `g-${name}`), src)
  }
  writeFileSync(out, "")
  const run = Bun.spawnSync(["bun", "test", ...TESTS.map((n) => `./g-${n}`)], {
    cwd: work,
    env: { ...process.env, GOLDEN_OUT: out },
    stdout: "inherit",
    stderr: "inherit",
  })
  if (run.exitCode !== 0) {
    console.error(`upstream's tests failed (exit ${run.exitCode}); the recording is incomplete`)
    process.exit(1)
  }
} finally {
  rmSync(work, { recursive: true, force: true })
}
