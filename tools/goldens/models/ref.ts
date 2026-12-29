// Reference outputs for the Blood port of models.ts. Run with bun from anywhere.
const UP = process.argv[2]
const m = await import(`${UP}/src/proxy/models.ts`)
const o = await import(`${UP}/src/proxy/openai.ts`)
const c = await import(`${UP}/src/proxy/chatgpt/catalog.ts`)

const out: Record<string, unknown> = {}

for (const k of Object.keys(process.env)) if (k.startsWith("MERIDIAN_") || k.startsWith("CLAUDE_PROXY_") || k.startsWith("CLAUDE_CODE_")) delete process.env[k]

const names = ["claude-opus-4-6", "opus", "claude-opus-4-5", "claude-haiku-4-5", "haiku", "claude-sonnet-4-6", "sonnet", "claude-sonnet-4-5", "unknown-model", "", "claude-fable-5", "fable", "claude-mythos-5", "mythos", "claude-opus-5-6", "claude-sonnet-5-6", "Claude-Opus-4-6", "OPUS", "claude-opus-4.5", "gpt-4o"]
const envs: Record<string, Record<string, string>> = {
  none: {},
  off0: { MERIDIAN_1M_CONTEXT_SUPPORT: "0" },
  offAlias: { CLAUDE_PROXY_1M_CONTEXT_SUPPORT: "no" },
  sonnet1m: { MERIDIAN_SONNET_MODEL: "sonnet[1m]" },
  sonnet1mAlias: { CLAUDE_PROXY_SONNET_MODEL: "sonnet[1m]" },
  sonnet1mEmptyShadow: { MERIDIAN_SONNET_MODEL: "", CLAUDE_PROXY_SONNET_MODEL: "sonnet[1m]" },
  tierOpt: { MERIDIAN_FABLE_MODEL: "  Fable ", MERIDIAN_OPUS_MODEL: "OPUS" },
  tierNoop: { MERIDIAN_FABLE_MODEL: " fable[1m] ", MERIDIAN_OPUS_MODEL: "opus[1m]" },
  tierTypo: { MERIDIAN_FABLE_MODEL: "typo", MERIDIAN_OPUS_MODEL: "" },
}
const mapping: Record<string, Record<string, string>> = {}
for (const [ename, e] of Object.entries(envs)) {
  for (const k of Object.keys(process.env)) if (k.startsWith("MERIDIAN_") || k.startsWith("CLAUDE_PROXY_")) delete process.env[k]
  Object.assign(process.env, e)
  m.resetWarnedTierOverrides()
  const row: Record<string, string> = {}
  for (const n of names) {
    row[n] = m.mapModelToClaudeModel(n)
    row[n + "|sub"] = m.mapModelToClaudeModel(n, "max", "subagent")
  }
  mapping[ename] = row
}
for (const k of Object.keys(process.env)) if (k.startsWith("MERIDIAN_") || k.startsWith("CLAUDE_PROXY_")) delete process.env[k]
out.mapping = mapping

// Warning text
process.env.MERIDIAN_FABLE_MODEL = "typo"
m.resetWarnedTierOverrides()
const warns: string[] = []
const ow = console.warn
console.warn = (...a: unknown[]) => { warns.push(a.map(String).join(" ")) }
m.mapModelToClaudeModel("claude-fable-5"); m.mapModelToClaudeModel("claude-fable-5")
console.warn = ow
delete process.env.MERIDIAN_FABLE_MODEL
out.warns = warns

const pins = ["claude-sonnet-5-5", "  Claude-Opus-5-6[1m] ", "claude-mythos-5-2", "claude-haiku-4-5-20251001", "claude-fable-5-2[1m]", "sonnet", "claude-opus", "claude-opus-5_x.y-z", "claude-opus-5!", "claude-sonnet-5[1m][1m]", "claude-opus-\u212a", "claude-opus-5-\u212aelvin", "gpt-4o", ""]
out.pins = Object.fromEntries(pins.map(p => [p, m.explicitModelPin(p) ?? null]))

const sn = ["claude-sonnet-5-5", "claude-sonnet-5", "claude-sonnet-5[1m]", " Claude-Sonnet-6-0 ", "claude-sonnet-4-6", "claude-sonnet-10", "claude-sonnet-05", "claude-sonnet-004", "claude-sonnet-5x", "claude-sonnet-", "sonnet", "", "\u00a0claude-sonnet-5\u3000"]
out.sonnetNative = Object.fromEntries(sn.map(s => [s, m.sonnetHasNative1mContext(s)]))
const op = ["claude-opus-5-6", "claude-opus-5-6[1m]", " CLAUDE-OPUS-5-6-20270101 ", "claude-opus-5-60", "claude-opus-5-5", "claude-opus-5-6[1m][1m]", ""]
out.opusNative = Object.fromEntries(op.map(s => [s, m.opusHasNative1mContext(s)]))
const subs = ["max", "max_5x", "MAX_20X", "  Team ", "enterprise", "pro", "free", "", "   ", "maximal", "\u2003max"]
out.subs = Object.fromEntries(subs.map(s => [s, m.subscriptionIncludesExtendedContext(s)]))
out.ttl = [0, 1, 2, 3, 6, 7, 1000].map(n => m.authStatusFailureTtlMs(n))
out.defaults = [m.resolveSdkModelDefaults({}), m.resolveSdkModelDefaults({ MERIDIAN_DEFAULT_OPUS_MODEL: "", MERIDIAN_DEFAULT_HAIKU_MODEL: "claude-haiku-5-0" })]

// /v1/models bodies (Hono c.json is JSON.stringify)
const chat = [{ slug: "gpt-5.5", displayName: "GPT-5.5", contextWindow: 400000 }, { slug: "gpt-\"q\"\n", displayName: "Tab\there é", contextWindow: null }]
const bodies: Record<string, string> = {}
for (const ext of [false, true]) for (const dis of [false, true]) {
  bodies[`ext=${ext},dis=${dis}`] = JSON.stringify({ object: "list", data: [...o.buildModelList(ext, 1767225600, dis), ...c.chatGptModelList(chat as never, 1767225601)] })
}
bodies.noChat = JSON.stringify({ object: "list", data: [...o.buildModelList(true, 42, false), ...c.chatGptModelList([], 42)] })
out.bodies = bodies
console.log(JSON.stringify(out, null, 1))
