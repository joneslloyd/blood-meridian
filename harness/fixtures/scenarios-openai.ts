/**
 * P5 scenarios: `/v1/chat/completions` beyond plain text, and the Responses
 * API (`/v1/responses`), including Codex's wire contract and Zed's
 * chat-completions behaviour.
 *
 * Message lists copy the cited upstream test's `mockMessages` call for call;
 * request bodies and headers are the test's own. Where a test only inspects
 * the SDK options (`capturedOptions`), the harness compares the CLI argv and
 * stdin those options become, which is the same fact seen from the wire.
 */
import type { Scenario } from "../lib/scenario"
import { frame, once, type Helpers, type Msg } from "./common"

const COMPAT = "proxy-openai-compat.test.ts"
const RESP = "proxy-responses-endpoint.test.ts"

const json = { "content-type": "application/json" }
const chat = (body: unknown, headers: Record<string, string> = {}, n = "") => ({
  method: "POST", path: "/v1/chat/completions", headers: { ...json, ...(n ? { "x-request-id": `harness-req-${n}` } : {}), ...headers }, body,
})
const responses = (body: unknown, headers: Record<string, string> = {}, n = "") => ({
  method: "POST", path: "/v1/responses", headers: { ...json, ...(n ? { "x-request-id": `harness-req-${n}` } : {}), ...headers }, body,
})
const none = {}

