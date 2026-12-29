// Records every call upstream's own OpenAI tests make, with the
// JSON.stringify text of each result, as trace.jsonl in <workdir>.
// Usage: bun record.ts <upstream> <workdir>
//
// The test files are copied into <workdir>/tests with their imports pointed
// at rec-bun.ts (which names each case) and at generated shims that wrap the
// exported functions (rec-core.ts). Nothing is written outside <workdir>.
import { mkdirSync, readFileSync, writeFileSync, copyFileSync, rmSync } from "node:fs"
import { join, resolve } from "node:path"

const [upArg, workArg] = process.argv.slice(2)
if (!upArg || !workArg) throw new Error("usage: bun record.ts <upstream> <workdir>")
const UP = resolve(upArg)
const WORK = resolve(workArg)
const TEST_FILES = ["openai.test.ts", "openai-responses.test.ts", "openai-responses-namespaces.test.ts"]

mkdirSync(join(WORK, "tests"), { recursive: true })
for (const f of ["rec-bun.ts", "rec-core.ts"]) copyFileSync(join(import.meta.dir, f), join(WORK, f))

writeFileSync(join(WORK, "rec-openai.ts"), `import * as real from ${JSON.stringify(`${UP}/src/proxy/openai`)}
import { wrap, wrapFactory } from "./rec-core"
export * from ${JSON.stringify(`${UP}/src/proxy/openai`)}
export const extractOpenAiContent = wrap("extractOpenAiContent", real.extractOpenAiContent)
export const translateOpenAiToAnthropic = wrap("translateOpenAiToAnthropic", real.translateOpenAiToAnthropic)
export const translateAnthropicToOpenAi = wrap("translateAnthropicToOpenAi", real.translateAnthropicToOpenAi)
export const translateAnthropicSseEvent = wrap("translateAnthropicSseEvent", real.translateAnthropicSseEvent)
export const translateAnthropicSseError = wrap("translateAnthropicSseError", real.translateAnthropicSseError)
export const buildModelList = wrap("buildModelList", real.buildModelList)
export const mergeAnthropicUsage = wrap("mergeAnthropicUsage", real.mergeAnthropicUsage)
export const totalAnthropicInputTokens = wrap("totalAnthropicInputTokens", real.totalAnthropicInputTokens)
export const parseDataUrlImage = wrap("parseDataUrlImage", real.parseDataUrlImage)
export const parseDataUrlPdf = wrap("parseDataUrlPdf", real.parseDataUrlPdf)
export const createSseTranslator = wrapFactory("createSseTranslator", real.createSseTranslator, ["buildUsageChunk"])
`)
writeFileSync(join(WORK, "rec-responses.ts"), `import * as real from ${JSON.stringify(`${UP}/src/proxy/openaiResponses`)}
import { wrap, wrapFactory } from "./rec-core"
export * from ${JSON.stringify(`${UP}/src/proxy/openaiResponses`)}
export const translateResponsesToAnthropic = wrap("translateResponsesToAnthropic", real.translateResponsesToAnthropic)
export const translateAnthropicToResponses = wrap("translateAnthropicToResponses", real.translateAnthropicToResponses)
export const resolveCodexThreadIdentity = wrap("resolveCodexThreadIdentity", real.resolveCodexThreadIdentity)
export const responsesToolAlias = wrap("responsesToolAlias", real.responsesToolAlias)
export const buildResponsesToolAliases = wrap("buildResponsesToolAliases", real.buildResponsesToolAliases)
export const reasoningRequested = wrap("reasoningRequested", real.reasoningRequested)
export const createResponsesSseTranslator = wrapFactory("createResponsesSseTranslator", real.createResponsesSseTranslator)
`)

for (const f of TEST_FILES) {
  const src = readFileSync(join(UP, "src/__tests__", f), "utf8")
  const rewritten = src
    .replaceAll('from "bun:test"', 'from "../rec-bun"')
    .replaceAll('from "../proxy/openai"', 'from "../rec-openai"')
    .replaceAll('from "../proxy/openaiResponses"', 'from "../rec-responses"')
    .replaceAll('from "../proxy/', `from "${UP}/src/proxy/`)
  writeFileSync(join(WORK, "tests", f), `(globalThis as any).__recFile = ${JSON.stringify(f)}\n${rewritten}`)
}

const trace = join(WORK, "trace.jsonl")
rmSync(trace, { force: true })
const run = Bun.spawnSync(["bun", "test", "./tests"], { cwd: WORK, env: { ...process.env, REC_LOG: trace }, stdout: "inherit", stderr: "inherit" })
if (run.exitCode !== 0) throw new Error(`upstream tests failed under the recorder (exit ${run.exitCode})`)
console.log(`wrote ${trace}`)
