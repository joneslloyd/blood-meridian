/**
 * Scenario definitions.
 *
 * Every SDK message list here is built with upstream's own test helpers
 * (`upstream/src/__tests__/helpers.ts`) and copies the `mockMessages` of the
 * upstream test named in `sources`, call for call. Request bodies and client
 * headers come from upstream's captured fixtures
 * (`upstream/src/__tests__/fixtures/*.json`) or from the same test.
 *
 * Upstream mocks stand in for the SDK's `query()`, so they omit the two
 * messages the real CLI always sends: `system/init` first and `result` last.
 * `frame()` adds them, as upstream's own passthrough-early-stop-integration
 * mock does for its result ("Real SDK queries terminate with a result").
 *
 * `fixtures/extract.ts` imports this module with `crypto.randomUUID` seeded,
 * so regenerated fixtures are byte-stable.
 */
import { readFileSync } from "node:fs"
import { join } from "node:path"
import type { Scenario } from "../lib/scenario"
import type { CliScript } from "../stub-cli/stub"

export const UPSTREAM_TESTS = join(import.meta.dir, "..", "..", "upstream", "src", "__tests__")

type Helpers = typeof import("../../upstream/src/__tests__/helpers")
type Msg = Record<string, any>

function upstreamJson(rel: string): any {
  return JSON.parse(readFileSync(join(UPSTREAM_TESTS, rel), "utf8"))
}

/** Headers captured from a real client in upstream's client-headers.json, placeholders kept. */
function capturedHeaders(client: string, index = 0): Record<string, string> {
  const captures = upstreamJson("fixtures/client-headers.json").captures as Array<{ client: string; headers: Record<string, string> }>
  const match = captures.filter((c) => c.client === client)[index]
  if (!match) throw new Error(`client-headers.json has no capture for ${client}[${index}]`)
  const headers = { ...match.headers }
  // Placeholders like "<session>" are not valid session ids; give them a fixed value.
  for (const [k, v] of Object.entries(headers)) if (v === "<session>") headers[k] = "harness-session-0001"
  return headers
}

const MODEL = "claude-sonnet-4-5-20250929"

function initMessage(model = MODEL): Msg {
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

function resultMessage(text: string, opts: { isError?: boolean; usage?: Msg } = {}): Msg {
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
  }
}

/** Wrap an upstream mock message list the way the real CLI frames it. */
function frame(messages: Msg[], resultText = "", opts: { isError?: boolean } = {}): Msg[] {
  return [initMessage(), ...messages, resultMessage(resultText, opts)]
}

function once(messages: Msg[], extra: Partial<CliScript["default"]> = {}): CliScript {
  return { default: { messages, ...extra } }
}

