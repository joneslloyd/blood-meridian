// Edge cases for the JavaScript quirks the port reproduces, run through the
// real upstream functions. Output: trace lines in the recorder's format.
// Usage: bun gen-edge.ts <upstream> <edge.jsonl>
const [UP, traceOut] = process.argv.slice(2)
const oa = await import(`${UP}/src/proxy/openai.ts`)
const rs = await import(`${UP}/src/proxy/openaiResponses.ts`)
const out: string[] = []
let test = "", seq = 0, inst = 0
const ser = (v: unknown) => JSON.stringify(v, (_k, x) => x instanceof Map ? { __map: [...x.entries()] } : x)
const serArgs = (a: unknown[]) => "[" + a.map(x => x === undefined ? '{"__undef":true}' : ser(x)).join(",") + "]"
const res = (r: unknown) => r === undefined ? "undefined" : ser(r)
function call(fn: string, f: (...a: any[]) => any, ...args: any[]) {
  const a = serArgs(args)
  const rec: any = { test, seq: seq++, fn, args: a }
  const revived = JSON.parse(a, (_k, x) => (x && typeof x === "object" && Array.isArray(x.__map)) ? new Map(x.__map) : x)
  try { rec.result = res(f(...revived.map((x: any) => x?.__undef ? undefined : x))) } catch (e) { rec.result = ""; rec.threw = String((e as Error).message) }
  out.push(JSON.stringify(rec))
}
function stream(fn: string, make: (c: any) => any, ctx: any, events: unknown[], finish?: string) {
  const id = inst++
  const ctxArg = JSON.parse(serArgs([ctx]))[0]
  const t = make(ctx instanceof Object && ctx.toolAliases ? ctx : ctxArg)
  out.push(JSON.stringify({ test, seq: seq++, fn, inst: id, args: serArgs([ctx]), result: "" }))
  for (const e of events) {
    const rec: any = { test, seq: seq++, fn: fn + "#call", inst: id, args: serArgs([e]) }
    try { rec.result = res(t(JSON.parse(JSON.stringify(e)))) } catch (err) { rec.result = ""; rec.threw = String((err as Error).message) }
    out.push(JSON.stringify(rec))
  }
  if (finish) out.push(JSON.stringify({ test, seq: seq++, fn: fn + "#" + finish, inst: id, args: "[]", result: res(t[finish]()) }))
}
const C = (name: string, body: () => void) => { test = "edge > " + name; seq = 0; body() }
const toA = (b: any, o?: any) => call("translateOpenAiToAnthropic", oa.translateOpenAiToAnthropic, b, o)
const toR = (b: any) => call("translateResponsesToAnthropic", rs.translateResponsesToAnthropic, b)
const user = { role: "user", content: "hi" }

