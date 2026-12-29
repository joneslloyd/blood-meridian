// Golden cases for the Blood port of upstream's Antigravity backend logic.
// Every expected value comes from upstream's own functions, called on
// synthetic inputs. Usage: bun gen.ts <upstream> <antigravity_golden_tests.blood>
const [UP, outFile] = process.argv.slice(2)
if (!UP || !outFile) throw new Error("usage: bun gen.ts <upstream> <out.blood>")
const B = `${UP}/src/proxy/backends`
const P = await import(`${B}/antigravityProtocol.ts`)
const H = await import(`${B}/antigravityHistory.ts`)
const T = await import(`${B}/antigravityTokens.ts`)
const C = await import(`${B}/antigravityColdTrim.ts`)
const S = await import(`${B}/antigravityStops.ts`)
const R = await import(`${B}/antigravityReplay.ts`)
const N = await import(`${B}/antigravityNative.ts`)
const X = await import(`${B}/antigravityProcess.ts`)
const U = await import(`${B}/antigravityUrl.ts`)
const M = await import(`${B}/antigravityMedia.ts`)
const SC = await import(`${B}/antigravitySchema.ts`)
const J = await import(`${B}/antigravityJobs.ts`)
const RS = await import(`${B}/antigravityResponses.ts`)

const tables = new Map<string, string[]>()
// Long runs of a repeated unit become {"__rep": [segment...]} with
// [unit, count] runs, so large synthetic inputs stay small.
const segments = (s: string): unknown => {
  const out: unknown[] = []
  let lit = "", i = 0
  while (i < s.length) {
    let best: [number, number] | undefined
    for (let p = 1; p <= 8 && i + p <= s.length; p++) {
      const unit = s.slice(i, i + p)
      let n = 1
      while (s.startsWith(unit, i + n * p)) n++
      if (n * p >= 24 && (!best || n * p > best[0] * best[1])) best = [p, n]
    }
    if (best) {
      if (lit) { out.push(lit); lit = "" }
      out.push([s.slice(i, i + best[0]), best[1]])
      i += best[0] * best[1]
    } else { lit += s[i]; i++ }
  }
  if (lit) out.push(lit)
  return out.length === 1 && typeof out[0] === "string" ? out[0] : { __rep: out }
}
const pack = (v: unknown): unknown => typeof v === "string" ? segments(v) : Array.isArray(v) ? v.map(pack) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, pack(x)])) : v
const HASHED = new Set(["HISTORY", "LIMIT"])
const digest = (text: string) => new Bun.CryptoHasher("sha256").update(text).digest("hex")
const add = (table: string, fn: string, args: unknown, expected: string) => {
  if (HASHED.has(table) && expected.startsWith("=")) expected = "#" + digest(expected.slice(1)) + " " + Buffer.byteLength(expected.slice(1))
  const line = `${fn}\t${JSON.stringify(pack(args))}\t${expected}`
  if (line.includes("\n")) throw new Error("multi-line case: " + line)
  if (!tables.has(table)) tables.set(table, [])
  tables.get(table)!.push(line)
}
const failure = (e: unknown) => {
  if (e instanceof P.AntigravityError) return `!${e.status} ${JSON.stringify(e.message)}`
  return `!E ${JSON.stringify((e as Error).message)}`
}
const run = (table: string, fn: string, args: unknown, f: () => unknown) => {
  let expected: string
  try { expected = "=" + JSON.stringify(f() ?? null) } catch (e) { expected = failure(e) }
  add(table, fn, args, expected)
}
/** A parsed request in a form the Blood side can rebuild: the JSON and its marks. */
const shape = (request: any) => ({
  request,
  steering: request.messages.flatMap((m: any, i: number) => Array.isArray(m.content) ? m.content.flatMap((b: any, j: number) => P.isSyntheticSteering(b) ? [[i, j]] : []) : []),
})

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------
const user = (content: unknown) => ({ role: "user", content })
const asst = (content: unknown) => ({ role: "assistant", content })
const sys = (content: unknown) => ({ role: "system", content })
const base = (extra: Record<string, unknown> = {}) => ({ model: "gemini-3-flash", messages: [user("hello")], ...extra })
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="
const tool = (name: string, extra: Record<string, unknown> = {}) => ({ name, description: `tool ${name}`, input_schema: { type: "object", properties: { q: { type: "string" } } }, ...extra })
const use = (id: string, name = "lookup", input: unknown = { q: "x" }) => ({ type: "tool_use", id, name, input })
const result = (id: string, content: unknown = "ok", extra: Record<string, unknown> = {}) => ({ type: "tool_result", tool_use_id: id, content, ...extra })

const requests: Array<[unknown, boolean, string[] | null]> = []
const req = (value: unknown, adapt = false, models: string[] | null = null) => requests.push([value, adapt, models])

