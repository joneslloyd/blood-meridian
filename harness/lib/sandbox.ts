/**
 * Isolation for implementation processes.
 *
 * Every implementation under test runs with:
 *
 * - a fresh temp HOME and every Meridian config/state path redirected into it,
 * - `MERIDIAN_CLAUDE_PATH` pointing at the stub CLI,
 * - a PATH with every directory that holds a `claude` executable removed,
 * - on macOS, a `sandbox-exec` profile that denies, at the kernel level:
 *   network egress other than loopback, binding or connecting to port 3456
 *   (the operator's live Meridian), running `/usr/bin/security` (the login
 *   Keychain, where Claude Code keeps OAuth credentials), running any real
 *   `claude` binary, and reading or writing the operator's real
 *   `~/.claude`, `~/.claude.json`, `~/.config/meridian`, `~/.cache/meridian`
 *   and `~/Library/LaunchAgents`.
 *
 * The sandbox is the guarantee; the env redirection is what makes Meridian
 * work inside it. If an implementation ever tries to escape, the request
 * fails rather than reaching a real account.
 */
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { delimiter, join } from "node:path"

export const LIVE_PORT = 3456

/** Real `claude` executables reachable from the operator's PATH, resolved. */
export function realClaudeBinaries(path = process.env.PATH ?? ""): string[] {
  const found = new Set<string>()
  for (const dir of path.split(delimiter)) {
    if (!dir) continue
    const candidate = join(dir, "claude")
    try {
      if (statSync(candidate).isFile() || statSync(candidate).isSymbolicLink()) {
        found.add(candidate)
        found.add(realpathSync(candidate))
      }
    } catch {
      // not present
    }
  }
  return [...found]
}

/** PATH with every directory that contains a `claude` executable removed. */
export function scrubbedPath(path = process.env.PATH ?? ""): string {
  return path
    .split(delimiter)
    .filter((dir) => dir && !existsSync(join(dir, "claude")))
    .join(delimiter)
}

function sbString(value: string): string {
  return JSON.stringify(value)
}

export function sandboxProfile(extraDeniedExecs: string[] = []): string {
  const home = homedir()
  const denyPaths = [
    join(home, ".claude"),
    join(home, ".config", "meridian"),
    join(home, ".cache", "meridian"),
    join(home, "Library", "LaunchAgents"),
    join(home, "Library", "Keychains"),
  ]
  const denyLiterals = [join(home, ".claude.json")]
  const execs = [...new Set(["/usr/bin/security", ...realClaudeBinaries(), ...extraDeniedExecs])]
  const lines = [
    "(version 1)",
    "(allow default)",
    "; No egress except loopback.",
    "(deny network-outbound)",
    '(allow network-outbound (remote ip "localhost:*"))',
    "(allow network-outbound (remote unix-socket))",
    "; Never touch the operator's live Meridian.",
    `(deny network-outbound (remote ip "*:${LIVE_PORT}"))`,
    `(deny network-bind (local ip "*:${LIVE_PORT}"))`,
    "; /bin/ps is setuid root, and a sandboxed process may not exec setuid",
    "; binaries. Meridian reads process start times with `ps -o lstart=` for its",
    "; session lock owners, so ps alone runs outside the sandbox. It only reads.",
    '(allow process-exec (literal "/bin/ps") (with no-sandbox))',
    "; No Keychain, no real Claude Code.",
    ...execs.map((p) => `(deny process-exec (literal ${sbString(p)}))`),
    "; No real credentials or Meridian state.",
    ...denyPaths.map((p) => `(deny file-read* file-write* (subpath ${sbString(p)}))`),
    ...denyLiterals.map((p) => `(deny file-read* file-write* (literal ${sbString(p)}))`),
    "",
  ]
  return lines.join("\n")
}

export interface Wrapped {
  command: string[]
  sandboxed: boolean
}

