// Runs upstream's own ChatGPT functions on synthetic inputs and writes a Blood
// golden-test file to stdout. Usage (see README.md):
//   HOME="$(mktemp -d)" bun tools/goldens/chatgpt/gen.ts "$PWD/upstream" > chatgpt_golden_tests.blood
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const up = process.argv[2]
if (!up) throw new Error("usage: gen.ts <upstream checkout>")
const configDir = mkdtempSync(join(tmpdir(), "chatgpt-goldens-"))
process.env.MERIDIAN_CONFIG_DIR = configDir
delete process.env.MERIDIAN_CHATGPT_STORE_PATH

const body = await import(`${up}/src/proxy/chatgpt/body.ts`)
const request = await import(`${up}/src/proxy/chatgpt/request.ts`)
const provider = await import(`${up}/src/proxy/upstream/provider.ts`)
const stream = await import(`${up}/src/proxy/chatgpt/stream.ts`)
const tap = await import(`${up}/src/proxy/chatgpt/tap.ts`)
const catalog = await import(`${up}/src/proxy/chatgpt/catalog.ts`)
const clientVersion = await import(`${up}/src/proxy/chatgpt/clientVersion.ts`)
const features = await import(`${up}/src/proxy/chatgpt/features.ts`)
const extra = (await import("./more.ts")).default as (up: string, L: string[], lit: (s: string) => string) => Promise<void>

export const lit = (s: string): string => {
  let r = '"'
  for (const ch of s) {
    const cp = ch.codePointAt(0)!
    if (ch === "\\") r += "\\\\"
    else if (ch === '"') r += '\\"'
    else if (ch === "$") r += "$$"
    else if (ch === "\n") r += "\\n"
    else if (ch === "\r") r += "\\r"
    else if (ch === "\t") r += "\\t"
    else if (cp < 0x20 || cp > 0x7e) r += `\\u{${cp.toString(16)}}`
    else r += ch
  }
  return r + '"'
}
const bytes = (chunks: Uint8Array[]) => `[${chunks.map(c => `[${[...c].map(b => `${b}u8`).join(", ")}]`).join(", ")}]`
const enc = new TextEncoder()

const L: string[] = []
L.push("namespace blood_meridian.chatgpt", "")
L.push("// Generated from upstream meridian-v1.101.0 by tools/goldens/chatgpt/gen.ts,", "// which runs upstream's own functions under Bun on synthetic inputs. Each", "// expected value is upstream's output, byte for byte. Do not edit by hand.", "")