// Valid shapes.
req(base())
req(base({ system: "be brief", max_tokens: 100, stream: true, temperature: 0.5, top_p: 1, top_k: 3, extra_field: { a: 1 }, "10": 1 }))
req(base({ system: [{ type: "text", text: "a", cache_control: { type: "ephemeral" } }, { type: "text", text: "b" }] }))
req(base({ messages: [user([{ text: "t", type: "text", cache_control: {} }])] }))
req(base({ tools: [tool("lookup"), tool("other", { type: "custom", cache_control: {} })], tool_choice: { type: "auto" } }))
req(base({ tools: [tool("lookup")], tool_choice: { type: "any", disable_parallel_tool_use: true } }))
req(base({ tools: [tool("lookup")], tool_choice: { type: "tool", name: "lookup" } }))
req(base({ tools: [tool("lookup")], tool_choice: { type: "none" } }))
req(base({ messages: [user("q"), asst([{ type: "text", text: "  calling  " }, use("t1")]), user([result("t1"), { type: "text", text: "next" }])], tools: [tool("lookup")] }))
req(base({ messages: [user("q"), asst([use("t1"), use("t2")]), user([result("t1", [{ type: "text", text: "a" }, { type: "image", source: { type: "base64", media_type: "image/png", data: png } }]), result("t2", "b", { is_error: true })])], tools: [tool("lookup")] }))
req(base({ messages: [user([{ type: "image", source: { type: "url", url: "https://example.com/a.png" } }, { type: "text", text: "what" }])] }))
req(base({ messages: [user([{ type: "image", source: { type: "url", url: "  https://example.com/a.png  " } }, { type: "text", text: "what" }])] }))
req(base({ messages: [user([{ type: "document", title: "t", source: { type: "text", media_type: "text/plain", data: "doc" } }, { type: "text", text: "read" }])] }))
req(base({ messages: [user([{ type: "audio", source: { type: "base64", media_type: "audio/wav", data: "UklGRg==" } }])] }))
req(base({ messages: [user([{ type: "video", source: { type: "base64", media_type: "video/mp4", data: "AAAA" } }])] }))
req(base({ output_format: { type: "json_schema", schema: { type: "object" } } }))
req(base({ output_config: { effort: "high" }, output_format: { type: "json_schema", schema: { type: "object" } } }))
req(base({ meridian_session_key: "s1", meridian_tool_grammars: { g: { syntax: "regex", definition: "a+" } } }))
req(base({ stop_sequences: ["END", "STOP"] }))
req(base({ thinking: { type: "adaptive", display: "omitted", extra: 1 } }))
req(base({ thinking: { type: "disabled" } }))
// Normalisation.
req(base({ messages: [sys("rules"), user("hi")] }))
req(base({ messages: [sys(" \n\t "), user("hi")] }))
req(base({ messages: [sys("one"), sys("two"), user([{ type: "text", text: "x" }])] }))
req(base({ messages: [user("q"), asst([use("t1")]), sys("mid"), user([result("t1")])], tools: [tool("lookup")] }))
req(base({ messages: [user("q"), sys("late")] }))
req(base({ messages: [sys([{ type: "text", text: "a" }, { type: "tool_addition", tools: ["x"] }, { type: "tool_reference", tool_name: "grep" }])] }))
req(base({ messages: [sys([{ type: "image", source: {} }]), user("hi")] }))
req(base({ messages: [sys([{ type: "thinking", thinking: "x" }]), user("hi")] }))
req(base({ messages: [sys([5]), user("hi")] }))
req(base({ messages: [sys(5), user("hi")] }))
req(base({ messages: [user([{ type: "thinking", thinking: "t" }, { type: "redacted_thinking", data: "d" }, { type: "text", text: "kept" }])] }))
req(base({ messages: [user([{ type: "thinking", thinking: "t" }]), asst("a"), user("b")] }))
req(base({ messages: [user([{ type: "thinking", thinking: "t" }])] }))
req(base({ messages: [user("a"), asst([{ type: "thinking", thinking: "t" }]), user("b")] }))
req(base({ messages: [user([{ type: "server_tool_use", id: "s", name: "web_search", input: { q: 1 }, cache_control: {} }, { type: "tool_reference", tool_name: "grep" }, { type: "custom_block", "2": "two", a: [1, 2] }, "plain", 7, { type: 3 }])] }))
req(base({ messages: [user([{ type: "x", big: "é😀".repeat(7000) }])] }))
req(base({ messages: [user("q"), asst([use("t1")]), user([result("t1", [{ type: "thinking", thinking: "t" }, { type: "web_search_result", url: "u" }, { type: "tool_result", tool_use_id: "z" }])])], tools: [tool("lookup")] }))
// Tools normalisation.
req(base({ tools: [{ name: "mcp__srv__fn" }, tool("lookup")] }))
req(base({ tools: [{ type: "web_search_20250305", name: "web_search" }, tool("lookup")], tool_choice: { type: "tool", name: "web_search", disable_parallel_tool_use: true } }))
req(base({ tools: [{ type: "web_search_20250305", name: "web_search" }], tool_choice: { type: "any" } }))
req(base({ tools: [{ type: "web_search_20250305", name: "web_search" }], tool_choice: { type: "any", extra: 1 } }))
req(base({ tools: [{ type: "web_fetch", name: "fetch" }, { type: "code_execution_2025", name: "code" }, { type: "advisor_x", name: "adv" }, { type: "tool_search_tool_regex", name: "ts" }] }))
req(base({ tools: [{ type: "web_searchx", name: "w" }] }))
req(base({ tools: [{ type: "web_search_1", name: "bad name" }] }))
req(base({ tools: [{ type: "web_search_1", name: "w", description: 5 }] }))
req(base({ tools: [{ type: "bash_20250124", name: "bash" }] }))
req(base({ tools: [{ type: "web_search_1", name: "w" }, { type: "web_search_1", name: "w" }] }))
req(base({ tools: [{ name: "wf", input_schema: { type: "object", properties: { list: { type: "array" }, nested: { type: "object", properties: { deep: { type: "array", items: [{ type: "array" }] } } }, data: { const: { type: "array" }, enum: [{ type: "array" }], default: { type: "array" } } }, anyOf: [{ type: "array" }], additionalProperties: { type: "array" }, $defs: { x: { type: "array" } } } }] }))
req(base({ tools: [{ name: "wf", input_schema: { type: "array" } }], tool_choice: { type: "tool", name: "wf" } }))
// Validation failures.
req(null)
req(5)
req({})
req(base({ model: "" }))
req(base({ model: "-bad" }))
req(base({ model: "x".repeat(201) }))
req(base({ model: 5 }))
req(base({ model: [] }))
req(base({ messages: [] }))
req(base({ messages: "hi" }))
req(base({ messages: [{ role: "tool", content: "x" }] }))
req(base({ messages: [user(5)] }))
req(base({ messages: [user([{ type: "image", source: {} }])] }))
req(base({ messages: [user([{ type: "image", source: { type: "url", url: "http://example.com/x" } }])] }))
req(base({ messages: [user([{ type: "image", source: { type: "url", url: "not a url" } }])] }))
req(base({ messages: [user([{ type: "image", source: { type: "base64", media_type: "image/png", data: "abc" } }])] }))
req(base({ messages: [user([{ type: "image", source: { type: "base64", media_type: "image/bmp", data: "abc*" } }])] }))
req(base({ messages: [user([{ type: "image", source: { type: "base64", media_type: "image/png", data: "QUJD=", extra: 1 } }])] }))
req(base({ messages: [user([{ type: "document", source: { type: "url", url: "https://x" } }])] }))
req(base({ messages: [user([{ type: "tool_use", id: "x" }])] }))
req(base({ tools: [{ name: "custom_no_schema" }] }))
req(base({ tools: [{ name: "bad_schema", input_schema: [] }] }))
req(base({ tools: [{ name: "bad name!", input_schema: {} }] }))
req(base({ tools: "x" }))
req(base({ tools: [tool("a"), tool("a")] }))
req(base({ tool_choice: { type: "tool", name: "missing" } }))
req(base({ tool_choice: { type: "any" } }))
req(base({ tool_choice: { type: "auto", extra: true } }))
req(base({ tool_choice: { type: "weird" } }))
req(base({ tool_choice: "auto" }))
req(base({ max_tokens: 0 }))
req(base({ max_tokens: 1.5 }))
req(base({ max_tokens: -2.5 }))
req(base({ max_tokens: 1e300 }))
req(base({ max_tokens: "10" }))
req(base({ temperature: "hot" }))
req(base({ stream: "yes" }))
req(base({ stop_sequences: ["", "a", "b", "c", "d"] }))
req(base({ stop_sequences: "END" }))
req(base({ system: 5 }))
req(base({ system: [{ type: "image", source: {} }] }))
req(base({ betas: ["x"] }))
req(base({ betas: null }))
req(base({ output_format: { type: "json_schema", schema: {} }, output_config: { format: { type: "json_schema", schema: {} } } }))
req(base({ output_config: { effort: "ultra" } }))
req(base({ output_config: { verbosity: "low" } }))
req(base({ output_format: { type: "text" } }))
req(base({ thinking: { type: "enabled", budget_tokens: 1000 } }))
req(base({ thinking: { type: "enabled", budget_tokens: 0 } }))
req(base({ thinking: { type: "enabled", budget_tokens: 2.5 } }))
req(base({ thinking: { type: "enabled" } }))
req(base({ thinking: { type: "magic" } }))
req(base({ meridian_tool_grammars: Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`g${i}`, { syntax: "regex", definition: "a" }])) }))
req(base({ meridian_tool_grammars: { g: { syntax: "peg", definition: 5 } } }))
req(base({ meridian_session_key: "k".repeat(513) }))
req(base({ messages: [asst("only assistant")] }))
req(base({ messages: [user("")] }))
req(base({ messages: [user("   ")] }))
req(base({ messages: [user([{ type: "text", text: "  " }, { type: "text", text: "" }])] }))
req(base({ messages: [user("q"), asst([use("t1")]), user("no result")], tools: [tool("lookup")] }))
req(base({ messages: [user("q"), asst([use("t1"), use("t1")]), user([result("t1")])] }))
req(base({ messages: [user("q"), asst([use("")]), user([result("")])] }))
req(base({ messages: [user([result("ghost")])] }))
req(base({ messages: [user("q"), asst([use("t1")]), user([result("t1"), result("t1")])] }))
req(base({ messages: [user("q"), asst([use("t1"), use("t2")]), user([result("t1"), { type: "text", text: "x" }])] }))
req(base({ messages: [user("q"), asst([use("t1")]), asst("x"), user("y")] }))
req(base({ messages: [user([use("t1")]), user("y")] }))
// Effort and thinking budgets.
const models = ["gemini-3-flash-low", "gemini-3-flash-medium", "gemini-3-flash-high", "claude-opus-5-5-high", "claude-opus-5-5-low"]
for (const m of [null, models, ["gemini-3-flash-high"], []] as const) {
  req(base({ output_config: { effort: "low" } }), false, m as any)
  req(base({ output_config: { effort: "minimal" } }), false, m as any)
  req(base({ output_config: { effort: "max" } }), false, m as any)
  req(base({ output_config: { effort: "xhigh" } }), false, m as any)
  req(base({ model: "gemini-3-flash-high", output_config: { effort: "low" } }), false, m as any)
  req(base({ model: "claude-opus-5-5", output_config: { effort: "high" } }), false, m as any)
  req(base({ model: "claude-opus-5-5", output_config: { effort: "xhigh" } }), false, m as any)
  req(base({ model: "claude-opus-5-5-high", output_config: { effort: "high" } }), false, m as any)
  req(base({ model: "claude-opus-5-5-high", output_config: { effort: "low" } }), false, m as any)
  req(base({ thinking: { type: "enabled", budget_tokens: 1000, display: "summarized" } }), true, m as any)
  req(base({ thinking: { type: "enabled", budget_tokens: 5000 } }), true, m as any)
  req(base({ thinking: { type: "enabled", budget_tokens: 9000 }, output_config: { effort: "high" } }), true, m as any)
  req(base({ thinking: { type: "enabled", budget_tokens: 9000 }, output_config: { effort: "low" } }), true, m as any)
  req(base({ model: "gemini-3-flash-low", thinking: { type: "enabled", budget_tokens: 9000 } }), true, m as any)
  req(base({ model: "claude-opus-5-5", thinking: { type: "enabled", budget_tokens: 9000 } }), true, m as any)
  req(base({ model: "gemini--high", output_config: { effort: "high" } }), false, m as any)
}
for (const [value, adapt, models] of requests) {
  run("PARSE", "parse", [value, adapt, models], () => {
    const out = P.parseAgRequestWithMeta(value, adapt, models ?? undefined)
    return { ...shape(out.request), dropped: out.droppedTools }
  })
}

