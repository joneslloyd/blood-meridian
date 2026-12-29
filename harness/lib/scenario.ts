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
  /**
   * Wait this long before sending (after the previous request settled). For
   * routes that report work finished in the background, such as telemetry
   * rows written after the response.
   */
  delayMs?: number
}

/** A file placed under the side root before the implementation starts. */
export interface ScenarioFile {
  /** Path relative to the side root, e.g. `home/.config/meridian/profiles.json`. */
  path: string
  /** Text, or a JSON value (written with JSON.stringify, two-space indent). `{ROOT}` in text is the side root. */
  content: unknown
  /** File mode, e.g. 0o600. */
  mode?: number
}

/** A directory tree copied from the harness into the side root before start. */
export interface ScenarioCopy {
  /** Source, relative to `harness/` (e.g. `.vendor/opencode-scrub-0.2.0`). Must exist; `bun setup.ts` provides vendored trees. */
  from: string
  /** Destination, relative to the side root. */
  to: string
}

export interface Scenario {
  name: string
  description: string
  /** Plan task (docs/plan.md) this scenario is the definition of done for, e.g. "P5". */
  task?: string
  /** Upstream test(s) the SDK messages and request were taken from: "file :: test title". */
  sources: string[]
  /** Extra env for both servers (e.g. MERIDIAN_PASSTHROUGH). `{ROOT}` in a value is the side root. */
  serverEnv?: Record<string, string>
  /** Files written under the side root before start (config files such as profiles.json, plugins.json). */
  files?: ScenarioFile[]
  /** Trees copied under the side root before start (vendored plugin packages). */
  copies?: ScenarioCopy[]
  /** Extra root-relative prefixes left out of the state comparison (for copied inputs that are not implementation state). */
  stateExcludes?: string[]
  /** Requests sent in order; state is diffed after the last. */
  requests: ScenarioRequest[]
  /** CLI script per request (same index as `requests`); spawn counters reset per request. */
  cli: CliScript[]
}