// ---- helpers (Blood side)
L.push(`priv fn gj(t: str) -> std.json.Value {
    blood_meridian.openai.parse(t) catch { _ => .Null }
}

priv fn g_adapt(input: str, level: str) -> str {
    let a = adapt_responses_body(gj(input), ReasoningSummaryLevel.parse(level))
    "\${blood_meridian.openai.stringify(a.body)}|\${std.text.join(a.applied, ",")}|\${a.client_wants_stream}"
}

priv fn g_request(input: str, send_org: bool, org: str) -> str {
    let v = gj(input)
    let b: Option<view std.json.Value> = .Some(v)
    let o: Option<str> = if org.len() > 0 { .Some(org.clone()) } else { .None }
    let r = build_codex_request(b, CodexRequestAccount { account_id: "acct-1", access_token: "tok-1" }, CodexRequestOptions { send_organization_header: send_org, organization_id: o }) catch { _ => return "THROW" }
    let out = r.url.clone()
    for e in r.headers.entries { out.push("\\n\${e.0}: \${e.1}") }
    out
}

priv fn g_failure(f: Option<ChatGptFailure>) -> str {
    let .Some(x) = f else { return "null" }
    "{\\"kind\\":\\"\${x.kind.as_str()}\\",\\"status\\":\${x.status}}"
}

priv fn g_sniff(chunks: [[u8]], status: u16, ct: str) -> str {
    if failure_for_status(status) is .Some(f) { return g_failure(.Some(f)) }
    let c: Option<str> = if ct.len() > 0 { .Some(ct.clone()) } else { .None }
    if !sniffs_content_type(c) { return "null" }
    let s = Sniffer.new(status)
    for ch in chunks {
        match s.feed(ch) {
            .Pending => {}
            .Failed(f) => return g_failure(.Some(f)),
            .Pass => return "null",
        }
    }
    "null"
}

priv fn g_usage(u: Option<ChatGptUsage>) -> std.json.Value {
    let .Some(x) = u else { return .Null }
    let o = blood_meridian.openai.Obj.new()
    o.set("inputTokens", blood_meridian.openai.num(x.input_tokens))
    o.set("cachedInputTokens", blood_meridian.openai.num(x.cached_input_tokens))
    o.set("outputTokens", blood_meridian.openai.num(x.output_tokens))
    o.set("reasoningTokens", blood_meridian.openai.num(x.reasoning_tokens))
    o.finish()
}

priv fn g_tap(chunks: [[u8]]) -> str {
    let t = Tap.new()
    for ch in chunks { t.on_chunk(ch, 42) }
    let _ = t.on_end(42)
    let o = blood_meridian.openai.Obj.new()
    o.set("firstOutputAt", if t.summary.first_output_at is .Some(n) { blood_meridian.openai.num_u64(n) } else { .Null })
    o.set("usage", g_usage(t.summary.usage))
    o.set("model", str_or_null(t.summary.model))
    // An inherited Object.prototype member is a function (left out by
    // JSON.stringify) or Object.prototype itself.
    let oc = str_or_null(t.summary.outcome)
    if t.summary.outcome is .Some(x) {
        if x.starts_with("function ") { oc = .Null }
        if x == "[object Object]" { oc = blood_meridian.openai.Obj.new().finish() }
    }
    if t.summary.outcome is .Some(x) && x.starts_with("function ") {} else { o.set("outcome", oc) }
    o.set("reasoningSummaryEvents", blood_meridian.openai.num_u64(t.summary.reasoning_summary_events))
    o.set("interrupted", str_or_null(t.summary.interrupted))
    blood_meridian.openai.stringify(o.finish())
}

priv fn g_agg(chunks: [[u8]]) -> str {
    let a = Aggregator.new()
    for ch in chunks { a.on_chunk(ch) }
    let .Some(r) = a.finish() else { return "null" }
    blood_meridian.openai.stringify(r)
}

priv fn g_models(ms: [CatalogModel]) -> str {
    let items: Vec<std.json.Value> = []
    for m in ms {
        let o = blood_meridian.openai.Obj.new()
        o.set("slug", .Str(m.slug.clone()))
        o.set("displayName", .Str(m.display_name.clone()))
        o.set("contextWindow", num_or_null(m.context_window))
        if m.plans is .Some(ps) {
            let l: Vec<std.json.Value> = []
            for p in ps { l.push(.Str(p.clone())) }
            o.set("plans", blood_meridian.openai.list(move l))
        } else {
            o.set("plans", .Null)
        }
        items.push(o.finish())
    }
    blood_meridian.openai.stringify(blood_meridian.openai.list(move items))
}

priv fn g_catalog(t: str) -> str {
    let v = gj(t)
    let .Some(ms) = parse_codex_model_catalog(.Some(v)) else { return "null" }
    g_models(ms)
}

priv fn g_offered(t: str, plans: [str]) -> str {
    let v = gj(t)
    let ms = parse_codex_model_catalog(.Some(v)) ?? []
    g_models(offered_models(ms, plans))
}

priv fn g_features(saved: str) -> str {
    let s = if saved == "undefined" { blood_meridian.config.JsValue.Undefined } else { blood_meridian.config.JsValue.from_json(gj(saved)) }
    blood_meridian.openai.stringify(chatgpt_features_json(chatgpt_features(s)))
}

priv fn g_caps(saved: str) -> str {
    let f = chatgpt_features(blood_meridian.config.JsValue.from_json(gj(saved)))
    let items: Vec<std.json.Value> = []
    for c in chatgpt_feature_capabilities(f) {
        let o = blood_meridian.openai.Obj.new()
        o.set("name", .Str(c.name.clone()))
        o.set("status", .Str(c.status.clone()))
        o.set("detail", .Str(c.detail.clone()))
        items.push(o.finish())
    }
    blood_meridian.openai.stringify(blood_meridian.openai.list(move items))
}

priv fn g_validate(raw: str, choices: [str]) -> str {
    let v = gj(raw)
    let u = validate_chatgpt_feature_update(.Some(v), choices, [("pro-a", "user-1__ws-1"), ("user-2__ws-2", "user-2__ws-2"), ("3", "user-3__ws-3")]) catch {
        FeatureUpdateError { message } => return "THROW \${message}",
    }
    blood_meridian.openai.stringify(u.to_json())
}

priv fn g_update(saved: str, raw: str) -> str {
    let v = gj(raw)
    let fields: Vec<(str, std.json.Value)> = []
    for e in js_entries(.Some(v)) { fields.push(e.clone()) }
    let next = update_chatgpt_settings(blood_meridian.config.JsValue.from_json(gj(saved)), ChatGptFeatureUpdate { fields })
    blood_meridian.openai.stringify(next)
}
`)

