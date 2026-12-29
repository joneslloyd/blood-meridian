// Template: record.ts copies this beside upstream's tests, replacing __UPSTREAM__ with the
// upstream checkout. It re-exports upstream errors.ts and retryAfter.ts, recording every call to
// the pure functions the Blood port covers (with upstream's answer) to $GOLDEN_OUT, so upstream's
// own unit tests become golden fixtures.
import { appendFileSync } from "node:fs"
import * as E from "__UPSTREAM__/src/proxy/errors"
import * as R from "__UPSTREAM__/src/proxy/retryAfter"
export * from "__UPSTREAM__/src/proxy/errors"
export * from "__UPSTREAM__/src/proxy/retryAfter"
const OUT = process.env.GOLDEN_OUT!
const rec = (fn: string, args: unknown[], out: unknown) => {
  appendFileSync(OUT, JSON.stringify({ fn, args, out: out === undefined ? null : out }) + "\n")
}
function wrap<T extends (...a: any[]) => any>(name: string, f: T): T {
  return ((...a: any[]) => {
    const out = f(...a)
    try { rec(name, a.map(x => x instanceof Error ? { error: x.message } : x), out) } catch {}
    return out
  }) as T
}
export const classifyError = wrap("classifyError", E.classifyError)
export const extendedContextHint = wrap("extendedContextHint", E.extendedContextHint)
export const isOutputTokenCapExceeded = wrap("isOutputTokenCapExceeded", E.isOutputTokenCapExceeded)
export const isExpiredTokenError = wrap("isExpiredTokenError", E.isExpiredTokenError)
export const classifyResumeRefusal = wrap("classifyResumeRefusal", E.classifyResumeRefusal)
export const isBusySessionError = wrap("isBusySessionError", E.isBusySessionError)
export const isRateLimitError = wrap("isRateLimitError", E.isRateLimitError)
export const isAccountFailoverError = wrap("isAccountFailoverError", E.isAccountFailoverError)
export const isQuotaRefusal = wrap("isQuotaRefusal", E.isQuotaRefusal)
export const isExtraUsageRequiredError = wrap("isExtraUsageRequiredError", E.isExtraUsageRequiredError)
export const extractSdkTermination = wrap("extractSdkTermination", E.extractSdkTermination)
export const formatSdkTermination = wrap("formatSdkTermination", E.formatSdkTermination)
export const retryAfterSeconds = wrap("retryAfterSeconds", R.retryAfterSeconds)
export const parseRetryAfterMs = wrap("parseRetryAfterMs", R.parseRetryAfterMs)
export const extractRetryAfterSeconds = wrap("extractRetryAfterSeconds", R.extractRetryAfterSeconds)
export const retryAfterHeaders = wrap("retryAfterHeaders", R.retryAfterHeaders)
export const retryAfterBodyFields = wrap("retryAfterBodyFields", R.retryAfterBodyFields)
