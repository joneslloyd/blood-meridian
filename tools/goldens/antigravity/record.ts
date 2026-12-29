// Records every call upstream's own pure Antigravity tests make to the
// planning functions, with the JSON of each result, so the Blood port can
// replay them. Usage: bun record.ts <upstream> <trace.jsonl>
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const [UP, outFile] = process.argv.slice(2)
if (!UP || !outFile) throw new Error("usage: bun record.ts <upstream> <antigravity_trace_golden_tests.blood>")
const B = `${UP}/src/proxy/backends`
const work = mkdtempSync(join(tmpdir(), "agy-record-"))
const traceOut = join(work, "trace.jsonl")
writeFileSync(traceOut, "")

// A shim per module: everything re-exported, the listed functions wrapped.
const core = `import { appendFileSync } from "node:fs"
import * as P from ${JSON.stringify(`${B}/antigravityProtocol.ts`)}
let test = ""
export function setTest(name) { test = name }
const marks = (r) => ({
  steering: r.messages.flatMap((m, i) => Array.isArray(m.content) ? m.content.flatMap((b, j) => P.isSyntheticSteering(b) ? [[i, j]] : []) : []),
  attachment: r.messages.flatMap((m, i) => Array.isArray(m.content) ? m.content.flatMap((b, j) => P.isAgAttachmentText(b) ? [[i, j]] : []) : []),
})
const enc = (v) => {
  if (v && typeof v === "object" && !Array.isArray(v) && Array.isArray(v.messages) && typeof v.model === "string") return { __request: JSON.parse(JSON.stringify(v)), ...marks(v) }
  if (v && typeof v === "object" && typeof v.estimateTokens === "function") return { bytes: v.bytes, tokens: v.tokens }
  return v === undefined ? { __undef: true } : v
}
export function wrap(name, f) {
  return (...args) => {
    const rec = { test, fn: name, args: JSON.stringify(args.map(enc)) }
    let r
    try { r = f(...args); rec.result = JSON.stringify(r === undefined ? null : r) }
    catch (e) {
      rec.threw = (e instanceof P.AntigravityError ? e.status : "E") + " " + JSON.stringify(e.message)
      appendFileSync(${JSON.stringify(traceOut)}, JSON.stringify(rec) + "\\n")
      throw e
    }
    appendFileSync(${JSON.stringify(traceOut)}, JSON.stringify(rec) + "\\n")
    return r
  }
}
`
writeFileSync(join(work, "core.ts"), core)
const shims: Record<string, string[]> = {
  antigravityProtocol: ["renderAgPrompt", "renderAgPromptWithinLimit"],
  antigravityHistory: ["planAgSplit", "planAgHistory", "assertAgStep", "agContextBudget"],
  antigravityColdTrim: ["renderAgColdTrim"],
  antigravityTokens: ["estimateAgTokens"],
  antigravityMedia: ["agFrameTimes"],
}
for (const [mod, fns] of Object.entries(shims)) {
  let text = `import { wrap } from "./core.ts"\nimport * as U from ${JSON.stringify(`${B}/${mod}.ts`)}\nexport * from ${JSON.stringify(`${B}/${mod}.ts`)}\n`
  for (const fn of fns) text += `export const ${fn} = wrap(${JSON.stringify(fn)}, U.${fn})\n`
  writeFileSync(join(work, `${mod}.ts`), text)
}
const tests = ["antigravity-split-plan.test.ts", "antigravity-prompt-budget.test.ts", "antigravity-media.test.ts"]
for (const file of tests) {
  let text = readFileSync(`${UP}/src/__tests__/${file}`, "utf8")
  text = text.replace(/from (['"])\.\.\/proxy\/backends\/([A-Za-z]+)\1/g, (_m, _q, mod) => shims[mod] ? `from "./${mod}.ts"` : `from ${JSON.stringify(`${B}/${mod}.ts`)}`)
  // Name each case in the trace.
  text = text.replace(/\bit\((["'`])((?:\\.|(?!\1).)*)\1,\s*(async\s*)?\(\)\s*=>\s*\{/g, (_m, q, name, a) => `it(${q}${name}${q}, ${a ?? ""}() => { setTest(${JSON.stringify(file + " > ")} + ${q}${name}${q});`)
  text = `import { setTest } from "./core.ts"\n` + text
  writeFileSync(join(work, file), text)
}
const proc = Bun.spawnSync(["bun", "test", ...tests.map(t => join(work, t))], { cwd: work, stdout: "inherit", stderr: "inherit" })
if (proc.exitCode !== 0) throw new Error("upstream tests failed under the recorder")
// Long runs of a repeated unit become {"__rep":[unit,count]} segments, and
// results are kept as their SHA-256, length and head: the inputs the tests
// build are mostly repetition.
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
const digest = (text: string) => new Bun.CryptoHasher("sha256").update(text).digest("hex")
const lines: string[] = []
for (const line of readFileSync(traceOut, "utf8").split("\n").filter(Boolean)) {
  const rec = JSON.parse(line)
  const expected = rec.threw !== undefined ? "!" + rec.threw : "#" + digest(rec.result) + " " + Buffer.byteLength(rec.result)
  lines.push(`${rec.fn}\t${JSON.stringify(pack(JSON.parse(rec.args)))}\t${expected}\t${rec.test}`)
}
const body = lines.join("\n")
let h = "#"; while (body.includes('"' + h)) h += "#"
writeFileSync(outFile, `namespace blood_meridian.antigravity

// Generated by tools/goldens/antigravity/record.ts against Bun ${Bun.version}:
// every call upstream's antigravity-split-plan, -prompt-budget and -media tests
// make to the planning functions. Each line is
// \`fn<TAB>args<TAB>expected<TAB>test\`; strings in args may be
// {"__rep": [segment...]} with [unit, count] runs; expected is \`#\` with the
// SHA-256 and byte length of the result's JSON, or \`!\` and the error.

const AG_TRACE_CASES: str = r${h}"${body}"${h}
`)
console.log(lines.length, "calls recorded,", body.length, "bytes")