// classifyAgFailure.
for (const message of ["INVALID_ARGUMENT: bad", "Rate limit hit", "rate-limit", "RATELIMIT", "rate\nlimit", "quota exceeded; retry after 30s", "RESOURCE_EXHAUSTED retry in: 0", "Too Many Requests retry-after=999999", "HTTP 429", "x429y", "retry in 5 seconds 429", "Unauthenticated", "Sign in required", "sign-in required", "token expired", "overloaded", "Service Unavailable", "status 503", "529!", "boom", ""]) {
  run("MISC", "classify", [message], () => { const e = P.classifyAgFailure(message); return { message: e.message, status: e.status, type: e.type, retryAfter: e.retryAfter ?? null } })
}

// stable().
for (const value of [null, 1.5, "s", [1, { b: 1, a: [2, { d: 1, c: 2 }] }], { "b": 1, "B": 2, "a": 3, "A": 4, "_x": 5, "-y": 6, "10": 7, "2": 8, "a b": 9, "ab": 10, "aB": 11, "Ab": 12, "$k": 13, "~k": 14 }]) {
  run("MISC", "stable", [value], () => P.stable(value))
}

// Keys, rendering and the prompt limit on parsed requests.
const renderable: unknown[] = [
  base(),
  base({ system: "sys", max_tokens: 50, tools: [tool("lookup")], output_format: { type: "json_schema", schema: { type: "object", properties: { a: { type: "string" } } } } }),
  base({ tools: [tool("lookup"), tool("meridian_parallel")], tool_choice: { type: "tool", name: "lookup" } }),
  base({ tools: [tool("lookup")], tool_choice: { type: "any", disable_parallel_tool_use: true } }),
  base({ tools: [tool("lookup")], tool_choice: { type: "none" } }),
  base({ messages: [user("q"), asst([{ type: "text", text: "  calling  " }, use("t1")]), user([result("t1")]), asst(" done "), user("thanks")], tools: [tool("lookup")] }),
  base({ messages: [sys("steer"), user("q")] }),
]
for (const value of renderable) {
  const request = P.parseAgRequest(value)
  for (const [native, options] of [[[], {}], [["browser_click_element", "wait"], { continuation: true }], [[], { omitted: true, contractPrimed: true }]] as const) {
    run("RENDER", "render", [value, native, options], () => P.renderAgPrompt(request, [...native], options))
  }
  run("MISC", "keys", [value], () => ({ history: P.historyKey(request.messages), exact: P.exactHistoryKey(request.messages), contract: P.contractKey(request), images: P.hasAgImages(request.messages), forced: P.forcedAgTool(request), latest: P.latestTypedRequest(request.messages), system: P.agSystemText(request), parallel: P.parallelAgTool(request) ?? null }))
}
// Large requests for renderAgPromptWithinLimit.
const big = (n: number, ch = "x") => ch.repeat(n)
const limitCases: Array<[unknown, number]> = [
  [base({ messages: [user(big(5000)), asst(big(5000)), user("now")] }), 6000],
  [base({ messages: [user(big(5000)), asst(big(5000)), user("now")] }), 3000],
  [base({ messages: [user("q"), asst([use("t1", "lookup", { q: big(12000), n: [big(3000), 5] })]), user([result("t1", big(15000))]), asst("ok"), user("next")], tools: [tool("lookup")] }), 9000],
  [base({ messages: [user("q"), asst([use("t1")]), user([result("t1", [{ type: "text", text: big(30000, "é") }, { type: "text", text: "short" }])])], tools: [tool("lookup")] }), 20000],
  [base({ messages: [user(big(3000, "😀")), asst("a"), sys(big(4000)), user("go")] }), 9000],
  [base({ messages: [user(big(50000))] }), 9000],
  [base({ messages: [user("hi")] }), 0],
  [base({ messages: [user("q"), asst([use("t1")]), user([result("t1", big(9000))]), asst([use("t2")]), user([result("t2", big(9000)), { type: "text", text: "and this" }])], tools: [tool("lookup")] }), 12000],
]
for (const [value, limit] of limitCases) {
  const request = P.parseAgRequest(value)
  run("LIMIT", "within_limit", [value, [], "\n\nSUFFIX", limit], () => P.renderAgPromptWithinLimit(request, [], "\n\nSUFFIX", limit))
}
for (const [text, keep, min] of [["abcdef", 1, 3], [big(30), 5, 10], ["😀".repeat(20), 3, 10], ["a😀b".repeat(10), 2, 5], ["short", 0, 200], [big(300), 0, 200]] as const) {
  run("MISC", "omit_middle", [text, keep, min], () => { return P.omitAgMessage({ role: "user", content: text }, "text", keep, min).content })
}
for (const env of [{}, { MERIDIAN_AGY_MAX_TOOL_CALLS: "" }, { MERIDIAN_AGY_MAX_TOOL_CALLS: "12" }, { MERIDIAN_AGY_MAX_TOOL_CALLS: " 0x10 " }, { MERIDIAN_AGY_MAX_TOOL_CALLS: "0" }, { MERIDIAN_AGY_MAX_TOOL_CALLS: "1.5" }, { MERIDIAN_AGY_MAX_TOOL_CALLS: "65537" }, { MERIDIAN_AGY_MAX_TOOL_CALLS: "abc" }]) {
  run("MISC", "tool_call_limit", [env], () => P.agClientToolCallLimit(env))
}
for (const env of [{}, { MERIDIAN_AGY_MAX_PROMPT_BYTES: "" }, { MERIDIAN_AGY_MAX_PROMPT_BYTES: "0" }, { MERIDIAN_AGY_MAX_PROMPT_BYTES: "5000" }, { MERIDIAN_AGY_MAX_PROMPT_BYTES: "-1" }, { MERIDIAN_AGY_MAX_PROMPT_BYTES: "1e3" }, { MERIDIAN_AGY_MAX_PROMPT_BYTES: "x" }]) {
  run("MISC", "prompt_byte_limit", [env], () => P.agPromptByteLimit(env))
}