// ---- adaptResponsesBody
{
  const inputs = [
    `{"model":"gpt-6-luna","max_output_tokens":32000,"input":[{"role":"system","content":"sys"}],"tools":[{"type":"function","name":"bash"}],"prompt_cache_key":"k","reasoning":{"effort":"low"}}`,
    `{"model":"gpt-6-luna","store":false,"stream":true,"include":["reasoning.encrypted_content"],"input":[],"temperature":0.5,"top_p":0.9}`,
    `{"model":"gpt-5.4","store":false,"stream":true,"include":["reasoning.encrypted_content"],"instructions":"codex","input":[]}`,
    `{"store":"false","stream":1,"include":"reasoning.encrypted_content","reasoning":[1,2]}`,
    `{"include":["a",null,{"x":1}],"reasoning":null,"temperature":null,"top_p":0}`,
    `{"2":"b","1":"a","model":"m","reasoning":{"summary":"auto","effort":"low"},"stream":false,"store":true}`,
    `{"reasoning":"detailed","max_output_tokens":null,"stream":true}`,
    `{}`,
  ]
  L.push('test "golden: adaptResponsesBody (chatgpt/body.ts)" {')
  for (const input of inputs) {
    for (const level of ["", "auto", "concise", "detailed"]) {
      const r = body.adaptResponsesBody(JSON.parse(input), level ? { reasoningSummary: level } : {})
      L.push(`    assert g_adapt(${lit(input)}, ${lit(level)}) == ${lit(`${JSON.stringify(r.body)}|${r.applied.join(",")}|${r.clientWantsStream}`)}`)
    }
  }
  L.push("}", "")
}

// ---- buildCodexRequest
{
  const bodies = [
    `{"model":"gpt-5-codex"}`,
    `{"model":"gpt-5.6-sol","reasoning":{"context":"all_turns"},"parallel_tool_calls":false,"prompt_cache_key":"conv-1"}`,
    `{"model":"gpt-6-astra","reasoning":{"context":"all_turns"},"parallel_tool_calls":false}`,
    `{"model":"gpt-6-astra","reasoning":["context"],"parallel_tool_calls":false}`,
    `{"prompt_cache_key":"  spaced\\t"}`,
    `{"prompt_cache_key":"bad\\nkey"}`,
    `{"prompt_cache_key":"caf\\u00e9"}`,
    `{"prompt_cache_key":"\\u0100"}`,
    `{"prompt_cache_key":" "}`,
    `{"prompt_cache_key":"a\\u000bb"}`,
    `null`,
    `[1]`,
  ]
  L.push('test "golden: buildCodexRequest (chatgpt/request.ts)" {')
  for (const b of bodies) {
    for (const [sendOrg, org] of [[false, ""], [true, ""], [true, "org-1"], [false, "org-1"]] as const) {
      let out: string
      try {
        const r = request.buildCodexRequest(JSON.parse(b), { accountId: "acct-1", accessToken: "tok-1" }, { sendOrganizationHeader: sendOrg, organizationId: org || null })
        out = r.url + [...r.headers.entries()].map(([k, v]) => `\n${k}: ${v}`).join("")
      } catch {
        out = "THROW"
      }
      L.push(`    assert g_request(${lit(b)}, ${sendOrg}, ${lit(org)}) == ${lit(out)}`)
    }
  }
  L.push("}", "")
}

// ---- providerForModel
{
  const ids = ["gpt-5", "GPT-5", " gpt-5 ", "chatgpt-4o", "codex", "codex-", "Codex-Max", "codexx", "o1", "o3-mini", "o12", "o", "o-1", "o1x", "opus", "claude-gpt", "\u00a0gpt-x\u2003", "\ufeffo4", "gpt", ""]
  L.push('test "golden: providerForModel (upstream/provider.ts)" {')
  for (const id of ids) L.push(`    assert provider_for_model(.Some(${lit(id)})).as_str() == ${lit(provider.providerForModel(id))}`)
  L.push("}", "")
}

