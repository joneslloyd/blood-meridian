/**
 * Shared building blocks for the scenario modules: upstream fixture readers,
 * the CLI framing (`system/init` first, `result` last) and small script
 * constructors. See `scenarios.ts` for the extraction rules.
 */
import { readFileSync } from "node:fs"
import { join } from "node:path"
import type { CliScript } from "../stub-cli/stub"

export const UPSTREAM_TESTS = join(import.meta.dir, "..", "..", "upstream", "src", "__tests__")

export type Helpers = typeof import("../../upstream/src/__tests__/helpers")
export type Msg = Record<string, any>

export function upstreamJson(rel: string): any {
  return JSON.parse(readFileSync(join(UPSTREAM_TESTS, rel), "utf8"))
}

/** Headers captured from a real client in upstream's client-headers.json, placeholders kept. */
export function capturedHeaders(client: string, index = 0): Record<string, string> {
  const captures = upstreamJson("fixtures/client-headers.json").captures as Array<{ client: string; headers: Record<string, string> }>
  const match = captures.filter((c) => c.client === client)[index]
  if (!match) throw new Error(`client-headers.json has no capture for ${client}[${index}]`)
  const headers = { ...match.headers }
  // Placeholders like "<session>" are not valid session ids; give them a fixed value.
  for (const [k, v] of Object.entries(headers)) if (v === "<session>") headers[k] = "harness-session-0001"
  return headers
}

export const MODEL = "claude-sonnet-4-5-20250929"

export function initMessage(model = MODEL): Msg {
  return {
    type: "system",
    subtype: "init",
    apiKeySource: "none",
    claude_code_version: "2.1.354",
    cwd: "/harness/work",
    tools: [],
    mcp_servers: [],
    model,
    permissionMode: "bypassPermissions",
    slash_commands: [],
    output_style: "default",
    skills: [],
    plugins: [],
    uuid: crypto.randomUUID(),
    session_id: "test-session",
  }
}

export function resultMessage(text: string, opts: { isError?: boolean; usage?: Msg; extra?: Msg } = {}): Msg {
  const usage = opts.usage ?? { input_tokens: 10, output_tokens: 50, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }
  return {
    type: "result",
    subtype: "success",
    is_error: opts.isError ?? false,
    duration_ms: 100,
    duration_api_ms: 90,
    num_turns: 1,
    result: text,
    stop_reason: opts.isError ? null : "end_turn",
    total_cost_usd: 0,
    usage,
    modelUsage: {},
    permission_denials: [],
    uuid: crypto.randomUUID(),
    session_id: "test-session",
    ...opts.extra,
  }
}

/** Wrap an upstream mock message list the way the real CLI frames it. */
export function frame(messages: Msg[], resultText = "", opts: { isError?: boolean; extra?: Msg } = {}): Msg[] {
  return [initMessage(), ...messages, resultMessage(resultText, opts)]
}

export function once(messages: Msg[], extra: Partial<CliScript["default"]> = {}): CliScript {
  return { default: { messages, ...extra } }
}