// ---------------------------------------------------------------------------
// Tokens, stops, limits and history
// ---------------------------------------------------------------------------
for (const text of ["", "abc", "é", "日本語", "😀", "aé日😀", "x".repeat(10), "\u07ff\u0800", "ascii and ünïcödé 漢字 🎉"]) {
  run("MISC", "token_weight", [text], () => [T.agTextTokenWeight(text), T.estimateAgTextTokens(text)])
}
for (const value of [base(), base({ messages: [user([{ type: "image", source: { type: "base64", media_type: "image/png", data: png } }, { type: "document", source: { type: "text", media_type: "text/plain", data: "plain doc" } }, { type: "document", source: { type: "base64", media_type: "text/plain", data: "aGVsbG8g4pyTIHdvcmxk" } }, { type: "document", source: { type: "base64", media_type: "application/pdf", data: "JVBERi0=" } }, { type: "audio", source: { type: "base64", media_type: "audio/wav", data: "UklGRg==" } }, { type: "text", text: "q" }])] }), base({ messages: [user("q"), asst([use("t1")]), user([result("t1", [{ type: "image", source: { type: "base64", media_type: "image/png", data: png } }, { type: "text", text: "r" }])])], tools: [tool("lookup")] })]) {
  for (const [cont, native, suffix] of [[false, [], ""], [true, ["wait"], "\nSUFFIX"]] as const) {
    run("MISC", "estimate_tokens", [value, cont, native, suffix], () => T.estimateAgTokens(P.parseAgRequest(value), cont, [...native], suffix))
  }
}
for (const [stops, chunks] of [[["END"], ["hello E", "N", "D world"]], [["END", "STOP"], ["aSTO", "Pb", "END"]], [["ab", "b"], ["xa", "b"]], [["😀!"], ["hi 😀", "?", "😀!"]], [["abc"], ["a", "b", "x", "abc"]], [[""], ["x"]], [["long-stop"], ["long-sto"]]] as const) {
  run("MISC", "stops", [stops, chunks], () => { const st = new S.AgTextStops([...stops]); const out = chunks.map(c => st.push(c)); return { out, flush: st.flush(), matched: st.matched ?? null } })
}
for (const env of [{}, { MERIDIAN_AGY_CHUNKED_HISTORY: "1" }, { MERIDIAN_AGY_CHUNKED_HISTORY: "0" }, { MERIDIAN_AGY_CHUNKED_HISTORY: "yes" }, { MERIDIAN_AGY_MAX_CONTEXT_TOKENS: "200000" }, { MERIDIAN_AGY_MAX_CONTEXT_TOKENS: "0" }, { MERIDIAN_AGY_MAX_CONTEXT_TOKENS: "" }, { MERIDIAN_AGY_HISTORY_STEP_BYTES: "190001" }, { MERIDIAN_AGY_MAX_STEP_TOKENS: "1e3" }, { MERIDIAN_AGY_HISTORY_MAX_STEPS: "64", MERIDIAN_AGY_HISTORY_STEP_BYTES: "1000" }, { MERIDIAN_AGY_HISTORY_MAX_STEPS: "2.5" }]) {
  run("MISC", "history_limits", [env], () => { const l = H.agHistoryLimits(env); return { chunked: l.chunked, allowSplit: l.allowSplit, stepBytes: l.stepBytes, stepTokens: l.stepTokens, maxSteps: l.maxSteps, budget: [l.contextBudget("gemini-3-flash-high"), l.contextBudget("gemini-4-neon-low")] } })
}
for (const model of ["gpt-oss-120b-medium", "claude-sonnet-4-6", "claude-opus-4-6-thinking", "gemini-3.8-flash-high", "gemini-4-carbon-xhigh", "gemini-4-carbon", "gemini-3.8-flashxhigh", "other"]) {
  run("MISC", "context_budget", [model], () => H.agContextBudget(model))
}
for (const [prompt, limit, tokens] of [["abc", 2, 10], ["abc", 0, 10], ["日本語日本語", 100, 5], ["ok", 10, 52000]] as const) {
  run("MISC", "assert_step", [prompt, limit, tokens], () => H.assertAgStep(prompt, limit, tokens))
}
const longTurns = (n: number, size: number) => {
  const ms: unknown[] = []
  for (let i = 0; i < n; i++) {
    ms.push(user(`question ${i} ` + "q".repeat(size)))
    ms.push(asst([{ type: "text", text: `calling ${i}` }, use(`t${i}`, "lookup", { q: "a".repeat(size) })]))
    ms.push(user([result(`t${i}`, "r".repeat(size * 2))]))
    ms.push(asst(`answer ${i} ` + "z".repeat(size)))
  }
  return ms
}
const historyCases: Array<[unknown, number, number, number]> = [
  [base({ messages: [...longTurns(6, 1500), user("final question")], tools: [tool("lookup")] }), 12000, 12, 52000],
  [base({ messages: [...longTurns(6, 1500), user("final question")], tools: [tool("lookup")] }), 12000, 3, 52000],
  [base({ messages: [...longTurns(3, 9000), user("final")], tools: [tool("lookup")] }), 15000, 12, 52000],
  [base({ messages: [...longTurns(4, 1000), sys("steer"), user("final")], tools: [tool("lookup")] }), 9000, 12, 3000],
  [base({ messages: [...longTurns(2, 500), user("small")], tools: [tool("lookup")] }), 190000, 12, 52000],
]
for (const [value, limit, maxSteps, tokens] of historyCases) {
  const request = P.parseAgRequest(value)
  run("HISTORY", "plan_history", [value, ["wait"], "\nSFX", limit, maxSteps, tokens], () => H.planAgHistory(request, ["wait"], "\nSFX", limit, maxSteps, tokens))
  run("HISTORY", "plan_split", [value, [], "", limit, maxSteps, tokens, false], () => H.planAgSplit(request, [], "", limit, maxSteps, tokens, false))
  for (const bytes of [0, limit, Math.floor(limit / 2)]) {
    run("HISTORY", "cold_trim", [value, [], "", bytes, tokens], () => C.renderAgColdTrim(request, [], "", { bytes, tokens, estimateTokens: T.estimateAgTextTokens }))
  }
}
run("HISTORY", "plan_split", [base({ system: "S".repeat(30000), tools: Array.from({ length: 30 }, (_, i) => tool(`t${i}`, { description: "d".repeat(900) })), messages: [user("x".repeat(25000))] }), [], "", 12000, 12, 4000, true], () => H.planAgSplit(P.parseAgRequest(base({ system: "S".repeat(30000), tools: Array.from({ length: 30 }, (_, i) => tool(`t${i}`, { description: "d".repeat(900) })), messages: [user("x".repeat(25000))] })), [], "", 12000, 12, 4000, true))

