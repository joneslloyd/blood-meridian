// Usage: bun gen-sse.ts <upstream> <openai_sse_golden_tests.blood>
const [UP, outFile] = process.argv.slice(2)
const { createSseTranslator, translateAnthropicSseError } = await import(`${UP}/src/proxy/openai.ts`)
const { createResponsesSseTranslator, buildResponsesToolAliases } = await import(`${UP}/src/proxy/openaiResponses.ts`)
// The non-Zed chat loop and the Responses loop of server.ts (13860-13916,
// 14048-14080), copied with their I/O replaced by an output string.
function chatLoop(chunks: Uint8Array[], ctx: any): string {
  let out = ""
  const decoder = new TextDecoder()
  let buffer = ""
  let streamError: Error | null = null
  const translate = createSseTranslator(ctx)
  try {
    for (const value of chunks) {
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split("\n")
      buffer = lines.pop() ?? ""
      for (const line of lines) {
        if (line.startsWith(":")) { out += `${line}\n\n`; continue }
        if (!line.startsWith("data: ")) continue
        const dataStr = line.slice(6).trim()
        if (!dataStr) continue
        let event: Record<string, unknown>
        try { event = JSON.parse(dataStr) as Record<string, unknown> } catch { continue }
        if (typeof event.type !== "string") continue
        const errorChunk = translateAnthropicSseError(event)
        if (errorChunk) { out += `data: ${JSON.stringify(errorChunk)}\n\n`; continue }
        const chunk = translate(event as any)
        if (!chunk) continue
        out += `data: ${JSON.stringify(chunk)}\n\n`
      }
    }
  } catch (err) {
    streamError = err instanceof Error ? err : new Error(String(err))
  } finally {
    if (!streamError) {
      const usageChunk = translate.buildUsageChunk()
      if (usageChunk) out += `data: ${JSON.stringify(usageChunk)}\n\n`
      out += "data: [DONE]\n\n"
    }
  }
  return out
}
function responsesLoop(chunks: Uint8Array[], ctx: any): string {
  let out = ""
  const decoder = new TextDecoder()
  let buffer = ""
  const translate = createResponsesSseTranslator(ctx)
  for (const value of chunks) {
    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split("\n")
    buffer = lines.pop() ?? ""
    for (const line of lines) {
      if (line.startsWith(":")) { out += `${line}\n\n`; continue }
      if (!line.startsWith("data: ")) continue
      const dataStr = line.slice(6).trim()
      if (!dataStr) continue
      let event: Record<string, unknown>
      try { event = JSON.parse(dataStr) as Record<string, unknown> } catch { continue }
      if (typeof event.type !== "string") continue
      for (const emission of translate(event as any)) out += `event: ${emission.event}\ndata: ${JSON.stringify(emission.data)}\n\n`
    }
  }
  return out
}
const enc = new TextEncoder()
const ev = (e: unknown) => `event: x\ndata: ${JSON.stringify(e)}\n\n`
const stream = [
  ": keepalive",
  ev({ type: "message_start", message: { id: "m", usage: { input_tokens: 10, cache_read_input_tokens: 5 } } }),
  "data:   \r\n", "data: {not json}\n", "data: 5\n", "data: {\"type\":3}\n", "garbage line\n", ":comment with crlf\r\n",
  ev({ type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } }),
  ev({ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "ponder é" } }),
  ev({ type: "content_block_stop", index: 0 }),
  ev({ type: "content_block_start", index: 1, content_block: { type: "text", text: "" } }),
  "data: " + JSON.stringify({ type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "héllo 😀 \"q\"\u2028\u0001" } }) + "  \r\n",
  ev({ type: "content_block_stop", index: 1 }),
  ev({ type: "content_block_start", index: 2, content_block: { type: "tool_use", id: "toolu_1", name: "patch", input: {} } }),
  ev({ type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: "{\"input\":" } }),
  ev({ type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: "\"*** x\"}" } }),
  ev({ type: "content_block_stop", index: 2 }),
  ev({ type: "content_block_start", index: 3, content_block: { type: "tool_use", id: "toolu_2", name: "srv__look", input: { a: 1 } } }),
  ev({ type: "content_block_stop", index: 3 }),
  ev({ type: "message_delta", delta: { stop_reason: "max_tokens" }, usage: { output_tokens: 42 } }),
  ev({ type: "error", error: { type: "overloaded_error", message: "busy", retry_after: 2 } }),
  ev({ type: "message_stop" }),
  "data: {\"type\":\"ping\"}",  // no trailing newline: dropped at end of stream
].join("")
const bytes = enc.encode(stream)
function split(every: number): number[][] {
  const out: number[][] = []
  for (let i = 0; i < bytes.length; i += every) out.push([...bytes.slice(i, i + every)])
  return out
}
const aliases = buildResponsesToolAliases([{ type: "custom", name: "patch" }, { type: "namespace", name: "srv", tools: [{ type: "function", name: "look" }] }])
const cases: any[] = []
for (const every of [bytes.length, 7, 1]) {
  const chunks = split(every)
  const u8 = chunks.map(c => new Uint8Array(c))
  for (const tp of [undefined, false]) {
    const ctx = { completionId: "chatcmpl-x", model: "claude-sonnet-5-5", created: 1700000000, thinkingPassthrough: tp, includeUsage: tp === undefined }
    cases.push({ name: `chat, ${every}-byte chunks, thinkingPassthrough ${tp}`, kind: "chat", ctx, chunks, want: chatLoop(u8, ctx) })
  }
  for (const rr of [false, true]) {
    const ctx = { responseId: "resp_x", model: "gpt-5", created: 1700000001, reasoningRequested: rr, toolAliases: aliases }
    cases.push({ name: `responses, ${every}-byte chunks, reasoningRequested ${rr}`, kind: "responses", ctx: { ...ctx, toolAliases: { __map: [...aliases.entries()] } }, chunks, want: responsesLoop(u8, ctx) })
  }
}
const pick = (s: string) => { let h = "#"; while (s.includes('"' + h)) h += "#"; return h }
let out = `namespace blood_meridian.openai

// Generated by gen-sse.ts: the non-Zed chat loop and the Responses loop of
// upstream/src/proxy/server.ts, copied with I/O replaced by a string and run
// under Bun ${Bun.version} over one inner stream cut into chunks of several sizes
// (splitting UTF-8 sequences). Each case holds the client bytes upstream
// writes. Regenerate rather than edit.
`
for (const c of cases) {
  const body = JSON.stringify(c)
  const h = pick(body)
  out += `\ntest "sse ${c.name}" {\n    assert check_sse_case(r${h}"${body}"${h}) == ""\n}\n`
}
await Bun.write(outFile, out)
console.log(cases.length, "cases", bytes.length, "bytes")
