/**
 * Stub `claude` CLI for the differential harness.
 *
 * Meridian (and Blood Meridian) launch this in place of the real Claude Code
 * binary via `MERIDIAN_CLAUDE_PATH`. It speaks the CLI side of the Agent SDK's
 * stream-json protocol over stdin/stdout:
 *
 *   SDK -> CLI  control_request {subtype: initialize | interrupt | ...}
 *   CLI -> SDK  control_response {subtype: success, request_id, response}
 *   SDK -> CLI  {type: "user", message: {...}}
 *   CLI -> SDK  scripted SDK messages (system/init, stream_event, assistant, result)
 *
 * It never talks to the network. Every argv, env var name (values only for a
 * non-secret allowlist), and stdin line is appended to `HARNESS_STUB_LOG` so
 * the runner can diff what each implementation sends to the CLI.
 *
 * The scenario is chosen by the runner, not by the request: before each HTTP
 * request it writes the scenario's CLI script to the file named by
 * `HARNESS_STUB_SCENARIO`. Each spawn takes the next entry of `spawns`
 * (falling back to `default`), counted per scenario with an atomic counter
 * file, so a request that launches several processes gets a stable sequence.
 */
import { appendFileSync, mkdirSync, openSync, closeSync, readFileSync, existsSync } from "node:fs"
import { dirname, join } from "node:path"
import { createHash } from "node:crypto"

type Json = any

export interface SpawnScript {
  /** SDK messages written to stdout after the first user message. */
  messages?: Json[]
  /** Further message lists for later user messages in the same process. */
  turns?: Json[][]
  /** Process exit code once stdin closes (or immediately after the script, see exitAfterScript). */
  exitCode?: number
  /** Text written to stderr before exiting. */
  stderr?: string
  /** Exit right after the script instead of waiting for stdin to close. */
  exitAfterScript?: boolean
}

export interface CliScript {
  spawns?: SpawnScript[]
  default?: SpawnScript
  /** `claude --version` output (without the trailing newline). */
  version?: string
  /** `claude auth status` JSON. */
  authStatus?: Json
}

const DEFAULT_VERSION = "2.1.354 (Claude Code)"
const DEFAULT_AUTH = { loggedIn: true, authMethod: "claude.ai", subscriptionType: "max" }

/** Env vars whose values are logged; everything else is logged by name only. */
const VALUE_ALLOWLIST = /^(CLAUDE_CODE_[A-Z0-9_]+|ANTHROPIC_DEFAULT_[A-Z0-9_]+_MODEL|ANTHROPIC_MODEL|ANTHROPIC_BASE_URL|DISABLE_[A-Z0-9_]+|ENABLE_[A-Z0-9_]+|MAX_[A-Z0-9_]+|MCP_[A-Z0-9_]+|CLAUDE_CONFIG_DIR|CLAUDE_AGENT_SDK_[A-Z0-9_]+|USE_BUILTIN_RIPGREP|NODE_OPTIONS)$/
const SECRET = /(KEY|TOKEN|SECRET|PASSWORD|AUTH|CREDENTIAL|COOKIE|DSN)/i

const logPath = process.env.HARNESS_STUB_LOG
const scenarioPath = process.env.HARNESS_STUB_SCENARIO

function log(record: Record<string, unknown>): void {
  if (!logPath) return
  appendFileSync(logPath, JSON.stringify({ pid: process.pid, ...record }) + "\n")
}

function loadScript(): CliScript {
  if (!scenarioPath || !existsSync(scenarioPath)) return {}
  return JSON.parse(readFileSync(scenarioPath, "utf8")) as CliScript
}

/** Atomically claim the next spawn index for the current scenario. */
function claimSpawnIndex(): number {
  if (!scenarioPath) return 0
  const dir = join(dirname(scenarioPath), "spawn-counter")
  mkdirSync(dir, { recursive: true })
  for (let i = 0; i < 10_000; i++) {
    try {
      closeSync(openSync(join(dir, String(i)), "wx"))
      return i
    } catch {
      // taken; try the next
    }
  }
  return 10_000
}

function flagValue(args: string[], name: string): string | undefined {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}

