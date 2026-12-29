// Records what Meridian's pinned Agent SDK (0.2.141) sends to the Claude CLI.
//
// For each case it builds the query options with Meridian's own
// buildQueryOptions (upstream/src/proxy/query.ts), builds the child env the way
// server.ts does, and runs the SDK's query() against ./fake-claude through a
// spawnClaudeCodeProcess hook, as Meridian's process gate does. It writes
// reference.json: per case, the inputs, the SpawnOptions the SDK produced
// (command, args, cwd, env in order) and every stdin line the CLI received.
//
// Run from the repository root with a controlled environment:
//   env -i HOME=/home/fake PATH="$PATH" ... bun test-fixtures/transport/reference.ts
// (see reference.sh). It never runs the real CLI.
import { spawn } from "node:child_process"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { buildQueryOptions } from "../../upstream/src/proxy/query.ts"
import { query, createSdkMcpServer } from "../../upstream/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs"

const here = resolve(import.meta.dir)
const fake = join(here, "fake-claude")
const work = mkdtempSync(join(tmpdir(), "bm-transport-ref-"))

type Case = {
  name: string
  mode?: string
  prompt: string | any[]
  ctx: Record<string, any>
  modelDefaults: Record<string, string>
  profileEnv: Record<string, string>
  hooks?: boolean
  mcpServer?: string
}

const base = {
  workingDirectory: "/tmp",
  systemContext: "",
  claudeExecutable: fake,
  sdkAgents: {},
  isUndo: false,
  blockedTools: [] as string[],
  incompatibleTools: [] as string[],
  mcpServerName: "opencode",
  allowedMcpTools: [] as string[],
  hasDeferredTools: false,
  transcriptRetentionDays: 0,
}

const cases: Case[] = [
  {
    name: "plain-stream",
    prompt: "hello there",
    modelDefaults: { ANTHROPIC_DEFAULT_SONNET_MODEL: "claude-sonnet-5-5" },
    profileEnv: {},
    ctx: { ...base, model: "sonnet", passthrough: false, stream: true, systemContext: "You are terse.", allowedMcpTools: ["mcp__opencode__read", "mcp__opencode__write"], blockedTools: ["Read", "Write"], incompatibleTools: ["Task"] },
  },
  {
    name: "passthrough-resume",
    mode: "hooks",
    hooks: true,
    mcpServer: "srv",
    prompt: [
      { type: "user", message: { role: "user", content: "first \u2028 line\twith \"quotes\" and \u00e9 \u0001" }, parent_tool_use_id: null },
      { type: "user", message: { role: "user", content: [{ type: "text", text: "second" }] }, parent_tool_use_id: null },
    ],
    modelDefaults: { ANTHROPIC_DEFAULT_OPUS_MODEL: "claude-opus-5-5" },
    profileEnv: { CLAUDE_CONFIG_DIR: "/home/fake/.claude-work" },
    ctx: {
      ...base, model: "opus[1m]", passthrough: true, stream: false,
      systemContext: "Client system prompt.",
      clientWorkingDirectory: "/Users/client/project",
      resumeSessionId: "11111111-1111-4111-8111-111111111111",
      resumeSessionAtUuid: "22222222-2222-4222-8222-222222222222",
      forkSessionId: "33333333-3333-4333-8333-333333333333",
      blockedTools: ["Bash"],
      effort: "high",
      thinking: { type: "enabled", budgetTokens: 4096, display: "updates" },
      maxOutputTokens: 8192.7,
      betas: ["context-1m-2025-08-07"],
      fallbackModel: "sonnet",
      additionalDirectories: ["/srv/a", "/srv/b"],
      envOverrides: { ANTHROPIC_DEFAULT_OPUS_MODEL: "claude-opus-override", CLAUDE_CONFIG_DIR: undefined },
      sharedMemory: true,
      transcriptRetentionDays: 14,
      memory: false,
      dreaming: true,
      webFetchPreflight: false,
      earlyStop: true,
    },
  },
  {
    name: "passthrough-deferred",
    prompt: "use the tools",
    modelDefaults: {},
    profileEnv: { CLAUDE_CODE_OAUTH_TOKEN: "fake-oauth-token", CLAUDE_CONFIG_DIR: "/home/fake/.claude-pinned" },
    ctx: {
      ...base, model: "claude-haiku-5-5", passthrough: true, stream: true,
      hasDeferredTools: true,
      sharedMemory: true,
      outputFormat: { type: "json_schema", schema: { type: "object", properties: { a: { type: "string" } }, required: ["a"] } },
      thinking: { type: "adaptive", display: "summarized" },
      maxBudgetUsd: 0.25,
      taskBudget: { total: 50000 },
      sdkDebug: true,
      settingSources: ["user", "project"],
      claudeAiConnectors: true,
    },
  },
  {
    name: "settings-preset",
    prompt: "hi",
    modelDefaults: {},
    profileEnv: { ANTHROPIC_BASE_URL: "https://api.anthropic.com", CLAUDE_CODE_USE_BEDROCK: "0" },
    ctx: {
      ...base, model: "sonnet", passthrough: false, stream: false,
      settingSources: ["user", "project", "local"],
      claudeAiConnectors: true,
      thinking: { type: "disabled" },
      maxOutputTokens: -1,
      clientWorkingDirectory: "/tmp",
    },
  },
  {
    name: "no-system-prompt",
    prompt: "hi",
    modelDefaults: {},
    profileEnv: { ANTHROPIC_BASE_URL: "http://localhost:1234" },
    ctx: { ...base, model: "sonnet", passthrough: false, stream: true, codeSystemPrompt: false, isUndo: true, resumeSessionId: "44444444-4444-4444-8444-444444444444" },
  },
]

