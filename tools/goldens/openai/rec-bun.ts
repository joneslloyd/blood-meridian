import * as bt from "bun:test"
export * from "bun:test"
const stack: string[] = []
const g = globalThis as any
export function describe(name: string, fn: () => void) {
  return bt.describe(name, () => { stack.push(name); try { fn() } finally { stack.pop() } })
}
function register(name: string, fn: (...a: any[]) => any) {
  const full = [g.__recFile, ...stack, name].join(" > ")
  return bt.it(name, async () => { g.__recTest = full; g.__recSeq = 0; return await fn() })
}
function fmt(tpl: string, row: any, i: number) {
  let s = tpl.replace(/\$([A-Za-z_][A-Za-z0-9_]*)/g, (_, k) => String(row?.[k]))
  return `${s} [${i}]`
}
export const it: any = (name: string, fn: any) => register(name, fn)
it.each = (table: any[]) => (tpl: string, fn: any) => table.forEach((row, i) => register(fmt(tpl, row, i), () => Array.isArray(row) ? fn(...row) : fn(row)))
export const test = it