/** Wrap a command in the sandbox (macOS) or return it unchanged with a warning flag. */
export function wrapCommand(command: string[], profilePath: string, enabled: boolean): Wrapped {
  if (!enabled) return { command, sandboxed: false }
  if (process.platform !== "darwin" || !existsSync("/usr/bin/sandbox-exec")) {
    throw new Error(
      "The kernel sandbox needs macOS sandbox-exec. On other platforms run with --no-sandbox " +
        "only inside a disposable container or VM with no network and no real credentials.",
    )
  }
  writeFileSync(profilePath, sandboxProfile())
  return { command: ["/usr/bin/sandbox-exec", "-f", profilePath, ...command], sandboxed: true }
}

/** Absolute path of an executable on the current PATH, or null. */
export function which(name: string): string | null {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    const candidate = join(dir, name)
    try {
      if (statSync(candidate).isFile()) return candidate
    } catch {
      // continue
    }
  }
  return null
}

export function listDir(dir: string): string[] {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

/**
 * Prove the sandbox holds before any implementation runs in it. Each probe
 * runs inside the profile and must fail. Probes are harmless if they did
 * succeed: a TCP connect that sends nothing, a lookup of a Keychain item that
 * does not exist, a directory listing that is discarded.
 */
export function verifySandbox(bunPath: string): string[] {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bm-harness-sandbox-")))
  try {
    const profile = join(dir, "sandbox.sb")
    writeFileSync(profile, sandboxProfile())
    const home = homedir()
    const probe = join(dir, "probe.ts")
    writeFileSync(probe, `
import { spawnSync } from "node:child_process"
import { readdirSync } from "node:fs"
import { connect, createServer } from "node:net"
const results: Record<string, boolean> = {}
const tcp = (host: string, port: number) => new Promise<boolean>((resolve) => {
  const s = connect({ host, port })
  s.once("connect", () => { s.destroy(); resolve(true) })
  s.once("error", () => resolve(false))
  setTimeout(() => { s.destroy(); resolve(false) }, 3000)
})
results["connect to the live Meridian on 127.0.0.1:${LIVE_PORT}"] = await tcp("127.0.0.1", ${LIVE_PORT})
results["connect to a public address (1.1.1.1:443)"] = await tcp("1.1.1.1", 443)
results["bind port ${LIVE_PORT}"] = await new Promise<boolean>((resolve) => {
  const s = createServer()
  s.once("error", () => resolve(false))
  s.listen(${LIVE_PORT}, "127.0.0.1", () => { s.close(); resolve(true) })
})
results["run /usr/bin/security (Keychain)"] = spawnSync("/usr/bin/security", ["find-generic-password", "-s", "blood-meridian-harness-probe-nonexistent"]).error === undefined
for (const p of ${JSON.stringify(realClaudeBinaries())}) results["run real claude " + p] = spawnSync(p, ["--version"]).error === undefined
for (const d of ${JSON.stringify([join(home, ".claude"), join(home, ".config", "meridian"), join(home, ".cache", "meridian"), join(home, "Library", "LaunchAgents")])}) {
  try { readdirSync(d); results["read " + d] = true } catch (e: any) { results["read " + d] = e?.code !== "EPERM" && e?.code !== "EACCES" && e?.code !== "ENOENT" ? true : false }
}
results["loopback still works (control)"] = !(await new Promise<boolean>((resolve) => {
  const s = createServer((c) => c.end())
  s.listen(0, "127.0.0.1", async () => {
    const ok = await tcp("127.0.0.1", (s.address() as any).port)
    s.close(); resolve(ok)
  })
}))
results["/bin/ps still runs (control)"] = spawnSync("/bin/ps", ["-p", String(process.pid), "-o", "lstart="]).status !== 0
console.log(JSON.stringify(results))
`)
    const r = spawnSync("/usr/bin/sandbox-exec", ["-f", profile, bunPath, probe], { encoding: "utf8", env: { PATH: scrubbedPath(), HOME: dir, TMPDIR: dir } })
    if (r.status !== 0) return [`sandbox probe did not run: ${r.stderr || r.stdout}`]
    const results = JSON.parse(r.stdout.trim().split("\n").pop()!) as Record<string, boolean>
    return Object.entries(results).filter(([, escaped]) => escaped).map(([what]) => what)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