C("chat request: message and content shapes", () => {
  toA({ messages: "ab" })
  toA({ messages: "" })
  toA({ messages: 5 })
  toA({ messages: {} })
  toA({ messages: [null] })
  toA({ messages: [5, "x", true] })
  toA({ messages: [{ role: "user", content: 7 }] })
  toA({ messages: [{ role: "user", content: [null] }] })
  toA({ messages: [{ role: "user", content: null }] })
  toA({ messages: [{ role: "user", content: [5, "s", [], {}, { type: 3 }, { type: null }, { type: ["a", 1] }, { type: "text", text: 4 }, { type: "refusal" }, { type: "image_url", image_url: "x" }, { type: "file", file: { file_data: "DATA:Application/PDF;BASE64,abc", filename: 0 } }, { type: "file", file: { file_data: "data:application/pdf;base64,x", filename: { a: 1 } } }] }] })
  toA({ messages: [{ role: "weird", content: "x" }, { content: "y" }] })
  toA({ messages: [{ role: "system", content: [{ type: "image_url" }, { type: "file" }, { type: "text", text: "s" }] }, user] })
})
C("chat request: data URLs", () => {
  for (const url of ["data:image/PNG;base64,QQ==", "data:image/jpg;base64,QQ==", "data:image/svg+xml;base64,QQ==", "data:image/png;base64,", "data:image/;base64,x", "data:image/png;base64,a\nb", "data:image/png;charset=x;base64,a", "data:IMAGE/png;base64,a"]) {
    toA({ messages: [{ role: "user", content: [{ type: "image_url", image_url: { url } }] }] })
  }
})
C("chat request: assistant thinking and tool calls", () => {
  const turns = (a: any) => ({ messages: [user, a, user] })
  toA(turns({ role: "assistant", content: "<think>t</think>" }))
  toA(turns({ role: "assistant", content: "<think></think>\n\nx" }))
  toA(turns({ role: "assistant", content: "x<think>t</think>" }))
  toA(turns({ role: "assistant", content: [{ type: "text", text: "<think>a</think>b" }, { type: "image_url", image_url: { url: "data:image/png;base64,QQ==" } }] }))
  toA(turns({ role: "assistant", content: "<think>t</think>y" }), { preserveThinkingText: true })
  toA(turns({ role: "assistant", content: "", tool_calls: [{ type: "function", id: "c1", function: { name: "f", arguments: 5 } }, { type: "function", function: { name: 2, arguments: null } }, { type: "function", function: {} }, { type: "function", function: { arguments: ['{"a":1}'] } }, { type: "function", function: { arguments: {} } }, { type: "function", function: { arguments: " [1] " } }, { type: "custom" }, 7] }))
  toA(turns({ role: "assistant", content: "x", tool_calls: [] }))
  toA(turns({ role: "assistant", content: "x", tool_calls: "abc" }))
  toA(turns({ role: "assistant", content: "x", tool_calls: [{ type: "function" }] }))
  toA(turns({ role: "assistant", content: "x", tool_calls: [null] }))
  toA(turns({ role: "assistant", content: "x", tool_calls: 0 }))
  toA({ messages: [user, { role: "assistant", content: "", tool_calls: [{ type: "function", id: "a", function: { name: "f", arguments: '{"z":1,"10":2,"b":[1.50,2e3],"z":3}' } }] }, { role: "tool", tool_call_id: 9, content: [{ type: "text", text: "r" }, { type: "image_url" }] }, { role: "tool", content: "s" }, user] })
  toA({ messages: [user, { role: "assistant", content: [] }, user] })
})
C("chat request: tools, options and output config", () => {
  toA({ messages: [user], tools: "ab" })
  toA({ messages: [user], tools: "" })
  toA({ messages: [user], tools: 3 })
  toA({ messages: [user], tools: [null] })
  toA({ messages: [user], tools: [{ type: "function" }] })
  toA({ messages: [user], tools: [{ type: "function", function: null }] })
  toA({ messages: [user], tools: [{ type: "function", function: { name: 3, description: null, parameters: null, strict: null } }], tool_choice: { type: "function", function: { name: "\u00a0\u2028x" } } })
  toA({ messages: [user], tools: [{ type: "function", function: { name: "f" } }], tool_choice: { type: "function", function: { name: "\ufeff\u3000" } } })
  toA({ model: null, messages: [user], max_tokens: null, max_completion_tokens: "9", stream: null, temperature: null, top_p: 0.10, reasoning_effort: null })
  for (const response_format of [[], { type: null }, { type: "json_schema", json_schema: null }, { type: "json_schema", json_schema: "s" }, { type: "json_object", extra: 1 }, { type: "text" }, 5, "x", true, false, 0])
    toA({ messages: [user], response_format, output_config: { format: null } })
  toA({ messages: [user], output_config: null })
  toA({ messages: [user], output_config: "s" })
  toA({ messages: [user], output_config: { effort: null } })
  toA({ messages: [user], response_format: { type: "text" }, output_config: { format: { type: "x" }, effort: "high" } })
  toA({ messages: [{ role: "system", content: "" }, { role: "system", content: "a" }, { role: "system", content: "b" }, user] })
  toA({ messages: [{ role: "system", content: "s" }, user, { role: "assistant", content: "a" }, user] }, { preserveConversationHistory: true })
  call("translateOpenAiToAnthropic", oa.translateOpenAiToAnthropic, null)
})
C("chat response: odd blocks and usage", () => {
  const r = (resp: any, o?: any) => call("translateAnthropicToOpenAi", oa.translateAnthropicToOpenAi, resp, "chatcmpl-1", "m", 1700000000, o)
  r({ content: [{ type: "text", text: "" }, { type: "text", text: 5 }, { type: "thinking", thinking: null }, { type: "thinking", thinking: 3 }, { type: "thinking" }, { type: "thinking", thinking: [1, null, 2] }, { type: "tool_use" }, { type: "tool_use", id: 1, name: null, input: "s" }, 5, "x"], stop_reason: 5 })
  r({ content: [], usage: { input_tokens: "5", output_tokens: 2 } })
  r({ content: [], usage: { input_tokens: 1.5, cache_read_input_tokens: null, cache_creation_input_tokens: true, output_tokens: [3] } })
  r({ content: [], usage: { input_tokens: 1e21, output_tokens: 1e21 } })
  r({ content: [], usage: null, stop_reason: "refusal" })
  r({ content: null })
  r({ content: {} })
  r({ content: [null] })
  r({ content: [{ type: "thinking", thinking: "t" }] }, { thinkingPassthrough: false })
  r({ content: [{ type: "thinking", thinking: "t" }] }, { thinkingPassthrough: true })
  r({})
})
C("chat stream: block indexes and usage merging", () => {
  stream("createSseTranslator", oa.createSseTranslator, { completionId: "c", model: "m", created: 1, includeUsage: true }, [
    { type: "content_block_delta", delta: { type: "input_json_delta", partial_json: "{" } },
    { type: "content_block_start", index: 1.0, content_block: { type: "tool_use", id: "a", name: "f" } },
    { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: "x" } },
    { type: "content_block_start", index: -0, content_block: { type: "tool_use", name: "g" } },
    { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: "y" } },
    { type: "content_block_delta", index: "1", delta: { type: "input_json_delta", partial_json: "z" } },
    { type: "content_block_start", index: 1, content_block: { type: "tool_use", name: 5 } },
    { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: "w" } },
    { type: "content_block_start", index: 2, content_block: null },
    { type: "content_block_delta", index: 2, delta: { type: "thinking_delta" } },
    { type: "content_block_delta", index: 2, delta: { type: "text_delta", text: 5 } },
    { type: "message_start", message: { usage: "s" } },
    { type: "message_delta", delta: { stop_reason: 1 }, usage: [1] },
    { type: "message_delta", delta: { stop_reason: "" }, usage: { output_tokens: 0.5, input_tokens: "9" } },
    { type: "message_delta", delta: "x" },
  ], "buildUsageChunk")
  stream("createSseTranslator", oa.createSseTranslator, { completionId: "c", model: "m", created: 1, thinkingPassthrough: false, includeUsage: true }, [
    { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "t" } },
    { type: "message_delta", usage: 0 },
  ], "buildUsageChunk")
  call("translateAnthropicSseEvent", oa.translateAnthropicSseEvent, { type: "content_block_start", content_block: { type: "tool_use", name: "f" } }, "c", "m", 1, -1, undefined)
})
C("chat stream errors", () => {
  for (const error of [["a", "b"], { 0: "z", message: "", type: "", code: 9 }, { type: 5, b: 1, message: "m" }, "s", null, 0, { retry_after: 3, type: "rate_limit_error" }])
    call("translateAnthropicSseError", oa.translateAnthropicSseError, { type: "error", error })
  call("translateAnthropicSseError", oa.translateAnthropicSseError, { type: "x" })
})
C("responses: aliases and hashing", () => {
  const a = (ns: any, name: any) => call("responsesToolAlias", rs.responsesToolAlias, ns, name)
  a(undefined, "é😀a b")
  a("ns", "x".repeat(60))
  a("ñ".repeat(30), "日本語ツール名がとても長い場合のテスト")
  a("", "plain")
  a(0, "zero")
  a(undefined, 5)
  a(undefined, null)
  a(undefined, undefined)
  a(5, null)
  a(["a", "b"], { x: 1 })
  call("buildResponsesToolAliases", rs.buildResponsesToolAliases, [{ type: "custom", name: "p" }, { type: "custom", name: "p", description: "dup" }, { type: "namespace", name: "", tools: [{ type: "function", name: "f" }, { type: "web_search", name: "w" }, { type: "custom", name: "c" }] }, { type: "namespace", name: "n" }, { type: "function", name: "top" }])
  call("buildResponsesToolAliases", rs.buildResponsesToolAliases, null)
  call("buildResponsesToolAliases", rs.buildResponsesToolAliases, [null])
  call("buildResponsesToolAliases", rs.buildResponsesToolAliases, [{ type: "custom", name: 3 }])
})
C("responses: codex thread identity", () => {
  const id = (b: any, h?: any) => call("resolveCodexThreadIdentity", rs.resolveCodexThreadIdentity, b, h)
  id({ prompt_cache_key: "k" }, JSON.stringify({ thread_id: "t", request_kind: "Compact Ünïcode \u212a\u0130 😀 tail-that-is-quite-long" }))
  id({ prompt_cache_key: "k" }, JSON.stringify({ thread_source: "SUB-AGENT" }))
  id({ prompt_cache_key: "k" }, JSON.stringify({ thread_source: "---" }))
  id({ prompt_cache_key: "k" }, JSON.stringify({ thread_id: "", request_kind: "turn", thread_source: "user" }))
  id({ prompt_cache_key: "", client_metadata: { "x-codex-turn-metadata": { thread_id: "obj" } } })
  id({ client_metadata: { "x-codex-turn-metadata": "[1]" } })
  id({ client_metadata: ["x"] })
  id({ prompt_cache_key: 5 }, "null")
  id({}, JSON.stringify({ thread_id: 7, request_kind: "review", thread_source: "x" }))
  id({ client_metadata: { "x-codex-turn-metadata": JSON.stringify({ thread_id: "b" }) } }, "not json")
})
C("responses request: items, roles and outputs", () => {
  toR({ input: [] })
  toR({ input: "", model: 5 })
  toR({ input: null })
  toR({ input: 5 })
  toR({ input: [[1], { type: null, role: "user", content: "x" }, { role: "user" }, { role: "user", content: [{ text: "a" }, { type: "input_text" }, { text: 5 }] }, { type: "message", role: "assistant", content: "b" }] })
  toR({ input: [{ role: "user", content: null }] })
  toR({ input: [{ role: "user", content: { a: 1 } }] })
  toR({ input: [{ role: "developer", content: null }] })
  toR({ input: [{ role: "user", content: [null] }] })
  toR({ instructions: 5, input: [{ role: "system", content: "" }, { role: "developer", content: [{ text: "d" }] }, { type: "custom_tool_call", name: "p", call_id: "c", input: null }, { role: "developer", content: "late" }] })
  toR({ input: [{ type: "function_call", call_id: "c", name: "f", arguments: "5" }, { type: "function_call", name: "g", arguments: "nope", namespace: "ns" }, { type: "function_call", arguments: 7 }, { type: "function_call", arguments: "" }, { type: "function_call", arguments: '{"b":1,"b":2}', namespace: 0 }] })
  toR({ input: [user, { type: "function_call_output", call_id: "a", output: 5 }, { type: "function_call_output", call_id: "b", output: { k: [1] } }, { role: "developer", content: "note" }, { type: "function_call_output", call_id: "c", output: [null, 3, [1], { type: "input_audio" }, { type: "input_image", image_url: "https://x" }, { type: "input_file", file_data: "data:application/pdf;base64,QQ==", filename: "f.pdf" }, { text: "" }] }, { type: "custom_tool_call_output", call_id: "d", output: [] }, { type: "function_call_output", call_id: "e", output: true }] })
  toR({ input: [{ role: "user", content: [{ type: "input_image", image_url: 5 }, { type: "input_file" }, { type: "other" }, { type: "input_text", text: "t" }] }] })
})
C("responses request: tools and choices", () => {
  const tools = [
    { type: "function", name: "f" },
    { type: "function", name: 5, description: null, parameters: null },
    { type: "custom", name: "c", description: 7, format: { syntax: 3, definition: "d" } },
    { type: "custom", name: "c2", description: ["x"], format: "str" },
    { type: "custom", name: "c3", description: { length: 2 }, format: { definition: "g", syntax: "lark" } },
    { type: "namespace", name: "ns", tools: [{ type: "function", name: "inner", description: "  spaced \u00a0 " }, { type: "function", name: "bare" }, { type: "custom", name: "freeform" }] },
    { type: "namespace", name: "", tools: [{ type: "function", name: "anon" }] },
    { type: "web_search" },
  ]
  for (const tool_choice of ["auto", "required", "none", { type: "function", name: "" }, { type: "function", name: 3 }, { type: "auto" }, { type: "required" }, { type: "any" }, ["x"], null])
    toR({ input: "x", tools, tool_choice, max_output_tokens: null, stream: 0, temperature: null, top_p: 1, reasoning: { effort: null } })
  toR({ input: "x", tools: [], tool_choice: "auto", reasoning: null })
  toR({ input: "x", tools: [null] })
  toR({ input: "x", tools: [{ type: "namespace", name: "n", tools: [null] }] })
  call("reasoningRequested", rs.reasoningRequested, { reasoning: [] })
  call("reasoningRequested", rs.reasoningRequested, { reasoning: "high" })
  call("reasoningRequested", rs.reasoningRequested, { include: [1, "reasoning.x"] })
  call("reasoningRequested", rs.reasoningRequested, { include: "reasoning" })
})
const aliasCtx = { responseId: "resp_e", model: "m", created: 2, reasoningRequested: true, toolAliases: rs.buildResponsesToolAliases([{ type: "custom", name: "patch" }, { type: "namespace", name: "srv", tools: [{ type: "function", name: "look" }] }]) }
C("responses response: aliases, usage and odd blocks", () => {
  const r = (res: any, ctx: any = aliasCtx) => call("translateAnthropicToResponses", rs.translateAnthropicToResponses, res, ctx)
  r({ content: [{ type: "tool_use", id: "1", name: "patch", input: { input: "*** Begin" } }, { type: "tool_use", id: 2, name: "patch", input: {} }, { type: "tool_use", name: "patch", input: { input: 5 } }, { type: "tool_use", name: "patch", input: "raw" }, { type: "tool_use", name: "srv__look", input: null }, { type: "text", text: "t" }, { type: "tool_use" }], stop_reason: "refusal", usage: { input_tokens: "1", output_tokens: 2 } })
  r({ content: [5, { type: "text", text: 1 }], stop_reason: "max_tokens" })
  r({ content: null, usage: null })
  r({ content: [null] })
  r({ content: {} })
})
C("responses stream: block keys, custom tools and usage", () => {
  stream("createResponsesSseTranslator", rs.createResponsesSseTranslator, aliasCtx, [
    { type: "message_start", message: { usage: { input_tokens: 3, output_tokens: "x" } } },
    { type: "message_start" },
    { type: "content_block_start", content_block: { type: "text" } },
    { type: "content_block_delta", index: null, delta: { type: "text_delta", text: "a" } },
    { type: "content_block_delta", index: "0", delta: { type: "text_delta", text: "b" } },
    { type: "content_block_stop", index: 0 },
    { type: "content_block_stop", index: 0 },
    { type: "content_block_start", index: "k", content_block: { type: "tool_use", id: 9, name: "patch", input: { input: "" } } },
    { type: "content_block_delta", index: "k", delta: { type: "input_json_delta", partial_json: '{"input":"diff"}' } },
    { type: "content_block_stop", index: "k" },
    { type: "content_block_start", index: true, content_block: { type: "tool_use", name: "srv__look", input: null } },
    { type: "content_block_stop", index: true },
    { type: "content_block_start", index: [1], content_block: { type: "text" } },
    { type: "content_block_delta", index: [1], delta: { type: "text_delta", text: "lost" } },
    { type: "content_block_start", index: 5, content_block: "s" },
    { type: "content_block_stop", index: 5 },
    { type: "content_block_start", index: 6, content_block: { type: "tool_use" } },
    { type: "content_block_stop", index: 6 },
    { type: "message_delta", delta: { stop_reason: 5 }, usage: { output_tokens: 4 } },
    { type: "message_delta", delta: { stop_reason: "max_tokens" } },
    { type: "message_stop" },
    { type: "message_stop" },
  ])
  stream("createResponsesSseTranslator", rs.createResponsesSseTranslator, { responseId: "r", model: "m", created: 1 }, [
    { type: "message_stop" },
  ])
})
await Bun.write(traceOut, out.join("\n") + "\n")
console.log(out.length, "calls")