// ---- sniffChatGptFailure
async function sniff(chunks: Uint8Array[], status: number, ct: string) {
  const res = new Response(new ReadableStream({ start(c) { for (const ch of chunks) c.enqueue(ch); c.close() } }), { status, headers: ct ? { "content-type": ct } : {} })
  if (!ct) res.headers.delete("content-type")
  const { failure } = await stream.sniffChatGptFailure(res)
  return JSON.stringify(failure)
}
const fr = (event: string, data: Record<string, unknown> = {}) => `event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`
{
  const cases: Array<[string[], number, string]> = [
    [[fr("response.created"), fr("response.failed")], 200, "text/event-stream"],
    [[fr("response.created") + fr("response.in_progress") + fr("error")], 200, "text/event-stream; charset=utf-8"],
    [[fr("response.created"), fr("response.output_text.delta"), fr("response.failed")], 200, "text/event-stream"],
    [[": keepalive\n\n", "\n\n", fr("response.failed", { response: { error: { code: "invalid_prompt" } } })], 200, "text/event-stream"],
    [["data: {\"type\":\"error\",\"error\":{\"code\":null,\"type\":\"content_filter\"}}\n\n"], 200, "text/event-stream"],
    [["data: {\"type\":\"error\",\"code\":\"invalid_request_error\",\"error\":{\"code\":7}}\n\n"], 200, "text/event-stream"],
    [["data: {\"type\":\"error\",\"response\":{\"error\":null},\"error\":{\"code\":\"context_length_exceeded\"}}\n\n"], 200, "text/event-stream"],
    [["data: null\n\n"], 200, "text/event-stream"],
    [["data: [1]\n\n"], 200, "text/event-stream"],
    [["event:response.queued\n\n", "event: error\ndata: {}\n\n"], 200, "text/event-stream"],
    [["data: {\"type\":\"response.created\"}\r\n\r\n", fr("response.failed")], 200, "text/event-stream"],
    [[fr("response.created")], 200, "application/json"],
    [[fr("response.failed")], 200, ""],
    [[fr("response.failed")], 401, "text/event-stream"],
    [[fr("response.failed")], 429, ""],
    [[fr("response.failed")], 503, ""],
    [[fr("response.failed")], 404, "text/event-stream"],
    [[fr("response.failed")], 201, "text/event-stream"],
    [[fr("response.in_progress").repeat(70)], 200, "text/event-stream"],
    [Array.from({ length: 63 }, () => fr("response.in_progress")).concat([fr("response.failed")]), 200, "text/event-stream"],
    [Array.from({ length: 64 }, () => fr("response.in_progress")).concat([fr("response.failed")]), 200, "text/event-stream"],
    [[":" + "x".repeat(70000), fr("response.failed")], 200, "text/event-stream"],
  ]
  L.push('test "golden: sniffChatGptFailure (chatgpt/stream.ts)" {')
  for (const [chunks, status, ct] of cases) {
    const b = chunks.map(c => enc.encode(c))
    L.push(`    assert g_sniff(${bytes(b)}, ${status}, ${lit(ct)}) == ${lit(await sniff(b, status, ct))}`)
  }
  L.push("}", "")
}

// ---- isModelRefusal
{
  const texts = [
    "The 'gpt-6.1-sol' model is not supported when using Codex with a ChatGPT account.",
    "The model 'gpt-unknown' does not exist.",
    "Unsupported parameter: 'temperature' is not supported with this model.",
    "Invalid value for 'reasoning_effort': not supported with this model.",
    "MODEL UNAVAILABLE", "models unavailable", "model_x not found", "the model: no access", "model is fine",
    "model not allowed; parameters", "model not allowed; parameter_x", "the Model is Unknown to tool_choice", "x-model-y unknown",
  ]
  L.push('test "golden: isModelRefusal (chatgpt/stream.ts)" {')
  for (const t of texts) for (const s of [400, 404, 422]) L.push(`    assert is_model_refusal(${s}, ${lit(t)}) == ${stream.isModelRefusal(s, t)}`)
  L.push("}", "")
}