/** Deterministic UUID-shaped id from a seed, so both implementations see the same ids. */
function seededUuid(seed: string): string {
  const h = createHash("sha256").update(seed).digest("hex")
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`
}

function envRecord(): Record<string, string | null> {
  const out: Record<string, string | null> = {}
  for (const name of Object.keys(process.env).sort()) {
    out[name] = VALUE_ALLOWLIST.test(name) && !SECRET.test(name) ? process.env[name] ?? "" : null
  }
  return out
}

function write(message: Json): void {
  process.stdout.write(JSON.stringify(message) + "\n")
}

const args = process.argv.slice(2)
const script = loadScript()

if (args[0] === "--version" || args[0] === "-v") {
  log({ kind: "version", argv: args })
  process.stdout.write((script.version ?? DEFAULT_VERSION) + "\n")
  process.exit(0)
}

if (args[0] === "auth" && args[1] === "status") {
  log({ kind: "auth-status", argv: args })
  process.stdout.write(JSON.stringify(script.authStatus ?? DEFAULT_AUTH, null, 2) + "\n")
  process.exit(0)
}

const spawnIndex = claimSpawnIndex()
const spawn: SpawnScript = script.spawns?.[spawnIndex] ?? script.default ?? { messages: [] }
log({ kind: "spawn", spawnIndex, argv: args, env: envRecord() })

// The real CLI names the session from --session-id, or from --resume unless it
// forks. A fork gets a fresh id, derived here from the parent so it is stable.
const resume = flagValue(args, "--resume")
const fork = args.includes("--fork-session")
const sessionId = flagValue(args, "--session-id")
  ?? (resume && !fork ? resume : undefined)
  ?? seededUuid(`${resume ?? "new"}:${spawnIndex}`)

// Self-check only: perturb the first piece of model text this process emits.
// The switch is a file beside the scenario, not an env var, so it leaves no
// trace in the logged argv/env and only the implementation's output can differ.
let mutatePending = !!scenarioPath && existsSync(join(dirname(scenarioPath), "mutate"))
function mutate(message: Json): Json {
  if (!mutatePending || !message || typeof message !== "object") return message
  const m = structuredClone(message)
  if (m.type === "stream_event" && m.event?.delta?.type === "text_delta") {
    m.event.delta.text += " [mutated]"
    mutatePending = false
  } else if (m.type === "assistant" && Array.isArray(m.message?.content)) {
    const block = m.message.content.find((b: Json) => b?.type === "text")
    if (block) {
      block.text += " [mutated]"
      mutatePending = false
    }
  }
  return m
}

function bind(message: Json): Json {
  message = mutate(message)
  // Upstream mocks carry "test-session"; the real CLI emits the live session id.
  if (message && typeof message === "object" && "session_id" in message) return { ...message, session_id: sessionId }
  return message
}

const initializeResponse = {
  commands: [],
  agents: [],
  output_style: "default",
  available_output_styles: ["default"],
  models: [],
  account: { subscriptionType: "max", tokenSource: "harness" },
}

let turn = 0
let finished = false
let playing: Promise<void> = Promise.resolve()
let controlSeq = 0
const pendingControl = new Map<string, (response: Json) => void>()

/**
 * Script entries are SDK messages written verbatim, except directives:
 *   {"$stub": "sleep", "ms": 50}
 *   {"$stub": "control_request", "request": {...}}  sends a CLI->SDK control
 *       request (hook_callback, can_use_tool, mcp_message) and waits for the
 *       SDK's control_response before continuing. The response is logged.
 */
async function play(list: Json[]): Promise<void> {
  for (const entry of list) {
    if (finished) return
    if (entry && typeof entry === "object" && "$stub" in entry) {
      if (entry.$stub === "sleep") await new Promise((r) => setTimeout(r, Number(entry.ms) || 0))
      else if (entry.$stub === "control_request") {
        const requestId = `stub_req_${spawnIndex}_${controlSeq++}`
        const answered = new Promise<Json>((resolve) => pendingControl.set(requestId, resolve))
        write({ type: "control_request", request_id: requestId, request: entry.request })
        await answered
      }
      continue
    }
    write(bind(entry))
  }
}

function playTurn(): void {
  const list = turn === 0 ? (spawn.messages ?? []) : (spawn.turns?.[turn - 1] ?? [])
  turn++
  const lastTurn = turn > (spawn.turns?.length ?? 0)
  playing = playing.then(() => play(list)).then(() => {
    if (lastTurn && spawn.exitAfterScript) finish()
  })
}

function finish(): void {
  if (finished) return
  finished = true
  if (spawn.stderr) process.stderr.write(spawn.stderr)
  log({ kind: "exit", spawnIndex, code: spawn.exitCode ?? 0 })
  // Let stdout drain before exiting.
  process.stdout.write("", () => process.exit(spawn.exitCode ?? 0))
}

let buffer = ""
process.stdin.setEncoding("utf8")
process.stdin.on("data", (chunk: string) => {
  buffer += chunk
  let end: number
  while ((end = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, end)
    buffer = buffer.slice(end + 1)
    if (!line.trim()) continue
    let value: Json
    try {
      value = JSON.parse(line)
    } catch {
      log({ kind: "stdin-unparsed", line })
      continue
    }
    log({ kind: "stdin", spawnIndex, message: value })
    if (value.type === "control_response") {
      const id = value.response?.request_id
      const resolve = id ? pendingControl.get(id) : undefined
      if (resolve) {
        pendingControl.delete(id)
        resolve(value.response)
      }
    } else if (value.type === "control_request") {
      const subtype = value.request?.subtype
      const response = subtype === "initialize" ? initializeResponse : {}
      write({ type: "control_response", response: { subtype: "success", request_id: value.request_id, response } })
      if (subtype === "interrupt") finish()
    } else if (value.type === "user") {
      if (!finished) playTurn()
    }
  }
})
// The SDK closes stdin once it has the result; exit after the script has played.
process.stdin.on("end", () => {
  playing.then(() => finish())
})

// Never outlive a stuck parent.
setTimeout(() => {
  log({ kind: "timeout", spawnIndex })
  process.exit(124)
}, Number(process.env.HARNESS_STUB_TIMEOUT_MS ?? 60_000)).unref()