// ---------------------------------------------------------------------------
// Native tools, hook commands, addresses, schemas
// ---------------------------------------------------------------------------
for (const [b, sa] of [[false, false], [true, false], [false, true], [true, true]]) run("MISC", "native_tools", [b, sa], () => N.agNativeTools({ allowNativeBrowser: b, allowNativeSubagents: sa }))
const allowed = N.agNativeTools({ allowNativeBrowser: true, allowNativeSubagents: true })
for (const [name, args, browser, subagents] of [
  ["open_browser_url", { url: "https://x" }, true, false], ["open_browser_url", { URL: "file:///etc" }, true, false], ["open_browser_url", { Url: 5 }, true, false],
  ["capture_browser_screenshot", { savePath: "/tmp/x" }, true, false], ["capture_browser_screenshot", { SAVEPATH: "x" }, true, false], ["wait", null, true, true], ["unknown", {}, true, true], [5, {}, true, true],
  ["invoke_subagent", { Subagents: [{ TypeName: "browser" }] }, true, false], ["invoke_subagent", { Subagents: [{ TypeName: "browser" }] }, false, true],
  ["invoke_subagent", { Subagents: [{ TypeName: "self", Workspace: "inherit", Prompt: "p" }] }, false, true], ["invoke_subagent", { Subagents: [{ TypeName: "self", Workspace: "/tmp" }] }, false, true],
  ["invoke_subagent", { Subagents: [{ TypeName: "research", Extra: 1 }] }, false, true], ["invoke_subagent", { Subagents: [] }, true, true], ["invoke_subagent", { Subagents: [{ TypeName: "x" }, { TypeName: "x" }, { TypeName: "x" }, { TypeName: "x" }, { TypeName: "x" }] }, true, true],
  ["invoke_subagent", [], true, true], ["invoke_subagent", { Subagents: [[]] }, true, true],
] as const) run("MISC", "native_allowed", [name, args, browser, subagents], () => N.agNativeAllowed(name, args, allowed, browser, subagents))
for (const [exe, script, platform] of [["/usr/bin/node", "/opt/hook.js", "darwin"], ["/a b/it's", "x", "linux"], ["C:\\node.exe", "C:\\h.js", "win32"], ["C:\\50%", "h", "win32"]] as const) run("MISC", "hook_command", [exe, script, platform], () => X.agHookCommand(exe, script, platform as any))
for (const address of ["8.8.8.8", "10.1.2.3", "100.64.0.1", "100.128.0.1", "127.0.0.1", "169.254.1.1", "172.15.0.1", "172.16.0.1", "192.0.0.1", "192.0.2.1", "192.168.1.1", "198.18.0.1", "198.20.0.1", "198.51.100.1", "203.0.113.9", "224.0.0.1", "255.255.255.255", "1.1.1.1", "01.2.3.4", "1.2.3", "2606:4700::1111", "2001:4860:4860::8888", "2001:db8::1", "2001::1", "2002::1", "3fff::1", "fe80::1", "::1", "::ffff:8.8.8.8", "2600::", "2600:0:0:0:0:0:0:1", "2600::1::2", "2a00:1450:4001:80b::200e", "not-an-ip", ""]) run("MISC", "public_address", [address], () => U.publicAgAddress(address))
for (const schema of [{ type: "object", properties: { a: { enum: [1, 2] }, b: { enum: ["x", "y"] }, c: { type: "array", items: { enum: [true] } } }, enum: [null], $defs: { d: { enum: [1] } }, const: { enum: [1] } }, { anyOf: [{ enum: [1] }, { enum: ["s"] }], examples: [{ enum: [1] }] }]) run("MISC", "upstream_schema", [schema], () => SC.agUpstreamSchema(schema as any))
// ---------------------------------------------------------------------------
// Replay, the response store, job events and native-session keys
// ---------------------------------------------------------------------------
for (const [header, body] of [[null, undefined], ["abc-1", undefined], [null, "x:y.z_1"], ["a", "a"], ["a", "b"], ["a", 5], [null, 5], [null, ""], ["has space", undefined], ["x".repeat(129), undefined], ["x".repeat(128), undefined]] as const) {
  const value = body === undefined ? base() : base({ meridian_request_id: body })
  run("MISC", "request_id", [value, header], () => R.agRequestId(P.parseAgRequest(value), new Headers(header === null ? {} : { "idempotency-key": header })) ?? null)
}
const createHash = (await import("node:crypto")).createHash
const replayRequests = [
  base({ messages: [user("q"), asst([use("t1")]), user([result("t1")])], tools: [tool("lookup")], tool_choice: { type: "auto" } }),
  base({ messages: [user("q"), asst("  spaced answer  "), user("more")] }),
]
for (const value of replayRequests) {
  const request = P.parseAgRequest(value)
  run("MISC", "completed_keys", [value, "scope-1"], () => {
    const fp = (history: (m: any) => string) => createHash("sha256").update(P.stable([P.contractKey(request), history(request.messages), request.tool_choice])).digest("hex")
    const key = (id: string | undefined, history: (m: any) => string) => createHash("sha256").update(P.stable(id ? ["scope-1", "request", id] : ["scope-1", P.contractKey(request), history(request.messages), request.tool_choice])).digest("hex")
    const answers = new R.AgCompletedAnswers()
    return { fingerprint: fp(P.historyKey), exact: fp(P.exactHistoryKey), key: key(undefined, P.historyKey), keyExact: key(undefined, P.exactHistoryKey), keyId: key("rid", P.historyKey), eligible: answers.eligible(request) }
  })
}
const answer = { id: "msg_9", type: "message", role: "assistant", model: "gemini-3-flash", content: [{ type: "text", text: "a".repeat(5000) + "end" }, { type: "tool_use", id: "toolu_9", name: "lookup", input: { q: "x".repeat(4100) } }], stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } }
{
  const res = R.replayAgAnswer(answer as any, true, { "x-custom": "1", "cache-control": "max-age=5" })
  add("MISC", "replay_frames", [answer, { "x-custom": "1", "cache-control": "max-age=5" }], "=" + JSON.stringify({ text: await res.text(), headers: [...res.headers.entries()] }))
  const plain = R.replayAgAnswer(answer as any, false, { "x-custom": "1" })
  add("MISC", "replay_json", [answer, { "x-custom": "1" }], "=" + JSON.stringify({ text: await plain.text(), headers: [...plain.headers.entries()] }))
}
for (const response of [{ id: "r1", status: "completed", output: [{ type: "message", content: [] }, { type: "function_call", call_id: "c" }] }, { id: "r2", status: "incomplete", output: [] }, { id: "r3", output: [] }]) {
  run("MISC", "response_events", [response], () => J.responseEvents(response))
  add("MISC", "event_stream", [response, 0], "=" + JSON.stringify(await J.agEventStream(J.responseEvents(response), 0).text()))
}
{
  // The store's ledger under a pinned clock: budgets, eviction, expiry and scopes.
  let now = 1000
  const store = new RS.AgResponseStore({ entries: 3, bytes: 400, entryBytes: 200, ttlMs: 1000 }, () => now)
  const log: unknown[] = []
  const step = (op: string, f: () => unknown) => { try { log.push([op, f() ?? null]) } catch (e) { log.push([op, failure(e)]) } }
  const r = (id: string, pad = 0) => ({ id, pad: "p".repeat(pad) })
  step("put a", () => store.put("a", "s", [{ role: "user", content: "x" }], r("a")))
  step("put b", () => store.put("b", "s", [], r("b", 50)))
  step("put c", () => store.put("c", "t", [], r("c", 50)))
  step("get a", () => store.get("a", "s"))
  step("get c wrong scope", () => store.get("c", "s"))
  step("put d", () => store.put("d", "s", [], r("d"), [{ type: "e", sequence_number: 0 }]))
  step("get a evicted", () => store.get("a", "s"))
  step("put big", () => store.put("big", "s", [], r("big", 300)))
  step("put e", () => store.put("e", "s", [], r("e", 120)))
  step("put f", () => store.put("f", "s", [], r("f", 120)))
  step("ids", () => [...(store as any).entries.keys()])
  now = 2500
  step("get e expired", () => store.get("e", "s"))
  step("put g", () => store.put("g", "s", [], r("g")))
  step("delete g", () => store.delete("g", "s"))
  step("delete g again", () => store.delete("g", "s"))
  step("ids", () => [...(store as any).entries.keys()])
  add("MISC", "store_script", [], "=" + JSON.stringify(log))
}
for (const value of [base({ messages: [user("a"), asst(" b "), user("c")] }), base({ messages: [user("a"), asst("b"), asst("c"), user("d"), user("e")] }), base({ messages: [user("a")] }), base({ messages: [user("a"), asst("b"), user("c")], stop_sequences: ["x"] })]) {
  const request = P.parseAgRequest(value)
  run("MISC", "native_session", [value], () => {
    const count = request.messages.findLastIndex((m: any) => m.role === "assistant") + 1
    const prefix = request.messages.slice(0, count)
    const key = (h: (m: any) => string) => createHash("sha256").update(P.contractKey(request) + h(prefix)).digest("hex")
    const eligible = !request.output_config?.format && !request.stop_sequences?.length && !P.hasAgImages(request.messages)
    const resumable = !(!count || count === request.messages.length || !request.messages.slice(count).every((m: any) => m.role === "user"))
    return { eligible, prefix: resumable ? count : null, key: key(P.historyKey), exact: key(P.exactHistoryKey) }
  })
}
// ---------------------------------------------------------------------------
// Attachment rules: upstream's inline expressions (antigravityAttachments.ts:31-36, antigravityMedia.ts)
// ---------------------------------------------------------------------------
const gif = Buffer.from("GIF89a....").toString("base64"), webp = Buffer.from("RIFF0000WEBPxx").toString("base64"), jpeg = Buffer.from([255, 216, 255, 0]).toString("base64")
for (const [mime, data] of [["image/png", png], ["image/png", gif], ["image/gif", gif], ["image/webp", webp], ["image/jpeg", jpeg], ["image/jpeg", jpeg.replace(/=+$/, "")], ["image/png", png + "\n"], ["image/png", "!!!!"]]) {
  run("MISC", "image_check", [mime, data], () => {
    const bytes = Buffer.from(data, "base64")
    const valid = mime === "image/png" ? bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      : mime === "image/jpeg" ? bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
      : mime === "image/gif" ? /GIF8[79]a/.test(bytes.subarray(0, 6).toString("ascii"))
      : bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP"
    if (!valid || bytes.toString("base64") !== data) throw new P.AntigravityError("Image data does not match its declared media_type or canonical base64 encoding")
    return `attachment-${createHash("sha256").update(bytes).digest("hex")}.${mime.split("/")[1]}`
  })
}
for (const x of [0, 1, 1.5, 2.345, 9.9995, 119.999, 0.0005, 12.3456789]) run("MISC", "to_fixed", [x], () => [x.toFixed(2), x.toFixed(3)])
for (const info of ["Title: x\nPages:          3\nEncrypted: no", "Pages: 0", "Pages: 17", "Pages:3", "nothing"]) run("MISC", "pdf_pages", [info], () => { const pages = Number(/^Pages:\s+(\d+)/m.exec(info)?.[1]); if (!pages || pages > 16) throw new P.AntigravityError("PDFs must contain between 1 and 16 pages"); return pages })
// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------
const pick = (s: string) => { let h = "#"; while (s.includes('"' + h)) h += "#"; return h }
const raw = (s: string) => `r${pick(s)}"${s}"${pick(s)}`
let out = `namespace blood_meridian.antigravity

// Generated by tools/goldens/antigravity/gen.ts against Bun ${Bun.version}. Each
// line is \`fn<TAB>args JSON<TAB>expected\`, where expected is \`=\` and the
// JSON of upstream's result (\`#\` and its SHA-256 and byte length for the
// large planning results), or \`!\` and the status (\`E\` for a plain Error)
// and the JSON of the thrown message. Strings in args may be
// {"__rep": [segment...]} with [unit, count] runs.
`
for (const [name, lines] of tables) out += `\nconst AG_${name}_CASES: str = ${raw(lines.join("\n"))}\n`
await Bun.write(outFile, out)
console.log([...tables].map(([k, v]) => `${k}: ${v.length}`).join(", "))
