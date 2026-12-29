// Turns the calls record.ts captured (every call upstream's own tests made, with upstream's
// answer) into Blood tests.
//
//   bun gen.ts CALLS.jsonl OUT.blood
import { readFileSync, writeFileSync } from "node:fs"
const rows = readFileSync(process.argv[2]!, "utf8").trim().split("\n").map(l => JSON.parse(l))

function lit(s: string): string {
  let out = '"'
  for (const ch of s) {
    const c = ch.codePointAt(0)!
    if (ch === "\\") out += "\\\\"
    else if (ch === '"') out += '\\"'
    else if (ch === "$") out += "$$"
    else if (ch === "\n") out += "\\n"
    else if (ch === "\r") out += "\\r"
    else if (ch === "\t") out += "\\t"
    else if (c < 0x20 || c > 0x7e) out += `\\u{${c.toString(16)}}`
    else out += ch
  }
  return out + '"'
}
const optStr = (v: unknown) => (typeof v === "string" ? `.Some(${lit(v)})` : ".None")
const optU = (v: unknown) => (typeof v === "number" ? `.Some(${v})` : ".None")
const optB = (v: unknown) => (typeof v === "boolean" ? `.Some(${v})` : ".None")
const thrown = (v: any) =>
  v && typeof v === "object" && "error" in v ? `Thrown.Error { message: ${lit(v.error)} }` : `Thrown.Other { text: ${lit(String(v))} }`
const seen = new Set<string>()
const by: Record<string, string[]> = {}
for (const r of rows) {
  const key = JSON.stringify(r)
  if (seen.has(key)) continue
  seen.add(key)
  const a = r.args
  let line: string | undefined
  switch (r.fn) {
    case "classifyError":
      line = `    assert_classified(classify_error(${lit(a[0])}, ${optStr(a[1])}), ${r.out.status}, ${lit(r.out.type)}, ${lit(r.out.message)})`
      break
    case "extendedContextHint":
      line = `    assert extended_context_hint(${optStr(a[0])}) == ${lit(r.out)}`
      break
    case "isAccountFailoverError":
      line = `    assert is_account_failover_error(${optStr(a[0])}) == ${r.out}`
      break
    case "isQuotaRefusal":
      line = `    assert is_quota_refusal(${optStr(a[0])}) == ${r.out}`
      break
    case "isRateLimitError":
      line = `    assert is_rate_limit_error(${lit(a[0])}) == ${r.out}`
      break
    case "isExtraUsageRequiredError":
      line = `    assert is_extra_usage_required_error(${lit(a[0])}) == ${r.out}`
      break
    case "isOutputTokenCapExceeded":
      line = `    assert is_output_token_cap_exceeded(${optStr(a[0])}) == ${r.out}`
      break
    case "isExpiredTokenError":
      line = `    assert is_expired_token_error(${lit(a[0])}) == ${r.out}`
      break
    case "isBusySessionError":
      line = `    assert is_busy_session_error(${thrown(a[0])}, ${optStr(a[1])}) == ${r.out}`
      break
    case "classifyResumeRefusal": {
      const want = r.out === null ? ".None" : `.Some(ResumeRefusal.${({ busy: "Busy", unresumable: "Unresumable", "missing-message": "MissingMessage" } as any)[r.out]})`
      line = `    assert classify_resume_refusal(${thrown(a[0])}, ${optStr(a[1])}) == ${want}`
      break
    }
    case "extractSdkTermination": {
      const o = r.out
      const reason = ({ max_turns: "MaxTurns", process_exit: "ProcessExit", aborted: "Aborted", upstream_idle: "UpstreamIdle", context_overflow: "ContextOverflow", unknown: "Unknown" } as any)[o.reason]
      line = `    assert extract_sdk_termination(${lit(a[0])}) == SdkTermination { reason: .${reason}, turns: ${optU(o.turns)}, exit_code: ${optU(o.exitCode)}, idle_ms: ${optU(o.idleMs)}, stderr_tail: ${optStr(o.stderrTail)}, raw_tail: ${optStr(o.rawTail)} }`
      break
    }
    case "formatSdkTermination": {
      const t = a[0], c = a[1]
      const reason = ({ max_turns: "MaxTurns", process_exit: "ProcessExit", aborted: "Aborted", upstream_idle: "UpstreamIdle", context_overflow: "ContextOverflow", unknown: "Unknown" } as any)[t.reason]
      const abort = c.abort ? `.Some(AbortSnapshot { cause: AbortCause.parse(${lit(c.abort.cause)}) ?? .None, aborted: ${c.abort.aborted}, elapsed_ms: ${optU(c.abort.elapsedMs)} })` : ".None"
      line = `    assert format_sdk_termination(SdkTermination { reason: .${reason}, turns: ${optU(t.turns)}, exit_code: ${optU(t.exitCode)}, idle_ms: ${optU(t.idleMs)}, stderr_tail: ${optStr(t.stderrTail)}, raw_tail: ${optStr(t.rawTail)} }, TerminationContext { model: ${optStr(c.model)}, request_source: ${optStr(c.requestSource)}, is_resume: ${optB(c.isResume)}, has_deferred_tools: ${optB(c.hasDeferredTools)}, sdk_session_id: ${optStr(c.sdkSessionId)}, abort: ${abort} }) == ${lit(r.out)}`
      break
    }
    case "retryAfterSeconds": {
      const i = a[0]
      if (i.now === undefined) break
      line = `    assert retry_after_seconds(RetryAfterInput { status: ${i.status}, upstream_retry_after: ${optStr(i.upstreamRetryAfter)}, error_message: ${optStr(i.errorMessage)}, reset_at_ms: ${optU(i.resetAtMs)}, now_ms: ${i.now} }) == ${optU(r.out)}`
      break
    }
    case "parseRetryAfterMs":
      if (a[1] === undefined) break
      line = `    assert parse_retry_after_ms(${optStr(a[0])}, ${a[1]}) == ${r.out === null ? ".None" : `.Some(${r.out}.0)`}`
      break
    case "extractRetryAfterSeconds":
      line = `    assert extract_retry_after_seconds(${optStr(a[0])}) == ${optU(r.out)}`
      break
    case "retryAfterHeaders":
      line = a[0] === null ? `    assert retry_after_headers(.None).len() == 0` : `    assert retry_after_headers(.Some(${a[0]}))[0] == ("Retry-After", "${a[0]}")`
      break
    case "retryAfterBodyFields":
      line = `    assert retry_after_body_fields(${optU(a[0])}) == ${lit(a[0] === null ? "" : `,"retry_after":${a[0]}`)}`
      break
  }
  if (line) (by[r.fn] ??= []).push(line)
}
let out = `namespace blood_meridian.errors

// GENERATED by recording every call upstream's own unit tests make
// (upstream/src/__tests__/errors.test.ts and retry-after-unit.test.ts at
// meridian-v1.101.0) to the functions ported here, with upstream's answer.
// Regenerate rather than edit.

priv fn assert_classified(got: ClassifiedError, status: u16, t: str, message: str) {
    assert got.status == status
    assert got.r#type == t
    assert got.message == message
}
`
for (const [fn, lines] of Object.entries(by)) {
  for (let i = 0; i < lines.length; i += 20) {
    out += `\ntest "golden: ${fn} (${i / 20 + 1})" {\n${lines.slice(i, i + 20).join("\n")}\n}\n`
  }
}
writeFileSync(process.argv[3]!, out)
console.log(Object.fromEntries(Object.entries(by).map(([k, v]) => [k, v.length])))
