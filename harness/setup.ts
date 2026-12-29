#!/usr/bin/env bun
/**
 * Prepare `upstream/` to run under the harness.
 *
 * 1. `bun install --frozen-lockfile --ignore-scripts` in `upstream/`. Scripts
 *    are skipped so Claude Code's postinstall never downloads a binary.
 * 2. Replace every real Claude Code binary that the platform packages ship
 *    (`@anthropic-ai/claude-code-<os>-<arch>/claude`,
 *    `@anthropic-ai/claude-agent-sdk-<os>-<arch>/claude`) with a tombstone
 *    script that records the attempt and exits 126. Meridian's resolver falls
 *    back to those packages when `MERIDIAN_CLAUDE_PATH` is missing; after this
 *    step there is no real CLI under `upstream/` to fall back to.
 * 3. Build `upstream/dist` (gitignored) the way `bun run build` does, but
 *    with Git provenance disabled (`GIT_DIR` pointed at nothing). A certified
 *    build would write its build store into the superproject's
 *    `.git/modules/upstream/`; the uncertified path writes only `dist/`.
 *    This is how Meridian runs in production: `node dist/cli.js`.
 * 4. Check `git -C upstream status` is clean apart from ignored files.
 * 5. Fetch the third-party plugin packages the plugin scenarios load
 *    (`VENDORED`) with `npm pack`, check each tarball against its pinned
 *    integrity, and unpack it under `harness/.vendor/`. Scenarios copy the
 *    unpacked tree into their sandbox config dir; nothing is ever read from
 *    the operator's own `~/.config`. Skip with `--no-vendor`.
 *
 * Only gitignored paths (`upstream/node_modules/`, `upstream/dist/`,
 * `harness/.vendor/`) are written.
 */
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"

export const HARNESS_DIR = import.meta.dir
export const UPSTREAM_DIR = resolve(HARNESS_DIR, "..", "upstream")

export const TOMBSTONE = `#!/bin/sh
# Placed by blood-meridian/harness/setup.ts. The real Claude Code binary was
# removed so the harness can never reach a real account.
if [ -n "$HARNESS_TOMBSTONE_LOG" ]; then echo "$0 $*" >> "$HARNESS_TOMBSTONE_LOG"; fi
echo "harness: real claude binary blocked: $0" >&2
exit 126
`

function run(cmd: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = process.env): string {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8", env })
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} failed:\n${r.stdout}\n${r.stderr}`)
  return r.stdout
}

/** Real CLI binaries inside upstream/node_modules/@anthropic-ai, i.e. anything named claude(.exe) over 64 KB. */
export function findRealBinaries(): string[] {
  const scope = join(UPSTREAM_DIR, "node_modules", "@anthropic-ai")
  const found: string[] = []
  let packages: string[] = []
  try {
    packages = readdirSync(scope)
  } catch {
    return found
  }
  for (const pkg of packages) {
    for (const rel of ["claude", "claude.exe", "bin/claude", "bin/claude.exe"]) {
      const p = join(scope, pkg, rel)
      try {
        if (statSync(p).size > 64 * 1024) found.push(p)
      } catch {
        // absent
      }
    }
  }
  return found
}

export function neutraliseRealBinaries(): string[] {
  const replaced = findRealBinaries()
  for (const p of replaced) {
    writeFileSync(p, TOMBSTONE)
    chmodSync(p, 0o755)
  }
  return replaced
}

export const VENDOR_DIR = join(HARNESS_DIR, ".vendor")

/** Plugin packages the scenarios load, pinned by npm integrity. `dir` is relative to `harness/`. */
export const VENDORED = [
  {
    spec: "@rynfar/meridian-plugin-opencode-scrub@0.2.0",
    integrity: "sha512-RaXNkIwPB2NmicdNvDmYLKbLz5KsnAlNt3XfuejstPpMZBbogxhi6JSsU3k6nHGj/yoYmbpLYMGD4Bv4v30Tvg==",
    dir: ".vendor/opencode-scrub-0.2.0",
  },
]

export function vendorPackages(): void {
  mkdirSync(VENDOR_DIR, { recursive: true })
  for (const pkg of VENDORED) {
    const target = join(HARNESS_DIR, pkg.dir)
    if (existsSync(`${target}.integrity`) && readFileSync(`${target}.integrity`, "utf8") === pkg.integrity) continue
    // Each download lands in its own empty directory and is only unpacked here, never run.
    const scratch = mkdtempSync(join(VENDOR_DIR, "download-"))
    try {
      run("npm", ["pack", pkg.spec, "--ignore-scripts", "--pack-destination", scratch], scratch)
      const tgz = readdirSync(scratch).find((f) => f.endsWith(".tgz"))
      if (!tgz) throw new Error(`npm pack ${pkg.spec} produced no tarball`)
      const integrity = "sha512-" + createHash("sha512").update(readFileSync(join(scratch, tgz))).digest("base64")
      if (integrity !== pkg.integrity) throw new Error(`${pkg.spec}: integrity ${integrity} does not match the pinned ${pkg.integrity}`)
      run("tar", ["-xzf", join(scratch, tgz), "-C", scratch], scratch)
      rmSync(target, { recursive: true, force: true })
      renameSync(join(scratch, "package"), target)
      writeFileSync(`${target}.integrity`, pkg.integrity)
      console.log(`Vendored ${pkg.spec} into harness/${pkg.dir}`)
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  }
}

export function upstreamIsClean(): { clean: boolean; status: string } {
  const status = run("git", ["-C", UPSTREAM_DIR, "status", "--porcelain"], HARNESS_DIR)
  return { clean: status.trim() === "", status }
}

if (import.meta.main) {
  console.log(`Installing upstream dependencies in ${UPSTREAM_DIR} (scripts disabled)...`)
  run("bun", ["install", "--frozen-lockfile", "--ignore-scripts"], UPSTREAM_DIR)
  const replaced = neutraliseRealBinaries()
  for (const p of replaced) console.log(`Neutralised real Claude binary: ${p}`)
  if (findRealBinaries().length) throw new Error("A real Claude binary is still present under upstream/node_modules")
  if (!process.argv.includes("--no-build")) {
    console.log("Building upstream/dist without Git provenance...")
    run("bun", ["scripts/build.ts"], UPSTREAM_DIR, { ...process.env, GIT_DIR: "/nonexistent-harness-git-dir" })
  }
  if (!process.argv.includes("--no-vendor")) vendorPackages()
  const { clean, status } = upstreamIsClean()
  if (!clean) {
    console.error(`upstream/ has tracked changes:\n${status}`)
    process.exit(1)
  }
  console.log("upstream/ is clean apart from ignored files. Ready.")
}