export function buildScenarios(h: Helpers, reseed: (name: string) => void = () => {}): Scenario[] {
  const scenarios: Scenario[] = []

  // 1. Plain text, streamed, with a captured OpenCode request.
  {
    reseed("messages-text-stream")
    const events = [h.messageStart(), h.textBlockStart(0), h.textDelta(0, "ok"), h.blockStop(0), h.messageDelta(), h.messageStop(), h.assistantMessage([{ type: "text", text: "ok" }])]
    scenarios.push({
      name: "messages-text-stream",
      description: "Streamed plain-text reply to the captured OpenCode request body and headers.",
      sources: [
        "claude-executable-settings.test.ts :: SDK mock event list (messageStart … assistantMessage 'ok')",
        "fixtures/opencode-request.json",
        "fixtures/client-headers.json :: opencode[0]",
      ],
      requests: [{
        method: "POST",
        path: "/v1/messages",
        headers: { ...capturedHeaders("opencode", 0), "x-request-id": "harness-req-text-stream" },
        body: upstreamJson("fixtures/opencode-request.json"),
      }],
      cli: [once(frame(events as Msg[], "ok"))],
    })
  }

  // 2. Non-streaming text with usage propagation.
  {
    reseed("messages-text-nonstream")
    scenarios.push({
      name: "messages-text-nonstream",
      description: "Non-streaming reply; usage comes from the SDK assistant message.",
      sources: ["integration.test.ts :: Integration: Non-stream usage propagation › forwards input/output tokens from the SDK assistant message"],
      requests: [{
        method: "POST",
        path: "/v1/messages",
        headers: { "content-type": "application/json", "x-request-id": "harness-req-text-nonstream" },
        body: { model: "claude-sonnet-4-5", max_tokens: 1024, stream: false, messages: [{ role: "user", content: "ping" }] },
      }],
      cli: [once(frame([h.assistantMessage([{ type: "text", text: "Done." }])] as Msg[], "Done."))],
    })
  }

  // 3. Two-request tool loop (non-passthrough): tool_use, then tool_result -> text. Exercises session resume.
  {
    reseed("messages-tool-loop")
    const READ = { name: "Read", description: "Read a file", input_schema: { type: "object", properties: { file_path: { type: "string" } }, required: ["file_path"] } }
    const step1Messages = [{ role: "user", content: "Read package.json" }]
    const step1Assistant = [
      { type: "text", text: "I'll read that file." },
      { type: "tool_use", id: "toolu_abc", name: "Read", input: { file_path: "package.json" } },
    ]
    scenarios.push({
      name: "messages-tool-loop",
      description: "Two turns of the Anthropic tool loop: tool_use, then tool_result answered with text. The second turn resumes the first turn's session.",
      sources: [
        "integration.test.ts :: Integration: Full Anthropic API tool loop › Step 1: Initial request → Claude responds with tool_use",
        "integration.test.ts :: Integration: Full Anthropic API tool loop › Step 2: Send tool_result → Claude responds with final text",
      ],
      serverEnv: { MERIDIAN_PASSTHROUGH: "0" },
      requests: [
        {
          method: "POST",
          path: "/v1/messages",
          headers: { "content-type": "application/json", "x-request-id": "harness-req-tool-loop-1" },
          body: { model: "claude-sonnet-4-5", max_tokens: 1024, stream: false, messages: step1Messages, tools: [READ] },
        },
        {
          method: "POST",
          path: "/v1/messages",
          headers: { "content-type": "application/json", "x-request-id": "harness-req-tool-loop-2" },
          body: {
            model: "claude-sonnet-4-5", max_tokens: 1024, stream: false,
            messages: [
              ...step1Messages,
              { role: "assistant", content: step1Assistant },
              { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_abc", content: '{"name":"meridian","version":"1.1.0"}' }] },
            ],
          },
        },
      ],
      cli: [
        once(frame([h.assistantMessage(step1Assistant)] as Msg[], "I'll read that file.")),
        once(frame([h.assistantMessage([{ type: "text", text: "The project is meridian version 1.1.0" }])] as Msg[], "The project is meridian version 1.1.0")),
      ],
    })
  }

  // 3b. Session resume across two requests keyed by x-opencode-session.
  {
    reseed("messages-session-resume")
    const SRC = "proxy-session-resume.test.ts :: Session resume: session ID tracking"
    const headers = (n: number) => ({ "content-type": "application/json", "x-opencode-session": "oc-session-1", "x-request-id": `harness-req-resume-${n}` })
    scenarios.push({
      name: "messages-session-resume",
      description: "Two requests with the same x-opencode-session: the second resumes the SDK session the first created (--resume).",
      sources: [`${SRC} › should use resume option on follow-up requests with same session`],
      requests: [
        { method: "POST", path: "/v1/messages", headers: headers(1), body: { model: "claude-sonnet-4-5", max_tokens: 1024, stream: false, messages: [{ role: "user", content: "Hello" }] } },
        {
          method: "POST", path: "/v1/messages", headers: headers(2),
          body: {
            model: "claude-sonnet-4-5", max_tokens: 1024, stream: false,
            messages: [
              { role: "user", content: "Hello" },
              { role: "assistant", content: [{ type: "text", text: "Hello" }] },
              { role: "user", content: "Do you remember me?" },
            ],
          },
        },
      ],
      cli: [
        once(frame([h.assistantMessage([{ type: "text", text: "Hello" }])] as Msg[], "Hello")),
        once(frame([h.assistantMessage([{ type: "text", text: "I remember!" }])] as Msg[], "I remember!")),
      ],
    })
  }

  // 4 & 5. Passthrough with thinking, streamed and non-streamed.
  {
    const EDIT_TOOL = {
      name: "edit",
      description: "Edit a file by replacing oldString with newString",
      input_schema: {
        type: "object",
        properties: { filePath: { type: "string" }, oldString: { type: "string" }, newString: { type: "string" } },
        required: ["filePath", "oldString", "newString"],
      },
    }
    const PREFIX = "mcp__oc__"
    const passthroughRequest = (stream: boolean) => h.makeRequest({ stream, tools: [EDIT_TOOL], messages: [{ role: "user", content: "Edit /tmp/hello.ts" }] })
    const thinkingBlockStart = (index: number): Msg => ({
      type: "stream_event",
      event: { type: "content_block_start", index, content_block: { type: "thinking", thinking: "" } },
      parent_tool_use_id: null, uuid: crypto.randomUUID(), session_id: "test-session",
    })
    const thinkingDelta = (index: number, text: string): Msg => ({
      type: "stream_event",
      event: { type: "content_block_delta", index, delta: { type: "thinking_delta", thinking: text } },
      parent_tool_use_id: null, uuid: crypto.randomUUID(), session_id: "test-session",
    })
    const streamedToolUse = (index: number, toolId: string) => [
      h.toolUseBlockStart(index, `${PREFIX}edit`, toolId),
      h.inputJsonDelta(index, `{"filePath":"/tmp/hello.ts","oldString":"foo","newString":"bar"}`),
      h.blockStop(index),
    ]
    const SRC = "proxy-passthrough-thinking.test.ts"
    reseed("passthrough-thinking-stream")
    scenarios.push({
      name: "passthrough-thinking-stream",
      description: "Passthrough mode, streamed: a thinking block then a client tool_use (mcp__oc__ prefix stripped, indices kept).",
      sources: [`${SRC} :: passthrough streaming — thinking block filtering › forwards thinking and tool_use blocks with correct indices`],
      serverEnv: { MERIDIAN_PASSTHROUGH: "1" },
      requests: [{ method: "POST", path: "/v1/messages", headers: { "content-type": "application/json", "x-request-id": "harness-req-pt-stream" }, body: passthroughRequest(true) }],
      cli: [once(frame([
        h.messageStart(), thinkingBlockStart(0), thinkingDelta(0, "Plan the edit"), h.blockStop(0),
        ...streamedToolUse(1, "tu_stream_002"), h.messageDelta("tool_use"), h.messageStop(),
      ] as Msg[]))],
    })
    reseed("passthrough-thinking-nonstream")
    scenarios.push({
      name: "passthrough-thinking-nonstream",
      description: "Passthrough mode, non-streamed: Turn 1 tool_use is returned and Turn 2's thinking and prose are suppressed.",
      sources: [`${SRC} :: passthrough non-streaming — Turn 2 suppression › returns only Turn 1 tool_use blocks when Turn 2 adds prose`],
      serverEnv: { MERIDIAN_PASSTHROUGH: "1" },
      requests: [{ method: "POST", path: "/v1/messages", headers: { "content-type": "application/json", "x-request-id": "harness-req-pt-nonstream" }, body: passthroughRequest(false) }],
      cli: [once(frame([
        h.assistantMessage([{ type: "tool_use", id: "tu_001", name: `${PREFIX}edit`, input: { filePath: "/tmp/hello.ts", oldString: "foo", newString: "bar" } }]),
        h.assistantMessage([
          { type: "thinking", thinking: "I edited the file", signature: "enc_sig_xyz" },
          { type: "text", text: "The edit has been forwarded to your local environment. The change was: foo → bar" },
        ]),
      ] as Msg[]))],
    })
  }

  // 6. Rate limit. The upstream mock throws `429 rate limit reached for this
  // account` from query(); the real SDK throws `Claude Code returned an error
  // result: <text>` when the CLI ends with an is_error result and exits non-zero.
  {
    const errorText = "429 rate limit reached for this account"
    for (const stream of [false, true]) {
      reseed(`rate-limit-${stream ? "stream" : "nonstream"}`)
      scenarios.push({
        name: `rate-limit-${stream ? "stream" : "nonstream"}`,
        description: `CLI reports a 429 rate limit; ${stream ? "streamed (200 with an error event)" : "non-streamed (429)"}.`,
        sources: ["error-telemetry-profile.test.ts :: keeps a pinned failure attributed without failover, stream=%s"],
        requests: [{
          method: "POST",
          path: "/v1/messages",
          headers: { "content-type": "application/json", "x-request-id": `harness-req-429-${stream ? "s" : "n"}` },
          body: { model: "claude-sonnet-4-5", max_tokens: 128, stream, messages: [{ role: "user", content: "hello" }] },
        }],
        cli: [{ default: { messages: frame([], errorText, { isError: true }), exitCode: 1, stderr: `${errorText}\n` } }],
      })
    }
  }

  // 7. OpenAI-compatible chat completions.
  {
    const SRC = "proxy-openai-compat.test.ts"
    reseed("openai-chat-nonstream")
    scenarios.push({
      name: "openai-chat-nonstream",
      description: "POST /v1/chat/completions, non-streaming: OpenAI completion shape.",
      sources: [`${SRC} :: POST /v1/chat/completions — non-streaming › returns OpenAI completion shape for a simple message`],
      requests: [{
        method: "POST",
        path: "/v1/chat/completions",
        headers: { "content-type": "application/json", "x-request-id": "harness-req-openai-nonstream" },
        body: { model: "claude-haiku-4-5-20251001", max_tokens: 50, stream: false, messages: [{ role: "user", content: "Hi" }] },
      }],
      cli: [once(frame([h.assistantMessage([{ type: "text", text: "Hello!" }])] as Msg[], "Hello!"))],
    })
    reseed("openai-chat-stream")
    scenarios.push({
      name: "openai-chat-stream",
      description: "POST /v1/chat/completions, streaming: chat.completion.chunk SSE.",
      sources: [
        `${SRC} :: POST /v1/chat/completions — streaming`,
        "claude-executable-settings.test.ts :: SDK mock event list",
      ],
      requests: [{
        method: "POST",
        path: "/v1/chat/completions",
        headers: { "content-type": "application/json", "x-request-id": "harness-req-openai-stream" },
        body: { model: "claude-haiku-4-5-20251001", max_tokens: 50, stream: true, messages: [{ role: "user", content: "Hi" }] },
      }],
      cli: [once(frame([h.messageStart(), h.textBlockStart(0), h.textDelta(0, "Hello!"), h.blockStop(0), h.messageDelta(), h.messageStop(), h.assistantMessage([{ type: "text", text: "Hello!" }])] as Msg[], "Hello!"))],
    })
  }

  // 8. Claude Code client: captured request body with its multi-block system prompt.
  {
    reseed("claude-code-request")
    scenarios.push({
      name: "claude-code-request",
      description: "The captured Claude Code request (multi-block system prompt, client cwd), non-streaming.",
      sources: ["fixtures/claude-code-request.json", "claude-code-cwd-note.test.ts"],
      requests: [{
        method: "POST",
        path: "/v1/messages",
        headers: { "content-type": "application/json", "user-agent": "claude-cli/2.1.290 (external, cli)", "anthropic-version": "2023-06-01", "x-request-id": "harness-req-claude-code" },
        body: upstreamJson("fixtures/claude-code-request.json"),
      }],
      cli: [once(frame([h.assistantMessage([{ type: "text", text: "Done." }])] as Msg[], "Done."))],
    })
  }

  // 9. Model discovery; no CLI turn.
  scenarios.push({
    name: "models-list",
    description: "GET /v1/models.",
    sources: ["proxy-openai-compat.test.ts :: /v1/models"],
    requests: [{ method: "GET", path: "/v1/models", headers: { "x-request-id": "harness-req-models" } }],
    cli: [{}],
  })

  // 10. Malformed JSON is rejected before the SDK.
  scenarios.push({
    name: "malformed-json",
    description: "A truncated JSON body is rejected with 400 before any CLI spawn.",
    sources: ["proxy-openai-compat.test.ts :: rejects $label before calling the SDK (truncated JSON)", "error-telemetry-profile.test.ts :: does not fabricate account telemetry for rejected malformed JSON"],
    requests: [{ method: "POST", path: "/v1/messages", headers: { "content-type": "application/json", "x-request-id": "harness-req-malformed" }, rawBody: "{ not json" }],
    cli: [{}],
  })

  return scenarios
}
