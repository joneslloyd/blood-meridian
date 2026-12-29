/** On-disk scenario format, as written by `fixtures/extract.ts` and read by `run.ts`. */
import type { CliScript } from "../stub-cli/stub"

export interface ScenarioRequest {
  method: string
  path: string
  headers?: Record<string, string>
  /** JSON body; serialised with JSON.stringify. */
  body?: unknown
  /** Raw body, sent as-is (for malformed-input scenarios). */
  rawBody?: string
}

export interface Scenario {
  name: string
  description: string
  /** Upstream test(s) the SDK messages and request were taken from: "file :: test title". */
  sources: string[]
  /** Extra env for both servers (e.g. MERIDIAN_PASSTHROUGH). */
  serverEnv?: Record<string, string>
  /** Requests sent in order; state is diffed after the last. */
  requests: ScenarioRequest[]
  /** CLI script per request (same index as `requests`); spawn counters reset per request. */
  cli: CliScript[]
}
