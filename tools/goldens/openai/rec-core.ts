import { appendFileSync } from "node:fs"
const g = globalThis as any
const LOG = process.env.REC_LOG!
// Upstream's buildModelList defaults `now` to the clock, and two of its tests
// rely on that. A pinned clock keeps the trace reproducible; this second is
// the one the committed openai_upstream_tests.blood was first recorded at.
export const RECORD_CLOCK_MS = 1798532874000
Date.now = () => RECORD_CLOCK_MS
function ser(v: unknown): string {
  return JSON.stringify(v, (_k, x) => x instanceof Map ? { __map: [...x.entries()] } : x)
}
// Top-level args: undefined kept distinct from null via a marker.
export function serArgs(args: unknown[]): string {
  return "[" + args.map(a => a === undefined ? '{"__undef":true}' : ser(a)).join(",") + "]"
}
function revive(s: string): unknown[] {
  const arr = JSON.parse(s, (_k, x) => (x && typeof x === "object" && Array.isArray(x.__map)) ? new Map(x.__map) : x) as unknown[]
  return arr.map(a => (a && typeof a === "object" && (a as any).__undef === true) ? undefined : a)
}
export function log(rec: Record<string, unknown>) {
  appendFileSync(LOG, JSON.stringify({ test: g.__recTest ?? "<module>", seq: g.__recSeq++, ...rec }) + "\n")
}
function result(r: unknown): string { return r === undefined ? "undefined" : ser(r) }
/** Call f on the original args (returned to the test) and on a JSON round-trip of them (recorded). */
export function wrap<F extends (...a: any[]) => any>(fn: string, f: F): F {
  return ((...args: any[]) => {
    const a = serArgs(args)
    const out = f(...args)
    let r: string, threw: string | undefined
    try { r = result(f(...revive(a))) } catch (e) { r = ""; threw = String((e as Error)?.message ?? e) }
    log({ fn, args: a, result: r, ...(threw !== undefined ? { threw } : {}) })
    return out
  }) as F
}
let nextInst = 0
/** Stateful translators: a twin instance is fed the JSON round-trip of each event. */
export function wrapFactory(fn: string, make: (ctx: any) => any, methods: string[] = []) {
  return (ctx: any) => {
    const a = serArgs([ctx])
    const inst = nextInst++
    const real = make(ctx)
    const twin = make(revive(a)[0])
    log({ fn, args: a, inst, result: "" })
    const w: any = (...args: any[]) => {
      const ea = serArgs(args)
      const out = real(...args)
      let r: string, threw: string | undefined
      try { r = result(twin(...revive(ea))) } catch (e) { r = ""; threw = String((e as Error)?.message ?? e) }
      log({ fn: fn + "#call", inst, args: ea, result: r, ...(threw !== undefined ? { threw } : {}) })
      return out
    }
    for (const m of methods) w[m] = (...args: any[]) => {
      const out = real[m](...args)
      log({ fn: fn + "#" + m, inst, args: serArgs(args), result: result(twin[m]()) })
      return out
    }
    return w
  }
}
