/**
 * Start one implementation under test as an isolated child process.
 *
 * An implementation is a command template. `{port}` in any argument is
 * replaced with the allocated port; the port is also passed as
 * `MERIDIAN_PORT`. Blood Meridian can later be plugged in as
 * `--impl-b "./blood-meridian"`.
 */
import { spawn, type ChildProcess } from "node:child_process"
import { chmodSync, mkdirSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { join } from "node:path"
import { scrubbedPath, wrapCommand } from "./sandbox"

export interface ImplSpec {
  label: string
  /** argv template, e.g. ["bun", "bin/cli.ts"]. */
  command: string[]
  cwd: string
  /** Extra env for this implementation only (used by the mutation self-check). */
  env?: Record<string, string>
}

export interface Layout {
  root: string
  home: string
  config: string
  cache: string
  sessions: string
  work: string
  tmp: string
  xdg: { config: string; data: string; cache: string; state: string }
  stubLog: string
  stubScenario: string
  tombstoneLog: string
  stubBin: string
  serverLog: string
  sandboxProfile: string
}

export function makeLayout(root: string): Layout {
  const l: Layout = {
    root,
    home: join(root, "home"),
    config: join(root, "home", ".config", "meridian"),
    cache: join(root, "home", ".cache", "meridian"),
    sessions: join(root, "home", ".cache", "meridian"),
    work: join(root, "work"),
    tmp: join(root, "tmp"),
    xdg: {
      config: join(root, "xdg", "config"),
      data: join(root, "xdg", "data"),
      cache: join(root, "xdg", "cache"),
      state: join(root, "xdg", "state"),
    },
    stubLog: join(root, "harness", "cli.jsonl"),
    stubScenario: join(root, "harness", "scenario", "cli.json"),
    tombstoneLog: join(root, "harness", "tombstone.log"),
    stubBin: join(root, "harness", "bin", "claude"),
    serverLog: join(root, "harness", "server.log"),
    sandboxProfile: join(root, "harness", "sandbox.sb"),
  }
  for (const d of [l.home, l.config, l.cache, l.work, l.tmp, ...Object.values(l.xdg), join(root, "harness", "scenario"), join(root, "harness", "bin")]) {
    mkdirSync(d, { recursive: true, mode: 0o700 })
  }
  return l
}

/** Write the per-run stub wrapper with absolute paths baked in. */
export function installStub(layout: Layout, bunPath: string, stubSource: string): void {
  writeFileSync(layout.stubBin, `#!/bin/sh\nexec ${JSON.stringify(bunPath)} ${JSON.stringify(stubSource)} "$@"\n`)
  chmodSync(layout.stubBin, 0o755)
}

export async function freePort(): Promise<number> {
  for (;;) {
    const port = await new Promise<number>((resolve, reject) => {
      const s = createServer()
      s.once("error", reject)
      s.listen(0, "127.0.0.1", () => {
        const p = (s.address() as { port: number }).port
        s.close(() => resolve(p))
      })
    })
    if (port !== 3456) return port
  }
}

/** Env shared by every implementation. Starts from an allowlist, never from the operator's full env. */
export function baseEnv(layout: Layout, port: number, scenarioEnv: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {
    PATH: scrubbedPath(),
    HOME: layout.home,
    USER: "harness",
    LOGNAME: "harness",
    SHELL: "/bin/sh",
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
    TZ: "UTC",
    TMPDIR: layout.tmp,
    PWD: layout.work,
    XDG_CONFIG_HOME: layout.xdg.config,
    XDG_DATA_HOME: layout.xdg.data,
    XDG_CACHE_HOME: layout.xdg.cache,
    XDG_STATE_HOME: layout.xdg.state,
    MERIDIAN_PORT: String(port),
    MERIDIAN_HOST: "127.0.0.1",
    MERIDIAN_CONFIG_DIR: layout.config,
    MERIDIAN_SESSION_DIR: layout.sessions,
    MERIDIAN_WORKDIR: layout.work,
    MERIDIAN_DESIGN_TOKEN_PATH: join(layout.config, "design-token.json"),
    MERIDIAN_CLAUDE_PATH: layout.stubBin,
    MERIDIAN_CREDENTIALS_READONLY: "1",
    MERIDIAN_NO_UPDATE_CHECK: "1",
    MERIDIAN_NO_SELF_UPDATE: "1",
    MERIDIAN_TELEMETRY_PERSIST: "0",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    HARNESS_STUB_LOG: layout.stubLog,
    HARNESS_STUB_SCENARIO: layout.stubScenario,
    HARNESS_TOMBSTONE_LOG: layout.tombstoneLog,
    ...scenarioEnv,
  }
  return env
}

export interface Running {
  spec: ImplSpec
  layout: Layout
  port: number
  url: string
  child: ChildProcess
  output: () => string
  stop: () => Promise<void>
}

export async function startImpl(spec: ImplSpec, layout: Layout, env: Record<string, string>, sandbox: boolean, port: number): Promise<Running> {
  const argv = spec.command.map((a) => a.replaceAll("{port}", String(port)))
  const wrapped = wrapCommand(argv, layout.sandboxProfile, sandbox)
  let out = ""
  const child = spawn(wrapped.command[0]!, wrapped.command.slice(1), {
    cwd: spec.cwd,
    env: { ...env, ...spec.env },
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  })
  child.stdout!.on("data", (b) => (out += b))
  child.stderr!.on("data", (b) => (out += b))
  const url = `http://127.0.0.1:${port}`
  const deadline = Date.now() + 60_000
  let exited = false
  child.once("exit", () => (exited = true))
  for (;;) {
    if (exited) throw new Error(`${spec.label} exited during startup:\n${out.slice(-4000)}`)
    if (Date.now() > deadline) throw new Error(`${spec.label} did not become healthy on ${url}:\n${out.slice(-4000)}`)
    try {
      const r = await fetch(`${url}/health`, { signal: AbortSignal.timeout(1000) })
      await r.arrayBuffer()
      if (r.status < 500 || r.status === 503) break
    } catch {
      // not yet listening
    }
    await Bun.sleep(100)
  }
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return
    const done = new Promise<void>((resolve) => child.once("exit", () => resolve()))
    try {
      process.kill(-child.pid!, "SIGTERM")
    } catch {
      child.kill("SIGTERM")
    }
    const timer = setTimeout(() => {
      try {
        process.kill(-child.pid!, "SIGKILL")
      } catch {
        child.kill("SIGKILL")
      }
    }, 15_000)
    await done
    clearTimeout(timer)
    writeFileSync(layout.serverLog, out)
  }
  return { spec, layout, port, url, child, output: () => out, stop }
}