export function buildOpenAiScenarios(h: Helpers, reseed: (name: string) => void): Scenario[] {
  const out: Scenario[] = []
  const ok = () => once(frame([h.assistantMessage([{ type: "text", text: "ok" }])] as Msg[], "ok"))

  // --- Chat completions: tools --------------------------------------------

  {
    reseed("openai-chat-tools-stream")
    out.push({
      name: "openai-chat-tools-stream",
      task: "P5",
      description: "Streamed chat completion with three sequential tool_use blocks: tool_calls indexes 0, 1, 2, finish_reason tool_calls.",
      sources: [`${COMPAT} :: POST /v1/chat/completions — streaming › multiple sequential tool_use blocks emit ascending indexes 0, 1, 2`],
      requests: [chat({ stream: true, messages: [{ role: "user", content: "do all three" }] }, {}, "chat-tools-stream")],
      cli: [once(frame([
        h.messageStart("msg_1"),
        h.toolUseBlockStart(0, "fn_a", "tu_a"), h.inputJsonDelta(0, '{"x":1}'), h.blockStop(0),
        h.toolUseBlockStart(1, "fn_b", "tu_b"), h.inputJsonDelta(1, '{"y":2}'), h.blockStop(1),
        h.toolUseBlockStart(2, "fn_c", "tu_c"), h.inputJsonDelta(2, '{"z":3}'), h.blockStop(2),
        h.messageDelta("tool_use"), h.messageStop(),
      ] as Msg[]))],
    })
  }

  {
    reseed("openai-chat-tools-interleaved-stream")
    out.push({
      name: "openai-chat-tools-interleaved-stream",
      task: "P5",
      description: "Streamed tool calls whose argument fragments interleave across two blocks, after a text block: each call keeps its own arguments.",
      sources: [
        `${COMPAT} :: POST /v1/chat/completions — streaming › keeps each tool's arguments on its own call when they arrive after a later tool starts`,
        `${COMPAT} :: POST /v1/chat/completions — streaming › text-then-tool stream: tool indexes start at 0 (not affected by preceding text block)`,
      ],
      requests: [
        chat({ stream: true, messages: [{ role: "user", content: "read a and b" }] }, {}, "chat-interleaved-1"),
        chat({ stream: true, messages: [{ role: "user", content: "go" }] }, {}, "chat-interleaved-2"),
      ],
      cli: [
        once(frame([
          h.messageStart("msg_1"),
          h.toolUseBlockStart(0, "read", "tu_a"), h.toolUseBlockStart(1, "read", "tu_b"),
          h.inputJsonDelta(0, '{"path":'), h.inputJsonDelta(1, '{"path":"b.txt"}'), h.inputJsonDelta(0, '"a.txt"}'),
          h.blockStop(0), h.blockStop(1), h.messageDelta("tool_use"), h.messageStop(),
        ] as Msg[])),
        once(frame([
          h.messageStart("msg_1"),
          h.textBlockStart(0), h.textDelta(0, "let me check"), h.blockStop(0),
          h.toolUseBlockStart(1, "search", "tu_1"), h.inputJsonDelta(1, '{"q":"x"}'), h.blockStop(1),
          h.messageDelta("tool_use"), h.messageStop(),
        ] as Msg[])),
      ],
    })
  }

  {
    // A generic client running its own tool loop: no session header, the
    // whole conversation resent each round, ending in its `tool` message.
    reseed("openai-chat-tool-results")
    const SRC = "openai-tool-loop-identity.test.ts"
    const PROMPT = "List the files in the repo and summarise the build setup."
    const BASH = { type: "function", function: { name: "bash", description: "Run a shell command", parameters: { type: "object", properties: { command: { type: "string" } } } } }
    const opening = [{ role: "user", content: PROMPT }]
    const firstRound = (callId: string) => [
      ...opening,
      { role: "assistant", content: null, tool_calls: [{ id: callId, type: "function", function: { name: "bash", arguments: "{}" } }] },
      { role: "tool", tool_call_id: callId, content: "README.md src/" },
    ]
    const secondRound = (callId: string, next: string) => [
      ...firstRound(callId),
      { role: "assistant", content: null, tool_calls: [{ id: next, type: "function", function: { name: "bash", arguments: "{}" } }] },
      { role: "tool", tool_call_id: next, content: "bun test" },
    ]
    out.push({
      name: "openai-chat-tool-results",
      task: "P5",
      description: "Three rounds of a headerless client-driven tool loop: tool_calls returned, then `tool` messages fed back twice.",
      sources: [
        `${SRC} :: deriveToolLoopSessionId › holds the key steady as the same loop grows — the property that makes resume possible`,
        `${SRC} :: deriveToolLoopSessionId › anchors on the FIRST tool call, not the newest, so later rounds do not rekey`,
      ],
      requests: [
        chat({ stream: false, tools: [BASH], messages: opening }, {}, "chat-loop-1"),
        chat({ stream: false, tools: [BASH], messages: firstRound("toolu_loop_1") }, {}, "chat-loop-2"),
        chat({ stream: false, tools: [BASH], messages: secondRound("toolu_loop_1", "toolu_loop_2") }, {}, "chat-loop-3"),
      ],
      cli: [
        once(frame([h.assistantMessage([{ type: "tool_use", id: "toolu_loop_1", name: "bash", input: {} }])] as Msg[])),
        once(frame([h.assistantMessage([{ type: "tool_use", id: "toolu_loop_2", name: "bash", input: {} }])] as Msg[])),
        once(frame([h.assistantMessage([{ type: "text", text: "The repo builds with bun." }])] as Msg[], "The repo builds with bun.")),
      ],
    })
  }

  // --- Chat completions: content parts -----------------------------------

  {
    reseed("openai-chat-images")
    const NS = `${COMPAT} :: POST /v1/chat/completions — non-streaming`
    out.push({
      name: "openai-chat-images",
      task: "P5",
      description: "A data-URL image_url part and a base64 PDF file part reach the CLI as image and document blocks.",
      sources: [
        `${NS} › preserves data-url image_url blocks for the SDK prompt`,
        `${NS} › preserves base64 PDF file parts as document blocks for the SDK prompt`,
      ],
      requests: [
        chat({ stream: false, messages: [{ role: "user", content: [
          { type: "text", text: "describe this" },
          { type: "image_url", image_url: { url: "data:image/png;base64,abc123" } },
        ] }] }, {}, "chat-image"),
        chat({ stream: false, messages: [{ role: "user", content: [
          { type: "text", text: "summarize this" },
          { type: "file", file: { filename: "report.pdf", file_data: "data:application/pdf;base64,JVBERi0x" } },
        ] }] }, {}, "chat-pdf"),
      ],
      cli: [ok(), ok()],
    })
  }

  // --- Chat completions: response_format ----------------------------------

  {
    reseed("openai-chat-response-format")
    const NS = `${COMPAT} :: POST /v1/chat/completions — non-streaming`
    const schema = { type: "object", properties: { answer: { type: "string" } }, required: ["answer"], additionalProperties: false }
    const fnTool = { type: "function", function: { name: "fn", parameters: {} } }
    out.push({
      name: "openai-chat-response-format",
      task: "P5",
      description: "response_format: json_schema answered from structured_output; explicit null; json_object alone (400, no spawn); json_schema and json_object alongside tools (schema dropped, tools kept).",
      sources: [
        `${NS} › returns the validated JSON as the message content`,
        `${NS} › serves a request whose response_format is an explicit null`,
        `${NS} › rejects response_format json_object instead of silently ignoring it`,
        `${NS} › keeps tool calling and drops the schema when both are sent`,
        `${NS} › keeps tool calling when json_object is sent alongside tools`,
      ],
      requests: [
        chat({ stream: false, response_format: { type: "json_schema", json_schema: { name: "answer", schema } }, messages: [{ role: "user", content: "Hi" }] }, {}, "chat-rf-schema"),
        chat({ stream: false, response_format: null, messages: [{ role: "user", content: "Hi" }] }, {}, "chat-rf-null"),
        chat({ stream: false, response_format: { type: "json_object" }, messages: [{ role: "user", content: "Hi" }] }, {}, "chat-rf-object"),
        chat({ stream: false, response_format: { type: "json_schema", json_schema: { schema: { type: "object", properties: {} } } }, tools: [fnTool], messages: [{ role: "user", content: "Hi" }] }, {}, "chat-rf-schema-tools"),
        chat({ stream: false, response_format: { type: "json_object" }, tools: [fnTool], messages: [{ role: "user", content: "Hi" }] }, {}, "chat-rf-object-tools"),
      ],
      cli: [
        once(frame([h.assistantMessage([{ type: "text", text: "ignored prose" }])] as Msg[], "ignored prose", { extra: { structured_output: { answer: "42" } } })),
        ok(), none, ok(), ok(),
      ],
    })
  }

  {
    reseed("openai-chat-response-format-stream")
    const schema = { type: "object", properties: { answer: { type: "string" } }, required: ["answer"], additionalProperties: false }
    out.push({
      name: "openai-chat-response-format-stream",
      task: "P5",
      description: "Streamed json_schema response_format: the structured_output arrives as one content delta.",
      sources: [`${COMPAT} :: POST /v1/chat/completions — streaming › streams the validated JSON as a single content delta`],
      requests: [chat({ stream: true, response_format: { type: "json_schema", json_schema: { name: "answer", schema } }, messages: [{ role: "user", content: "Hi" }] }, {}, "chat-rf-stream")],
      cli: [once(frame([
        h.messageStart("msg_1"), h.textBlockStart(0), h.textDelta(0, "ignored prose"),
        h.blockStop(0), h.messageDelta("end_turn"), h.messageStop(),
      ] as Msg[], "ignored prose", { extra: { structured_output: { answer: "42" } } }))],
    })
  }

  // --- Chat completions: errors, thinking, effort, usage ------------------

  {
    reseed("openai-chat-errors")
    const NS = `${COMPAT} :: POST /v1/chat/completions — non-streaming`
    const raw = (rawBody: string, n: string) => ({ method: "POST", path: "/v1/chat/completions", headers: { ...json, "x-request-id": `harness-req-${n}` }, rawBody })
    out.push({
      name: "openai-chat-errors",
      task: "P5",
      description: "Requests rejected with 400 before any CLI spawn: truncated JSON, empty, null and array bodies, missing and empty messages.",
      sources: [
        `${NS} › rejects $label before calling the SDK`,
        `${NS} › returns 400 for missing messages field`,
        `${NS} › returns 400 for empty messages array`,
        "E2E.md :: E16: Error Handling",
      ],
      requests: [
        raw('{"model":"claude-haiku-4-5-20251001","messages":', "chat-err-truncated"),
        raw("", "chat-err-empty"),
        raw("null", "chat-err-null"),
        raw("[]", "chat-err-array"),
        chat({ model: "claude-haiku-4-5-20251001", stream: false }, {}, "chat-err-missing"),
        chat({ model: "claude-haiku-4-5-20251001", stream: false, messages: [] }, {}, "chat-err-empty-messages"),
      ],
      cli: [none, none, none, none, none, none],
    })
  }

  {
    reseed("openai-chat-system-thinking")
    const NS = `${COMPAT} :: POST /v1/chat/completions — non-streaming`
    out.push({
      name: "openai-chat-system-thinking",
      task: "P5",
      description: "Thinking blocks are filtered from the reply; a system message stays a plain system prompt; reasoning_effort reaches the CLI's effort flag.",
      sources: [
        `${NS} › filters thinking blocks from response`,
        `${NS} › keeps client instructions intact with transport provenance and no claude_code preset`,
        `${NS} › carries reasoning_effort through translation to the SDK effort flag`,
      ],
      requests: [
        chat({ stream: false, messages: [{ role: "user", content: "think" }] }, {}, "chat-thinking"),
        chat({ stream: false, messages: [{ role: "system", content: "You are TestBot. Reply with exactly: ZEBRA-7" }, { role: "user", content: "Hello" }] }, {}, "chat-system"),
        chat({ stream: false, reasoning_effort: "high", messages: [{ role: "user", content: "Hi" }] }, {}, "chat-effort"),
      ],
      cli: [
        once(frame([h.assistantMessage([{ type: "thinking", thinking: "internal thoughts" }, { type: "text", text: "public answer" }])] as Msg[], "public answer")),
        ok(), ok(),
      ],
    })
  }

  {
    reseed("openai-chat-stream-usage")
    out.push({
      name: "openai-chat-stream-usage",
      task: "P5",
      description: "stream_options.include_usage: the cached-usage chunk comes immediately before [DONE].",
      sources: [`${COMPAT} :: POST /v1/chat/completions — streaming › emits complete cached usage immediately before [DONE] when requested`],
      requests: [chat({ stream: true, stream_options: { include_usage: true }, messages: [{ role: "user", content: "Use the cached prompt" }] }, {}, "chat-stream-usage")],
      cli: [once(frame([
        h.streamEvent({ type: "message_start", message: { id: "msg_usage", type: "message", role: "assistant", content: [], model: "claude-sonnet-4-5-20250929", stop_reason: null, usage: { input_tokens: 23, output_tokens: 0, cache_read_input_tokens: 900, cache_creation_input_tokens: 77 } } }),
        h.textBlockStart(0), h.textDelta(0, "cached"), h.blockStop(0),
        h.streamEvent({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 41 } }),
        h.messageStop(),
      ] as Msg[], "cached"))],
    })
  }

  // --- Zed ---------------------------------------------------------------

  {
    const ZED_HEADERS = { "user-agent": "Zed/1.25.3 (windows; x86_64)" }
    const AGENT_SYSTEM = "You are the Zed agent.\n\nThe current project contains the following root directories:\n\n- `/tmp/proj`"
    const firstTurn = { stream: false, prompt_cache_key: "thread-1", messages: [{ role: "system", content: AGENT_SYSTEM }, { role: "user", content: "Turn 1" }] }
    const secondTurn = {
      stream: false, prompt_cache_key: "thread-1",
      messages: [{ role: "system", content: AGENT_SYSTEM }, { role: "user", content: "Turn 1" }, { role: "assistant", content: "Answer 1" }, { role: "user", content: "Turn 2" }],
    }
    const titleOneShot = {
      stream: false, prompt_cache_key: "thread-1",
      messages: [{ role: "user", content: "Turn 1" }, { role: "assistant", content: "Answer 1" }, { role: "user", content: "Generate a concise 3-7 word title for this conversation, omitting punctuation." }],
    }
    const NS = `${COMPAT} :: POST /v1/chat/completions — Zed session continuity`
    reseed("openai-chat-zed-session")
    out.push({
      name: "openai-chat-zed-session",
      task: "P5",
      description: "Zed (by User-Agent): turn 1, a title one-shot in its own session, then turn 2 resuming turn 1's session by prompt_cache_key, in Meridian's neutral working directory.",
      sources: [
        `${NS} › treats a title one-shot as auxiliary: fresh session, and the thread still resumes its own`,
        `${NS} › runs the SDK in Meridian's neutral directory and loads nothing from the host`,
        "E2E.md :: Zed adapter",
      ],
      requests: [chat(firstTurn, ZED_HEADERS, "zed-1"), chat(titleOneShot, ZED_HEADERS, "zed-title"), chat(secondTurn, ZED_HEADERS, "zed-2")],
      cli: [ok(), ok(), ok()],
    })
    reseed("openai-chat-zed-effort")
    out.push({
      name: "openai-chat-zed-effort",
      task: "P5",
      description: "Zed effort handling: the high default, thinking disabled by reasoning_effort none, and an explicit low; the explicit x-meridian-agent header selects Zed too.",
      sources: [
        `${NS} › applies the high default effort when the request carries none`,
        `${NS} › disables SDK thinking when Zed sends the thinking-off effort`,
        `${NS} › keeps an effort the request does carry`,
        `${NS} › resumes Zed turns selected by the explicit adapter header`,
      ],
      requests: [
        chat({ ...firstTurn, prompt_cache_key: "thread-a" }, ZED_HEADERS, "zed-effort-default"),
        chat({ ...firstTurn, prompt_cache_key: "thread-b", reasoning_effort: "none" }, ZED_HEADERS, "zed-effort-none"),
        chat({ ...firstTurn, prompt_cache_key: "thread-c", reasoning_effort: "low" }, ZED_HEADERS, "zed-effort-low"),
        chat({ ...firstTurn, prompt_cache_key: "thread-d" }, { "x-meridian-agent": "zed", "user-agent": "compatible-client/1.0" }, "zed-header-1"),
        chat({ ...secondTurn, prompt_cache_key: "thread-d" }, { "x-meridian-agent": "zed", "user-agent": "compatible-client/1.0" }, "zed-header-2"),
      ],
      cli: [ok(), ok(), ok(), ok(), ok()],
    })
  }

  // --- Responses API ------------------------------------------------------

  // proxy-responses-endpoint.test.ts's mock: stream events when streaming,
  // then one assistant message either way.
  const codexAssistant = (): Msg => ({
    type: "assistant", uuid: crypto.randomUUID(),
    message: { id: "msg-1", type: "message", role: "assistant", content: [{ type: "text", text: "Hello from Codex" }], model: "claude-sonnet-5", stop_reason: "end_turn", usage: { input_tokens: 11, output_tokens: 4 } },
    session_id: "test-session",
  })
  const codexStream = () => [h.messageStart("msg-1"), h.textBlockStart(0), h.textDelta(0, "Hello from Codex"), h.blockStop(0), h.messageDelta("end_turn"), h.messageStop(), codexAssistant()] as Msg[]
  const codexReply = (stream: boolean) => once(frame(stream ? codexStream() : [codexAssistant()], "Hello from Codex"))

  for (const stream of [false, true]) {
    const name = `responses-text-${stream ? "stream" : "nonstream"}`
    reseed(name)
    out.push({
      name,
      task: "P5",
      description: stream
        ? "POST /v1/responses, streamed: the Responses SSE sequence ending in response.completed."
        : "POST /v1/responses, non-streamed: a completed response object with usage.",
      sources: [stream
        ? `${RESP} :: /v1/responses (#475) › stream: emits the Responses SSE sequence terminating in response.completed`
        : `${RESP} :: /v1/responses (#475) › non-stream: returns a completed response object`],
      requests: [responses({ model: "claude-sonnet-5", input: "hi", stream }, {}, name)],
      cli: [codexReply(stream)],
    })
  }

  {
    reseed("responses-errors")
    const raw = (rawBody: string, n: string) => ({ method: "POST", path: "/v1/responses", headers: { ...json, "x-request-id": `harness-req-${n}` }, rawBody })
    out.push({
      name: "responses-errors",
      task: "P5",
      description: "Responses requests rejected with an OpenAI-shaped 400 before any CLI spawn: malformed JSON, null and array bodies, object input, object tools, missing input.",
      sources: [
        `${RESP} :: /v1/responses (#475) › returns an OpenAI-shaped 400 for malformed JSON with ChatGPT mode %s`,
        `${RESP} :: /v1/responses (#475) › rejects $label before calling the SDK`,
        `${RESP} :: /v1/responses (#475) › 400s when input is missing`,
      ],
      requests: [
        raw('{"model":"gpt-5.5","input":', "resp-err-truncated"),
        raw("null", "resp-err-null"),
        raw("[]", "resp-err-array"),
        responses({ model: "claude-sonnet-5", input: {} }, {}, "resp-err-object-input"),
        responses({ model: "claude-sonnet-5", input: "Hello", tools: {} }, {}, "resp-err-object-tools"),
        responses({ model: "claude-sonnet-5" }, {}, "resp-err-missing-input"),
      ],
      cli: [none, none, none, none, none, none],
    })
  }

  {
    reseed("responses-forced-passthrough")
    out.push({
      name: "responses-forced-passthrough",
      task: "P5",
      description: "/v1/responses forces passthrough (client tools as MCP, no claude_code preset) even with MERIDIAN_PASSTHROUGH=0.",
      sources: [`${RESP} :: /v1/responses (#475) › forces passthrough even when the global default is internal`],
      serverEnv: { MERIDIAN_PASSTHROUGH: "0" },
      requests: [responses({
        model: "claude-sonnet-5", input: "list files", stream: false,
        tools: [{ type: "function", name: "shell", description: "run", parameters: { type: "object", properties: {} } }],
      }, {}, "resp-forced-pt")],
      cli: [codexReply(false)],
    })
  }

  {
    reseed("responses-images")
    // proxy-responses-image.test.ts: a 1x1 red PNG; its RED_PNG_B64 constant.
    const RED_PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC"
    const imageBody = (stream: boolean) => ({
      model: "claude-sonnet-5", stream,
      input: [{ type: "message", role: "user", content: [
        { type: "input_text", text: "What color is this pixel?" },
        { type: "input_image", image_url: `data:image/png;base64,${RED_PNG_B64}` },
      ] }],
    })
    out.push({
      name: "responses-images",
      task: "P5",
      description: "/v1/responses image input (streamed and not) and an input_file PDF reach the CLI as image and document blocks.",
      sources: [
        "proxy-responses-image.test.ts :: /v1/responses image input reaches the SDK › non-stream: delivers the PNG as an image block with the exact payload",
        "proxy-responses-image.test.ts :: /v1/responses image input reaches the SDK › stream: delivers the PNG as an image block with the exact payload",
        "proxy-responses-image.test.ts :: /v1/responses PDF input reaches the SDK › delivers an input_file PDF as a document block",
        "E2E.md :: E18: Multimodal Content",
      ],
      requests: [
        responses(imageBody(false), {}, "resp-image"),
        responses(imageBody(true), {}, "resp-image-stream"),
        responses({ model: "claude-sonnet-5", stream: false, input: [{ type: "message", role: "user", content: [
          { type: "input_text", text: "Summarize this PDF." },
          { type: "input_file", file_data: "data:application/pdf;base64,JVBERi0xLjQK", filename: "report.pdf" },
        ] }] }, {}, "resp-pdf"),
      ],
      cli: [codexReply(false), codexReply(true), codexReply(false)],
    })
  }

  // Codex conversations: the whole thread is resent as `input` every turn.
  const userItem = { type: "message", role: "user", content: [{ type: "input_text", text: "Read data.txt and count the lines." }] }
  const loopTurnInput = [
    userItem,
    { type: "function_call", name: "exec_command", arguments: '{"cmd":"wc -l data.txt"}', call_id: "toolu_test_1" },
    { type: "function_call_output", call_id: "toolu_test_1", output: "3 data.txt" },
  ]

  {
    reseed("responses-prompt-cache-key")
    const NS = `${RESP} :: /v1/responses session continuity via prompt_cache_key (#655)`
    const key = "019f7945-b6ff-77a2-85a7-8875ef953a68"
    out.push({
      name: "responses-prompt-cache-key",
      task: "P5",
      description: "Codex session continuity: a stable prompt_cache_key resumes the prior session; a different key and no key do not.",
      sources: [
        `${NS} › resumes the prior SDK session when prompt_cache_key is stable`,
        `${NS} › does not resume across different prompt_cache_keys`,
        `${NS} › without prompt_cache_key, tool-loop turns stay independent (pre-#655 behavior)`,
      ],
      requests: [
        responses({ model: "claude-sonnet-5", input: [userItem], stream: false, prompt_cache_key: key }, {}, "resp-pck-1"),
        responses({ model: "claude-sonnet-5", input: loopTurnInput, stream: false, prompt_cache_key: key }, {}, "resp-pck-2"),
        responses({ model: "claude-sonnet-5", input: [userItem], stream: false, prompt_cache_key: "conv-a" }, {}, "resp-pck-a"),
        responses({ model: "claude-sonnet-5", input: loopTurnInput, stream: false, prompt_cache_key: "conv-b" }, {}, "resp-pck-b"),
        responses({ model: "claude-sonnet-5", input: [userItem], stream: false }, {}, "resp-nokey-1"),
        responses({ model: "claude-sonnet-5", input: loopTurnInput, stream: false }, {}, "resp-nokey-2"),
      ],
      cli: [0, 1, 2, 3, 4, 5].map(() => codexReply(false)),
    })
  }

  {
    reseed("responses-codex-thread")
    const NS = `${RESP} :: /v1/responses keeps a spawned Codex thread out of its parent's session`
    const parentKey = "01a077c4-9c1c-73d1-bddb-7887bef18554"
    const childThread = "01a07806-a29d-79b3-af96-876d8fa1be83"
    const clientMetadata = (thread: string, source: string) => ({
      "x-codex-turn-metadata": JSON.stringify({ session_id: parentKey, thread_id: thread, turn_id: "01a07829-00f7-7a71-82d6-6b3a2626ebc8", request_kind: "turn", thread_source: source }),
    })
    const turn = (input: unknown, thread: string, source: string, n: string) =>
      responses({ model: "claude-sonnet-5", input, stream: false, prompt_cache_key: parentKey, client_metadata: clientMetadata(thread, source) }, {}, n)
    out.push({
      name: "responses-codex-thread",
      task: "P5",
      description: "Codex thread identity: a subagent sharing the parent's prompt_cache_key gets its own session, and the parent's next turn still resumes its own.",
      sources: [
        `${NS} › gives the subagent its own SDK session and leaves the parent's resumable`,
        "E2E.md :: E47: Codex thread identity",
      ],
      requests: [
        turn([userItem], parentKey, "user", "codex-parent-1"),
        turn([userItem], childThread, "subagent", "codex-subagent"),
        turn(loopTurnInput, parentKey, "user", "codex-parent-2"),
      ],
      cli: [codexReply(false), codexReply(false), codexReply(false)],
    })
  }

  {
    // Codex 0.153's tool shapes: a flat function, a freeform custom tool, an
    // MCP namespace, and a server-side web_search with no client counterpart.
    const SRC = "openai-responses-namespaces.test.ts"
    const iskronNamespace = {
      type: "namespace", name: "mcp__iskron-bridge", description: "Graph tools.",
      tools: [
        { type: "function", name: "iskron_orient", description: "Orient in a realm.", strict: false, parameters: { type: "object", properties: { realm: { type: "string" } }, required: ["realm"] } },
        { type: "function", name: "iskron_look", description: "Read one node.", strict: false, parameters: { type: "object", properties: { node_id: { type: "string" } } } },
      ],
    }
    const applyPatch = { type: "custom", name: "apply_patch", description: "The `apply_patch` tool can be used to edit files.", format: { type: "grammar", syntax: "lark", definition: "start: begin_patch hunk+ end_patch" } }
    const tools = [
      { type: "function", name: "shell", description: "run", strict: false, parameters: { type: "object", properties: {} } },
      applyPatch, iskronNamespace, { type: "web_search", external_web_access: true },
    ]
    const PREFIX = "mcp__oc__"
    const ALIAS = "mcp__iskron-bridge__iskron_orient"
    const go = { type: "message", role: "user", content: [{ type: "input_text", text: "go" }] }
    const followUp = [
      go,
      { type: "function_call", name: "iskron_orient", namespace: "mcp__iskron-bridge", arguments: '{"realm":"r60"}', call_id: "toolu_9" },
      { type: "function_call_output", call_id: "toolu_9", output: [{ type: "input_text", text: "realm r60: 3 nodes" }] },
    ]
    for (const stream of [false, true]) {
      const name = `responses-codex-namespaces-${stream ? "stream" : "nonstream"}`
      reseed(name)
      const call = stream
        ? [h.messageStart("msg_ns"), h.toolUseBlockStart(0, `${PREFIX}${ALIAS}`, "toolu_9"), h.inputJsonDelta(0, '{"realm":"r60"}'), h.blockStop(0), h.messageDelta("tool_use"), h.messageStop(),
          h.assistantMessage([{ type: "tool_use", id: "toolu_9", name: `${PREFIX}${ALIAS}`, input: { realm: "r60" } }])]
        : [h.assistantMessage([{ type: "tool_use", id: "toolu_9", name: `${PREFIX}${ALIAS}`, input: { realm: "r60" } }])]
      const answer = stream
        ? [h.messageStart("msg_ns2"), h.textBlockStart(0), h.textDelta(0, "Realm r60 has 3 nodes."), h.blockStop(0), h.messageDelta("end_turn"), h.messageStop(),
          h.assistantMessage([{ type: "text", text: "Realm r60 has 3 nodes." }])]
        : [h.assistantMessage([{ type: "text", text: "Realm r60 has 3 nodes." }])]
      out.push({
        name,
        task: "P5",
        description: `Codex namespaced and custom tools${stream ? ", streamed" : ""}: tools flattened under aliases, an aliased call returned as a namespaced function_call, then a follow-up whose function_call_output is an array of content items.`,
        sources: [
          `${SRC} :: translateResponsesToAnthropic with namespaces › flattens namespace tools and exposes custom tools as a single-string function`,
          stream
            ? `${SRC} :: createResponsesSseTranslator with aliases › streams a namespaced function_call with argument deltas`
            : `${SRC} :: translateAnthropicToResponses with aliases › turns an aliased tool_use into a namespaced function_call`,
          `${SRC} :: function_call_output content items › maps input_text and data-URL input_image items to tool_result blocks`,
          "E2E.md :: E46: Codex namespace and MCP tools",
        ],
        requests: [
          responses({ model: "claude-sonnet-5", stream, tools, input: [go], prompt_cache_key: `ns-${stream ? "s" : "n"}` }, {}, `${name}-1`),
          responses({ model: "claude-sonnet-5", stream, tools, input: followUp, prompt_cache_key: `ns-${stream ? "s" : "n"}` }, {}, `${name}-2`),
        ],
        cli: [once(frame(call as Msg[])), once(frame(answer as Msg[], "Realm r60 has 3 nodes."))],
      })
    }
  }

  return out
}