// ---- tap and aggregate
async function runTap(chunks: Uint8Array[]) {
  let summary: unknown
  const s = tap.tapResponsesStream(new ReadableStream({ start(c) { for (const ch of chunks) c.enqueue(ch); c.close() } }), x => { summary = x }, () => 42)
  await new Response(s).arrayBuffer()
  return JSON.stringify(summary)
}
async function runAgg(chunks: Uint8Array[]) {
  return JSON.stringify(await tap.aggregateResponsesStream(new ReadableStream({ start(c) { for (const ch of chunks) c.enqueue(ch); c.close() } })))
}
{
  const completed = [
    { type: "response.created", response: { id: "r1", output: [] } },
    { type: "response.reasoning_summary_text.delta", delta: "Thinking" },
    { type: "response.reasoning_summary_part.added" },
    { type: "response.output_item.added", output_index: 0, item: { type: "message" } },
    { type: "response.output_text.delta", delta: "p\u00e9ng \u{1f600}" },
    { type: "response.output_item.done", output_index: 1, item: { type: "message", id: "second" } },
    { type: "response.output_item.done", output_index: 0, item: { type: "message", id: "first" } },
    { type: "response.output_item.done", item: { id: "no-index" } },
    { type: "response.output_item.done", output_index: 0.5, item: null },
    { type: "response.output_item.done", output_index: 3 },
    { type: "response.completed", response: { id: "r1", model: "gpt-6-luna", output: [], usage: { input_tokens: 100.5, input_tokens_details: { cached_tokens: 60 }, output_tokens: 20, output_tokens_details: { reasoning_tokens: "12" } } } },
  ]
  const text = completed.map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("")
  const all = enc.encode(text)
  const splits = (n: number) => { const out: Uint8Array[] = []; for (let i = 0; i < all.length; i += n) out.push(all.slice(i, i + n)); return out }
  const streams: Array<[string, Uint8Array[]]> = [
    ["whole", [all]],
    ["thirds", [all.slice(0, Math.floor(all.length / 3)), all.slice(Math.floor(all.length / 3))]],
    ["bytes7", splits(7)],
    ["crlf", [enc.encode(text.replaceAll("\n", "\r\n"))]],
    ["crlf-split", (() => { const t = enc.encode(text.replaceAll("\n", "\r\n")); return [t.slice(0, 101), t.slice(101, 102), t.slice(102)] })()],
    ["bom", [new Uint8Array([0xef, 0xbb]), new Uint8Array([0xbf]), all]],
    ["bad-utf8", [enc.encode("data: {\"type\":\"response.output_text.delta\",\"delta\":\""), new Uint8Array([0xe2, 0x82]), enc.encode("x\"}\n\n"), new Uint8Array([0xf0, 0x9f])]],
    ["tail-frame", [enc.encode("event: response.completed\ndata: {\"response\":{\"model\":\"m\",\"usage\":[]}}")]],
    ["multi-data", [enc.encode("event: x\ndata: {\"type\":\ndata: \"response.incomplete\",\"response\":{\"output\":[1],\"usage\":{\"input_tokens\":1e400}}}\n\n")]],
    ["proto", [enc.encode("data: {\"type\":\"toString\",\"response\":{\"id\":\"p\"}}\n\n"), enc.encode("data: {\"type\":\"constructor\",\"response\":[]}\n\n")]],
    ["failed", [enc.encode("event: response.failed\ndata: {\"response\":{\"model\":5,\"output\":{}}}\n\n"), enc.encode(text.slice(0, 200))]],
    ["no-terminal", [enc.encode("data: {\"type\":\"response.created\",\"response\":{}}\n\n")]],
    ["string-data", [enc.encode("event: response.output_text.delta\ndata: \"hi\"\n\nevent: response.completed\ndata: 7\n\n")]],
  ]
  L.push('test "golden: tapResponsesStream summary (chatgpt/tap.ts)" {')
  for (const [name, chunks] of streams) L.push(`    // ${name}`, `    assert g_tap(${bytes(chunks)}) == ${lit(await runTap(chunks))}`)
  L.push("}", "")
  L.push('test "golden: aggregateResponsesStream (chatgpt/tap.ts)" {')
  for (const [name, chunks] of streams) L.push(`    // ${name}`, `    assert g_agg(${bytes(chunks)}) == ${lit(await runAgg(chunks))}`)
  L.push("}", "")
}

