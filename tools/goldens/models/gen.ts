// Turns out.json (from ref.ts) into a Blood golden-test file.
const o = JSON.parse(await Bun.file(process.argv[2]).text())
const envs: Record<string, [string, string][]> = {
  none: [],
  off0: [["MERIDIAN_1M_CONTEXT_SUPPORT", "0"]],
  offAlias: [["CLAUDE_PROXY_1M_CONTEXT_SUPPORT", "no"]],
  sonnet1m: [["MERIDIAN_SONNET_MODEL", "sonnet[1m]"]],
  sonnet1mAlias: [["CLAUDE_PROXY_SONNET_MODEL", "sonnet[1m]"]],
  sonnet1mEmptyShadow: [["MERIDIAN_SONNET_MODEL", ""], ["CLAUDE_PROXY_SONNET_MODEL", "sonnet[1m]"]],
  tierOpt: [["MERIDIAN_FABLE_MODEL", "  Fable "], ["MERIDIAN_OPUS_MODEL", "OPUS"]],
  tierNoop: [["MERIDIAN_FABLE_MODEL", " fable[1m] "], ["MERIDIAN_OPUS_MODEL", "opus[1m]"]],
  tierTypo: [["MERIDIAN_FABLE_MODEL", "typo"], ["MERIDIAN_OPUS_MODEL", ""]],
}
const lit = (s: string): string => {
  let r = '"'
  for (const ch of s) {
    const cp = ch.codePointAt(0)!
    if (ch === "\\") r += "\\\\"
    else if (ch === '"') r += '\\"'
    else if (ch === "$") r += "$$"
    else if (ch === "\n") r += "\\n"
    else if (ch === "\t") r += "\\t"
    else if (cp < 0x20 || cp > 0x7e) r += `\\u{${cp.toString(16)}}`
    else r += ch
  }
  return r + '"'
}
const pinStr = (p: Record<string, string> | null) => p === null ? "null" : Object.entries(p).map(([k, v]) => `${k}=${v}`).join(";")
const L: string[] = []
L.push("namespace blood_meridian.models", "")
L.push("// Generated from upstream meridian-v1.101.0 by running its own functions under", "// Bun (models.ts, openai.ts buildModelList, chatgpt/catalog.ts chatGptModelList)", "// on synthetic inputs. Each expected value is upstream's output, byte for byte.", "")
L.push("priv fn golden_map(pairs: [(str, str)], model: str, subagent: bool) -> str {",
  "    let env = ModelEnv.from_env(blood_meridian.config.Env.from_pairs(pairs))",
  "    let bench = ExtendedContextBench.new()",
  "    let warnings = TierWarnings.new()",
  "    let mode: Option<str> = if subagent { .Some(\"subagent\") } else { .None }",
  "    map_model_to_claude_model(model, mode, BenchScope {}, env, mut bench, mut warnings, 0).model.as_str()",
  "}", "")
L.push("priv fn golden_pin(model: str) -> str {",
  "    let .Some(pairs) = explicit_model_pin(model) else { return \"null\" }",
  "    let parts: Vec<str> = []",
  "    for p in pairs {",
  "        parts.push(\"${p.0}=${p.1}\")",
  "    }",
  "    std.text.join(parts, \";\")",
  "}", "")
