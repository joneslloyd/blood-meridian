/** Structural diff of normalised JSON values. */

export interface Difference {
  path: string
  a: unknown
  b: unknown
}

const MISSING = Symbol("missing")

function show(v: unknown): unknown {
  return v === MISSING ? "<absent>" : v
}

export function diff(a: unknown, b: unknown, path = "$", out: Difference[] = []): Difference[] {
  if (a === b) return out
  if (Array.isArray(a) && Array.isArray(b)) {
    const n = Math.max(a.length, b.length)
    for (let i = 0; i < n; i++) diff(i < a.length ? a[i] : MISSING, i < b.length ? b[i] : MISSING, `${path}[${i}]`, out)
    return out
  }
  if (a && b && typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b)) {
    const ao = a as Record<string, unknown>
    const bo = b as Record<string, unknown>
    const keys = [...new Set([...Object.keys(ao), ...Object.keys(bo)])].sort()
    for (const k of keys) {
      diff(k in ao ? ao[k] : MISSING, k in bo ? bo[k] : MISSING, `${path}.${k}`, out)
    }
    return out
  }
  out.push({ path, a: show(a), b: show(b) })
  return out
}

export function formatValue(v: unknown, max = 300): string {
  const s = typeof v === "string" ? JSON.stringify(v) : JSON.stringify(v)
  if (s === undefined) return String(v)
  return s.length > max ? `${s.slice(0, max)}… (${s.length} chars)` : s
}