// ---- catalog
{
  const bodies = [
    `{"models":[{"slug":"gpt-6-luna","visibility":"list","display_name":"GPT-6-Luna","context_window":272000,"available_in_plans":["pro","team"]},{"slug":"gpt-daybreak-red-latest","visibility":"hide","display_name":"Daybreak Red","available_in_plans":["pro"]},{"slug":"gpt-team-only","visibility":"list","display_name":"Team Only","available_in_plans":["team"]},{"slug":"gpt-any-plan","visibility":"list"}]}`,
    `{"models":[null,1,{"visibility":"list"},{"slug":"","visibility":"list"},{"slug":"a","visibility":"list","context_window":-1,"display_name":""},{"slug":"a","visibility":"list"},{"slug":"b","visibility":"list","context_window":1.5,"available_in_plans":["x",1,null]},{"slug":"c","visibility":"list","context_window":"9","available_in_plans":"pro"},["slug"]]}`,
    `{"models":[]}`, `{"models":{}}`, `[]`, `null`, `"x"`, `{}`,
  ]
  L.push('test "golden: parseCodexModelCatalog and offeredModels (chatgpt/catalog.ts)" {')
  for (const b of bodies) {
    L.push(`    assert g_catalog(${lit(b)}) == ${lit(JSON.stringify(catalog.parseCodexModelCatalog(JSON.parse(b))))}`)
    const parsed = catalog.parseCodexModelCatalog(JSON.parse(b)) ?? []
    for (const plans of [[], ["pro"], ["team", "x"], ["free"]]) {
      L.push(`    assert g_offered(${lit(b)}, [${plans.map(lit).join(", ")}]${plans.length === 0 ? "" : ""}) == ${lit(JSON.stringify(catalog.offeredModels(parsed, new Set(plans))))}`)
    }
  }
  L.push("}", "")
}

// ---- client version
{
  const tagBodies = [`{"latest":"0.159.1"}`, `{"latest":"0.161.0-alpha.2"}`, `{"latest":"1.2"}`, `{"latest":"01.2.3"}`, `{"latest":"1.2.3\\n"}`, `null`, `"x"`, `[]`, `{"latest":159}`]
  const relBodies = [`{"tag_name":"rust-v0.159.1","name":"x"}`, `{"tag_name":"other","name":"0.158.0"}`, `{"tag_name":"rust-v0.159.1","prerelease":true}`, `{"tag_name":"rust-v0.159.1","draft":"true"}`, `{"tag_name":"rust-vrust-v1.2.3"}`, `{"tag_name":"v1.2.3","name":"rust-v1.2.3"}`, `{"tag_name":5,"name":"2.0.0"}`, `[]`]
  L.push('test "golden: client version parsers (chatgpt/clientVersion.ts)" {')
  for (const b of tagBodies) {
    const r = clientVersion.parseNpmDistTags(JSON.parse(b))
    L.push(`    assert parse_npm_dist_tags(.Some(gj(${lit(b)}))) == ${r === null ? ".None" : `.Some(${lit(r)})`}`)
  }
  for (const b of relBodies) {
    const r = clientVersion.parseGitHubRelease(JSON.parse(b))
    L.push(`    assert parse_github_release(.Some(gj(${lit(b)}))) == ${r === null ? ".None" : `.Some(${lit(r)})`}`)
  }
  const pairs = [["0.159.1", "0.155.0"], ["0.99.0", "0.100.0"], ["1.0.0", "1.0.0"], ["1.0", "1.0.0"], ["1.x.0", "1.0.0"], ["1.0.0", "1.x.0"], [" 2.0.0", "1.0.0"], ["0x10.0.0", "15.0.0"], ["1.0.0.9", "1.0.0"], ["", "0.0.0"]]
  for (const [a, b] of pairs) L.push(`    assert compare_release_versions(${lit(a)}, ${lit(b)}) == ${clientVersion.compareReleaseVersions(a, b)}`)
  L.push("}", "")
}

