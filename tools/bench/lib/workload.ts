/**
 * Replay harness scenarios against a running implementation at a fixed
 * concurrency.
 *
 * The stub CLI reads one script file per run, so requests that need
 * different scripts cannot be in flight together. The workload therefore runs
 * in blocks: the N requests are split evenly over the scenarios, and each
 * scenario's block runs at the given concurrency with the stub armed for that
 * scenario. Every default scenario uses its `default` spawn, so the spawn
 * counter does not matter inside a block.
 */
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { armStub, send, waitForStubs } from "../../../harness/lib/capture"
import type { Layout } from "../../../harness/lib/impl"
import type { Scenario, ScenarioRequest } from "../../../harness/lib/scenario"

export const SCENARIOS_DIR = join(import.meta.dir, "..", "..", "..", "harness", "fixtures", "scenarios")

/**
 * Single-request message scenarios that run under the default server config.
 * Excluded: passthrough-* (need MERIDIAN_PASSTHROUGH=1, a different config),
 * messages-tool-loop and messages-session-resume (two dependent requests with
 * different CLI scripts), rate-limit-* (mostly Meridian's retry back-off, i.e.
 * idle time), and models-list and malformed-json (no CLI spawn).
 */
export const DEFAULT_SCENARIOS = [
  "messages-text-stream",
  "messages-text-nonstream",
  "claude-code-request",
  "openai-chat-stream",
  "openai-chat-nonstream",
]

/** Headers that name a session or request; suffixed per replay so replays are independent conversations. */
const PER_REPLAY_HEADERS = ["x-session-id", "x-session-affinity", "x-opencode-session", "x-request-id"]

export function loadScenarios(names: string[]): Scenario[] {
  const all = new Map(readdirSync(SCENARIOS_DIR).filter((f) => f.endsWith(".json"))
    .map((f) => JSON.parse(readFileSync(join(SCENARIOS_DIR, f), "utf8")) as Scenario).map((s) => [s.name, s]))
  return names.map((n) => {
    const s = all.get(n)
    if (!s) throw new Error(`Unknown scenario ${n}`)
    if (s.requests.length !== 1) throw new Error(`${n} has ${s.requests.length} requests; the workload replays single-request scenarios only`)
    if (s.serverEnv && Object.keys(s.serverEnv).length) throw new Error(`${n} needs server env ${JSON.stringify(s.serverEnv)}; the workload runs every scenario under one config`)
    return s
  })
}

function replayRequest(req: ScenarioRequest, i: number): ScenarioRequest {
  if (!req.headers) return req
  const headers: Record<string, string> = {}
  for (const [k, v] of Object.entries(req.headers)) headers[k] = PER_REPLAY_HEADERS.includes(k.toLowerCase()) ? `${v}-bench-${i}` : v
  return { ...req, headers }
}

export interface RequestResult {
  scenario: string
  status: number
  ok: boolean
  ms: number
  error?: string
}

export interface WorkloadResult {
  requests: number
  concurrency: number
  wallMs: number
  ok: number
  failed: number
  byStatus: Record<string, number>
  latencyMs: { p50: number; p95: number; max: number }
  perScenario: Record<string, { ok: number; failed: number }>
  firstErrors: string[]
}

function okResponse(r: Awaited<ReturnType<typeof send>>): boolean {
  if (r.status !== 200) return false
  if (r.kind === "sse") return !(r.body as Array<{ event?: string }>).some((e) => e.event === "error")
  return true
}

export async function runWorkload(url: string, layout: Layout, scenarios: Scenario[], total: number, concurrency: number): Promise<WorkloadResult> {
  const per = scenarios.map((_, i) => Math.floor(total / scenarios.length) + (i < total % scenarios.length ? 1 : 0))
  const results: RequestResult[] = []
  const t0 = performance.now()
  let replay = 0
  for (const [si, scenario] of scenarios.entries()) {
    armStub(layout, scenario.cli[0])
    const indices = Array.from({ length: per[si]! }, () => replay++)
    let next = 0
    const worker = async () => {
      while (next < indices.length) {
        const i = indices[next++]!
        const start = performance.now()
        try {
          const r = await send(url, replayRequest(scenario.requests[0]!, i))
          const ok = okResponse(r)
          results.push({ scenario: scenario.name, status: r.status, ok, ms: performance.now() - start, error: ok ? undefined : JSON.stringify(r.body).slice(0, 300) })
        } catch (e) {
          results.push({ scenario: scenario.name, status: 0, ok: false, ms: performance.now() - start, error: e instanceof Error ? e.message : String(e) })
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(concurrency, indices.length) }, worker))
    // Let this block's CLI processes exit before re-arming the stub for the next.
    await waitForStubs(layout)
  }
  const wallMs = performance.now() - t0
  const lat = results.map((r) => r.ms).sort((a, b) => a - b)
  const q = (p: number) => (lat.length ? lat[Math.min(lat.length - 1, Math.floor(p * lat.length))]! : 0)
  const byStatus: Record<string, number> = {}
  const perScenario: Record<string, { ok: number; failed: number }> = {}
  for (const r of results) {
    byStatus[r.status] = (byStatus[r.status] ?? 0) + 1
    const s = (perScenario[r.scenario] ??= { ok: 0, failed: 0 })
    r.ok ? s.ok++ : s.failed++
  }
  return {
    requests: results.length,
    concurrency,
    wallMs,
    ok: results.filter((r) => r.ok).length,
    failed: results.filter((r) => !r.ok).length,
    byStatus,
    latencyMs: { p50: q(0.5), p95: q(0.95), max: lat.at(-1) ?? 0 },
    perScenario,
    firstErrors: results.filter((r) => !r.ok).slice(0, 5).map((r) => `${r.scenario} ${r.status}: ${r.error}`),
  }
}
