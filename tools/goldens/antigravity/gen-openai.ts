// Golden cases for antigravity_openai.blood: upstream's agOpenai, run with a
// stub /v1/messages handler, deterministic UUIDs and a pinned clock.
// Usage: bun gen-openai.ts <upstream> <antigravity_openai_golden_tests.blood>
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const [UP, outFile] = process.argv.slice(2)
if (!UP || !outFile) throw new Error("usage: bun gen-openai.ts <upstream> <out.blood>")
const B = `${UP}/src/proxy/backends`
// Copies of the two modules that call randomUUID, with node:crypto pointed at
// a shim that counts. The Blood side's AgIds without supplied UUIDs yields
// the same sequence.
const work = mkdtempSync(join(tmpdir(), "agy-openai-"))
writeFileSync(join(work, "crypto-shim.ts"), `export { createHash } from "node:crypto"
let n = 0
export function randomUUID() {
  let i = n++, hex = ""
  for (let k = 0; k < 12; k++) { hex += (i & 15).toString(16); i = Math.floor(i / 16) }
  return "00000000-0000-4000-8000-" + hex
}
export function reset() { n = 0 }
`)
const rewrite = (file: string, out: string) => {
  let text = readFileSync(join(B, file), "utf8")
  text = text.replace(/from ['"]node:crypto['"]/g, `from "./crypto-shim.ts"`)
  text = text.replace(/from ['"]\.\/antigravityOpenaiMedia['"]/g, `from "./antigravityOpenaiMedia.ts"`)
  text = text.replace(/from ['"]\.\/([A-Za-z]+)['"]/g, (_m, name) => `from ${JSON.stringify(`${B}/${name}.ts`)}`)
  text = text.replace(/from ['"]\.\.\/([A-Za-z]+)['"]/g, (_m, name) => `from ${JSON.stringify(`${UP}/src/proxy/${name}.ts`)}`)
  writeFileSync(join(work, out), text)
}
rewrite("antigravityOpenaiMedia.ts", "antigravityOpenaiMedia.ts")
rewrite("antigravityOpenai.ts", "antigravityOpenai.ts")
const shim = await import(join(work, "crypto-shim.ts"))
const { agOpenai } = await import(join(work, "antigravityOpenai.ts"))
const P = await import(`${B}/antigravityProtocol.ts`)
const RS = await import(`${B}/antigravityResponses.ts`)
Date.now = () => 1767225600123

const anthropic = { id: "msg_1", type: "message", role: "assistant", model: "gemini-3-flash", content: [{ type: "text", text: "hi" }, { type: "tool_use", id: "toolu_1", name: "lookup", input: { q: 1 } }], stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: 3, output_tokens: 4 } }
const sse = (events: unknown[]) => events.map(e => `event: ${(e as any).type}\ndata: ${JSON.stringify(e)}\n\n`).join("")
const streamEvents = [
  { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: "gemini-3-flash", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 3, output_tokens: 0 } } },
  { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
  { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hel" } },
  { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "lo" } },
  { type: "content_block_stop", index: 0 },
  { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "toolu_1", name: "lookup", input: {} } },
  { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: "{\"q\":1}" } },
  { type: "content_block_stop", index: 1 },
  { type: "message_delta", delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 7 } },
  { type: "message_stop" },
]

const lines: string[] = []
async function record(name: string, raw: unknown, responses: boolean, headers: Record<string, string> = {}, previous?: { id: string; input: unknown[]; response: Record<string, unknown> }, stream?: string[]) {
  shim.reset()
  const store = new RS.AgResponseStore()
  const scope = RS.agResponseScope(new Headers(headers))
  if (previous) store.put(previous.id, scope, previous.input, previous.response)
  let body: unknown = null
  const messages = async (req: Request) => {
    body = await req.json()
    if (!stream) return Response.json(anthropic)
    return new Response(stream.join(""), { headers: { "content-type": "text/event-stream" } })
  }
  const request = new Request("http://127.0.0.1/v1/x", { method: "POST", headers })
  let expected: string
  try {
    const res: Response = await agOpenai(request, raw, responses, messages, store)
    const text = await res.text()
    const stored = [...(store as any).entries.keys()].filter((k: string) => k !== previous?.id).map((k: string) => [k, store.get(k, scope)])
    expected = "=" + JSON.stringify({ body, status: res.status, text, stored })
  } catch (e) {
    expected = e instanceof P.AntigravityError ? `!${e.status} ${JSON.stringify(e.message)}` : `!E ${JSON.stringify((e as Error).message)}`
  }
  const args = { raw, responses, headers, previous: previous ?? null, stream: stream ?? null }
  const line = `${name}\t${JSON.stringify(args)}\t${expected}`
  if (line.includes("\n")) throw new Error("multi-line: " + name)
  lines.push(line)
}

const tool = { type: "function", function: { name: "lookup", description: "find", parameters: { type: "object", properties: { q: { type: "string" } } } } }
const chat = (extra: Record<string, unknown> = {}) => ({ model: "gemini-3-flash", messages: [{ role: "user", content: "hello" }], ...extra })
const resp = (extra: Record<string, unknown> = {}) => ({ model: "gemini-3-flash", input: "hello", ...extra })
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="

// Chat Completions.
await record("chat", chat(), false)
await record("chat", chat({ tools: [tool], tool_choice: "required", parallel_tool_calls: false, max_tokens: 50, stop: "END", reasoning_effort: "high" }), false)
await record("chat", chat({ tools: [tool], tool_choice: { type: "function", function: { name: "lookup" } }, stop: ["a", "b"], temperature: 0.2, n: 1, store: false, user: "u" }), false)
await record("chat", chat({ tools: [tool], tool_choice: "none", parallel_tool_calls: false }), false)
await record("chat", chat({ messages: [{ role: "system", content: "sys" }, { role: "user", content: [{ type: "text", text: "look" }, { type: "image_url", image_url: { url: "https://example.com/a.png", detail: "high" } }, { type: "image_url", image_url: { url: `data:image/png;base64,${png}` } }] }] }), false)
await record("chat", chat({ messages: [{ role: "user", content: [{ type: "input_audio", input_audio: { data: "UklGRg==", format: "wav" } }, { type: "text", text: "transcribe" }] }] }), false)
await record("chat", chat({ messages: [{ role: "user", content: "q" }, { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "lookup", arguments: "{\"q\":\"x\"}" } }] }, { role: "tool", tool_call_id: "c1", content: "result" }, { role: "user", content: "and?" }], tools: [tool] }), false)
await record("chat", chat({ messages: [{ role: "user", content: "q" }, { role: "assistant", content: "", tool_calls: [{ id: "c1", type: "function", function: { name: "lookup", arguments: "{}" } }] }, { role: "tool", tool_call_id: "c1", content: "r" }], tools: [tool] }), false)
await record("chat", chat({ stream: true, stream_options: { include_usage: true } }), false, {}, undefined, [sse(streamEvents)])
await record("chat", chat({ stream: true }), false, {}, undefined, [sse(streamEvents).slice(0, 300), sse(streamEvents).slice(300)])
await record("chat", chat({ stream: true }), false, {}, undefined, [sse(streamEvents.slice(0, 3))])
await record("chat", chat({ stream: true }), false, {}, undefined, [sse([{ type: "error", error: { type: "overloaded_error", message: "busy" } }])])
await record("chat", chat({ response_format: { type: "json_schema", json_schema: { name: "x", schema: { type: "object" } } } }), false)
// Chat validation failures.
await record("chat", { model: "m" }, false)
await record("chat", chat({ messages: [] }), false)
await record("chat", chat({ logprobs: true }), false)
await record("chat", chat({ n: 2 }), false)
await record("chat", chat({ messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "http://x" } }] }] }), false)
await record("chat", chat({ messages: [{ role: "user", content: [{ type: "file", file: {} }] }] }), false)
await record("chat", chat({ messages: [{ role: "assistant", tool_calls: [{ id: "c", type: "function", function: { name: "f", arguments: "[1]" } }] }] }), false)
await record("chat", chat({ messages: [{ role: "developer", content: "x" }] }), false)
await record("chat", chat({ tools: [{ type: "function", function: { name: "f", extra: 1 } }] }), false)
await record("chat", chat({ max_tokens: 0, max_completion_tokens: 1.5 }), false)
await record("chat", chat({ tool_choice: "sometimes" }), false)
await record("chat", chat({ messages: [{ role: "user", content: [{ type: "input_audio", input_audio: { data: "x", format: "ogg" } }] }] }), false)
// Responses.
const rtools = [{ type: "function", name: "lookup", parameters: { type: "object" } }, { type: "custom", name: "apply_patch", format: { type: "grammar", syntax: "lark", definition: "start: \"a\"" } }, { type: "namespace", name: "fs", tools: [{ type: "function", name: "read" }, { type: "custom", name: "write", format: { type: "grammar", syntax: "regex", definition: "w+" } }] }]
await record("responses", resp(), true)
await record("responses", resp({ instructions: "be kind", tools: rtools, tool_choice: { type: "custom", name: "apply_patch" }, parallel_tool_calls: false, metadata: { a: "b" }, reasoning: { effort: "minimal" }, store: false }), true)
await record("responses", resp({ tools: rtools, tool_choice: { type: "function", name: "read", namespace: "fs" } }), true, { authorization: "Bearer sk-test" })
await record("responses", resp({ tools: rtools, tool_choice: "required" }), true, { "x-api-key": "key-1" })
await record("responses", resp({ input: [{ role: "developer", content: "dev" }, { type: "message", role: "user", content: [{ type: "input_text", text: "see" }, { type: "input_image", image_url: "https://example.com/i.png" }, { type: "input_file", file_data: "data:application/pdf;base64,JVBERi0=", filename: "a.pdf" }, { type: "input_audio", input_audio: { data: "AAAA", format: "mp3" } }] }] }), true)
await record("responses", resp({ input: [{ role: "user", content: "q" }, { type: "function_call", call_id: "c1", name: "lookup", arguments: "{\"q\":1}" }, { type: "function_call_output", call_id: "c1", output: [{ type: "input_text", text: "res" }, { type: "input_image", image_url: `data:image/png;base64,${png}` }] }, { type: "custom_tool_call", call_id: "c2", name: "apply_patch", input: "a" }, { type: "custom_tool_call_output", call_id: "c2", output: "done" }], tools: rtools }), true)
await record("responses", resp({ text: { format: { type: "json_schema", name: "out", schema: { type: "object", properties: { a: { type: "number" } } } } } }), true)
await record("responses", resp({ prompt_cache_key: "thread-1", client_metadata: { "x-codex-turn-metadata": "{\"thread_id\":\"t9\"}" } }), true, { "x-codex-turn-metadata": "{\"thread_id\":\"t7\",\"thread_source\":\"user\"}" })
await record("responses", resp({ previous_response_id: "resp_prev", input: [{ role: "user", content: "again" }] }), true, {}, { id: "resp_prev", input: [{ role: "user", content: "first" }], response: { id: "resp_prev", output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "one" }] }] } })
await record("responses", resp({ previous_response_id: "resp_bad" }), true, {}, { id: "resp_bad", input: [], response: { id: "resp_bad", output: [{ type: "reasoning", summary: [] }] } })
await record("responses", resp({ stream: true }), true, {}, undefined, [sse(streamEvents)])
await record("responses", resp({ stream: true, store: false }), true, {}, undefined, [sse(streamEvents)])
// Responses validation failures.
await record("responses", resp({ tools: [{ type: "function", name: "a" }, { type: "function", name: "a" }] }), true)
await record("responses", resp({ tools: [{ type: "custom", name: "x" }, { type: "namespace", name: "", tools: [{ type: "custom", name: "x" }] }] }), true)
await record("responses", resp({ input: [{ type: "reasoning", summary: [] }] }), true)
await record("responses", resp({ input: [{ role: "user", content: [{ type: "input_file", file_data: "notdata" }] }] }), true)
await record("responses", resp({ input: [{ role: "user", content: [{ type: "input_file", file_data: "data:image/png;base64,AAAA" }] }] }), true)
await record("responses", resp({ previous_response_id: "" }), true)
await record("responses", resp({ include: ["other"] }), true)
await record("responses", resp({ background: true }), true)
await record("responses", resp({ truncation: "auto" }), true)
await record("responses", resp({ input: [{ type: "function_call", call_id: "c", name: "f", arguments: "{bad" }] }), true)

const pick = (s: string) => { let h = "#"; while (s.includes('"' + h)) h += "#"; return h }
const body = lines.join("\n")
await Bun.write(outFile, `namespace blood_meridian.antigravity

// Generated by tools/goldens/antigravity/gen-openai.ts against Bun ${Bun.version}:
// upstream's agOpenai with a stub /v1/messages handler. Each line is
// \`kind<TAB>args JSON<TAB>expected\`; expected is \`=\` and
// {body, status, text, stored}, or \`!\` and the error.

const AG_OPENAI_CASES: str = r${pick(body)}"${body}"${pick(body)}
`)
console.log(lines.length, "openai cases")