// ---- features
{
  const settingsFile = join(configDir, "settings.json")
  const saved = [
    "undefined", `null`, `"x"`, `[1]`, `{}`,
    `{"thinkingPassthrough":false,"reasoningSummary":"detailed","maxBudgetUsd":0.25,"fallbackModel":"gpt-5.4","creditsPolicy":"reserve","seatCreditsPolicy":{"b":"never","2":"immediately","a":"bogus","1":"reserve"},"freeSeatOrder":"after-credits","seatRenewalHours":{"z":24,"10":6,"bad":5,"s":"24","t":240.5,"u":240}}`,
    `{"thinkingPassthrough":"no","reasoningSummary":"none","maxBudgetUsd":-1,"fallbackModel":"sonnet","creditsPolicy":"always","seatCreditsPolicy":[],"freeSeatOrder":"x","seatRenewalHours":null}`,
    `{"maxBudgetUsd":1e400,"fallbackModel":" O3 ","reasoningSummary":"client"}`,
    `{"maxBudgetUsd":12,"creditsPolicy":"immediately","seatCreditsPolicy":{"s":"never"}}`,
  ]
  L.push('test "golden: getChatGptFeatures and chatGptFeatureCapabilities (chatgpt/features.ts)" {')
  for (const s of saved) {
    if (s === "undefined") writeFileSync(settingsFile, "{}")
    else writeFileSync(settingsFile, `{"chatgpt":${s}}`)
    const f = features.getChatGptFeatures()
    L.push(`    assert g_features(${lit(s)}) == ${lit(JSON.stringify(f))}`)
    if (s !== "undefined") L.push(`    assert g_caps(${lit(s)}) == ${lit(JSON.stringify(features.chatGptFeatureCapabilities(f)))}`)
  }
  L.push("}", "")

  const resolve = (id: string) => ({ "pro-a": "user-1__ws-1", "user-2__ws-2": "user-2__ws-2", "3": "user-3__ws-3" } as Record<string, string>)[id]
  const raws = [
    `{"thinkingPassthrough":true,"fallbackModel":"","maxBudgetUsd":0}`,
    `{"maxBudgetUsd":-0}`, `{"maxBudgetUsd":"1"}`, `{"fallbackModel":"gpt-6-luna"}`, `{"fallbackModel":"gpt-5.4"}`,
    `{"reasoningSummary":"client"}`, `{"reasoningSummary":null}`, `{"creditsPolicy":"inherit"}`, `{"freeSeatOrder":"after-credits"}`, `{"freeSeatOrder":1}`,
    `{"seatCreditsPolicy":{"pro-a":"inherit","3":"never","user-2__ws-2":"reserve"}}`,
    `{"seatCreditsPolicy":{"pro-a":"never","user-1__ws-1":"reserve"}}`,
    `{"seatCreditsPolicy":{"nobody":"never"}}`, `{"seatCreditsPolicy":null}`, `{"seatCreditsPolicy":{"pro-a":"sometimes"}}`,
    `{"seatRenewalHours":{"pro-a":24,"3":null}}`, `{"seatRenewalHours":{"pro-a":5.5}}`, `{"seatRenewalHours":[]}`,
    `{"bogus":1}`, `{"thinkingPassthrough":"yes"}`, `[]`, `null`, `{"2":1,"thinkingPassthrough":true}`,
  ]
  L.push('test "golden: validateChatGptFeatureUpdate (chatgpt/features.ts)" {')
  for (const r of raws) {
    for (const choices of [["gpt-6-luna", "gpt-5.5"], []]) {
      let out: string
      try { out = JSON.stringify(features.validateChatGptFeatureUpdate(JSON.parse(r), choices, resolve)) } catch (e) { out = `THROW ${(e as Error).message}` }
      L.push(`    assert g_validate(${lit(r)}, [${choices.map(lit).join(", ")}]) == ${lit(out)}`)
    }
  }
  L.push("}", "")

  const updates: Array<[string, string]> = [
    [`{"a":1,"maxBudgetUsd":2}`, `{"thinkingPassthrough":false,"maxBudgetUsd":0.5}`],
    [`{"seatRenewalHours":{"x":24,"y":3,"2":6},"seatCreditsPolicy":{"q":"bogus","p":"never"}}`, `{"seatRenewalHours":{"y":12,"x":null,"1":8},"seatCreditsPolicy":{"p":"inherit","r":"reserve"},"creditsPolicy":"reserve"}`],
    [`{}`, `{"seatCreditsPolicy":{},"seatRenewalHours":{}}`],
  ]
  L.push('test "golden: updateChatGptFeatures settings value (chatgpt/features.ts)" {')
  for (const [s, p] of updates) {
    writeFileSync(settingsFile, `{"chatgpt":${s}}`)
    features.updateChatGptFeatures(JSON.parse(p))
    const next = JSON.parse(await Bun.file(settingsFile).text()).chatgpt
    L.push(`    assert g_update(${lit(s)}, ${lit(p)}) == ${lit(JSON.stringify(next))}`)
  }
  L.push("}", "")
}

await extra(up, L, lit)

rmSync(configDir, { recursive: true, force: true })
process.stdout.write(L.join("\n") + "\n")