function captureCleanEnv(): Record<string, string | undefined> {
  // Verbatim from server.ts.
  const {
    ANTHROPIC_API_KEY: _dropApiKey,
    ANTHROPIC_BASE_URL: _dropBaseUrl,
    ANTHROPIC_AUTH_TOKEN: _dropAuthToken,
    CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS,
    CLAUDE_CODE_USE_POWERSHELL_TOOL: _dropUsePowershell,
    ...cleanEnv
  } = process.env
  return cleanEnv
}

const records: any[] = []
for (const c of cases) {
  const log = join(work, `${c.name}.log`)
  const processEnv = Object.entries(process.env)
  const cleanEnv = captureCleanEnv()
  const profileEnv = { ...c.modelDefaults, ...cleanEnv, ...c.profileEnv }
  const sdkHooks = c.hooks
    ? { PreToolUse: [{ matcher: "", hooks: [async () => ({ decision: "block", reason: "captured" })] }] }
    : undefined
  const ctx: any = { ...c.ctx, prompt: typeof c.prompt === "string" ? c.prompt : (async function* () { for (const m of c.prompt as any[]) yield m })(), cleanEnv: profileEnv, sdkHooks }
  if (c.mcpServer) {
    ctx.passthroughMcp = {
      serverName: c.mcpServer,
      toolNames: [`mcp__${c.mcpServer}__bash`, `mcp__${c.mcpServer}__read`],
      deferredToolNames: [],
      createServer: () => createSdkMcpServer({ name: c.mcpServer!, tools: [] }),
    }
  }
  const { prompt, options } = buildQueryOptions(ctx)
  let spawnOptions: any
  options.spawnClaudeCodeProcess = (o: any) => {
    spawnOptions = { command: o.command, args: o.args, cwd: o.cwd, env: Object.entries(o.env).filter(([, v]) => v !== undefined) }
    const env = { ...Object.fromEntries(spawnOptions.env), FAKE_CLI_LOG: log, FAKE_CLI_MODE: c.mode ?? "turn" }
    return spawn(o.command, o.args, { cwd: o.cwd, env, stdio: ["pipe", "pipe", "pipe"] }) as any
  }
  const messages: string[] = []
  for await (const m of query({ prompt, options })) messages.push(m.type + (m.subtype ? `:${m.subtype}` : ""))
  const cli = readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l))
  records.push({
    name: c.name,
    inputs: { processEnv, modelDefaults: c.modelDefaults, profileEnv: c.profileEnv, ctx: { ...c.ctx, claudeExecutable: "<fake>" }, prompt: c.prompt },
    spawn: { ...spawnOptions, command: spawnOptions.command === fake ? "<fake>" : spawnOptions.command },
    stdin: cli.filter((r) => r.kind === "stdin").map((r) => r.line),
    cliEvents: cli.filter((r) => r.kind !== "spawn" && r.kind !== "stdin"),
    messages,
  })
}

writeFileSync(join(here, "reference.json"), JSON.stringify(records, null, 2) + "\n")
console.log(`wrote ${records.length} cases`)