for (const [name, pairs] of Object.entries(envs)) {
  L.push(`test "golden: mapModelToClaudeModel under env ${name}" {`)
  L.push(`    let pairs = [${pairs.map(([k, v]) => `(${lit(k)}, ${lit(v)})`).join(", ")}]`)
  if (pairs.length === 0) L[L.length - 1] = "    let pairs: Vec<(str, str)> = []"
  for (const [k, v] of Object.entries(o.mapping[name] as Record<string, string>)) {
    const sub = k.endsWith("|sub")
    const model = sub ? k.slice(0, -4) : k
    L.push(`    assert golden_map(pairs, ${lit(model)}, ${sub}) == ${lit(v)}`)
  }
  L.push("}", "")
}
L.push('test "golden: tier warning text (models.ts:222)" {')
L.push("    let env = ModelEnv { fable_model: .Some(\"typo\") }")
L.push("    let bench = ExtendedContextBench.new()")
L.push("    let warnings = TierWarnings.new()")
L.push("    let first = map_model_to_claude_model(\"claude-fable-5\", .None, BenchScope {}, env, mut bench, mut warnings, 0)")
L.push("    let second = map_model_to_claude_model(\"claude-fable-5\", .None, BenchScope {}, env, mut bench, mut warnings, 0)")
L.push(`    assert first.warning == .Some(${lit(o.warns[0])})`)
L.push("    assert second.warning == .None")
L.push("}", "")
L.push('test "golden: explicitModelPin" {')
for (const [k, v] of Object.entries(o.pins)) L.push(`    assert golden_pin(${lit(k)}) == ${lit(pinStr(v as never))}`)
L.push("}", "")
L.push('test "golden: sonnetHasNative1mContext" {')
for (const [k, v] of Object.entries(o.sonnetNative)) L.push(`    assert sonnet_has_native_1m_context(.Some(${lit(k)})) == ${v}`)
L.push("}", "")
L.push('test "golden: opusHasNative1mContext" {')
for (const [k, v] of Object.entries(o.opusNative)) L.push(`    assert opus_has_native_1m_context(.Some(${lit(k)})) == ${v}`)
L.push("}", "")
L.push('test "golden: subscriptionIncludesExtendedContext" {')
for (const [k, v] of Object.entries(o.subs)) L.push(`    assert subscription_includes_extended_context(.Some(${lit(k)})) == ${v}`)
L.push("}", "")
L.push('test "golden: authStatusFailureTtlMs" {')
;[0, 1, 2, 3, 6, 7, 1000].forEach((n, i) => L.push(`    assert auth_status_failure_ttl_ms(${n}) == ${o.ttl[i]}`))
L.push("}", "")
L.push('test "golden: resolveSdkModelDefaults" {')
L.push(`    let a = resolve_sdk_model_defaults(ModelEnv {})`)
L.push(`    let b = resolve_sdk_model_defaults(ModelEnv { default_opus_model: .Some(""), default_haiku_model: .Some("claude-haiku-5-0") })`)
for (const [vn, d] of [["a", o.defaults[0]], ["b", o.defaults[1]]] as const) {
  Object.entries(d as Record<string, string>).forEach(([k, v], i) => {
    L.push(`    assert ${vn}[${i}].0 == ${lit(k)}`)
    L.push(`    assert ${vn}[${i}].1 == ${lit(v)}`)
  })
}
L.push("}", "")
L.push("priv fn golden_chat() -> Vec<ChatGptCatalogModel> {")
L.push("    [")
L.push("        ChatGptCatalogModel { slug: \"gpt-5.5\", display_name: \"GPT-5.5\", context_window: .Some(400000) },")
L.push(`        ChatGptCatalogModel { slug: ${lit('gpt-"q"\n')}, display_name: ${lit("Tab\there é")} },`)
L.push("    ]")
L.push("}", "")
for (const ext of [false, true]) for (const dis of [false, true]) {
  L.push(`test "golden: GET /v1/models body, extended=${ext}, disable1m=${dis}" {`)
  L.push(`    let want = ${lit(o.bodies[`ext=${ext},dis=${dis}`])}`)
  L.push(`    assert models_response_json(ContextWindows { extended_context_included: ${ext}, disable_1m_context: ${dis} }, 1767225600, golden_chat(), 1767225601) == want`)
  L.push("}", "")
}
L.push(`test "golden: GET /v1/models body with no ChatGPT models" {`)
L.push(`    let none: Vec<ChatGptCatalogModel> = []`)
L.push(`    let want = ${lit(o.bodies.noChat)}`)
L.push(`    assert models_response_json(ContextWindows { extended_context_included: true }, 42, none, 42) == want`)
L.push("}")
await Bun.write(process.argv[3], L.join("\n") + "\n")
