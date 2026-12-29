/**
 * Verify-and-replace for values Meridian derives from random inputs.
 *
 * Unlike a blanket "ignore all hashes" rule, each derivation is recomputed
 * from the inputs found in the same artefacts. A value is replaced only when
 * it equals the recomputed derivation, so an implementation that derives it
 * differently still shows up as a difference.
 *
 * - transcript resource key: sha256(configDir + "\0" + sessionId), hex
 *   (upstream src/proxy/session/bookkeeping/locator.ts `resourceKey`).
 *   Appears as session-gc.json `resources` keys, `resources[k].key`, and
 *   inside lifecycle generations `r:<key>:<n>`.
 * - lifecycle fence slot: the first 4 hex of a resource key
 *   (legacyCodec.ts `fenceSlotForKey`), as keys of `meta.fenceSlots`, and
 *   as the `slot` value of a row in the SQLite store's `fence_slots` table.
 *
 * Locators are `{configDir, sessionId}` objects, or rows of the SQLite
 * store's `resources` table (`config_dir`, `session_id` columns).
 *
 * Replacements are `<resource-key configDir|sessionId>` and
 * `<fence-slot configDir|sessionId>`; the generic normaliser then maps the
 * path and the session UUID inside them like any other.
 */
import { createHash } from "node:crypto"

interface Locator {
  configDir: string
  sessionId: string
}

function collectLocators(v: unknown, out: Map<string, Locator>): void {
  if (Array.isArray(v)) {
    for (const x of v) collectLocators(x, out)
    return
  }
  if (!v || typeof v !== "object") return
  const o = v as Record<string, unknown>
  for (const [dirKey, idKey] of [["configDir", "sessionId"], ["config_dir", "session_id"]] as const) {
    const configDir = o[dirKey]
    const sessionId = o[idKey]
    if (typeof configDir === "string" && typeof sessionId === "string") {
      const key = createHash("sha256").update(configDir).update("\0").update(sessionId).digest("hex")
      out.set(key, { configDir, sessionId })
    }
  }
  for (const x of Object.values(o)) collectLocators(x, out)
}

export function replaceDerived<T>(value: T): T {
  const keys = new Map<string, Locator>()
  collectLocators(value, keys)
  if (!keys.size) return value
  const label = (l: Locator) => `${l.configDir}|${l.sessionId}`
  const slots = new Map<string, Locator>()
  for (const [k, l] of keys) slots.set(k.slice(0, 4), l)
  const hex = /[0-9a-f]{64}/g
  const str = (s: string) => s.replace(hex, (h) => (keys.has(h) ? `<resource-key ${label(keys.get(h)!)}>` : h))
  const walk = (v: unknown, parentKey: string): unknown => {
    if (typeof v === "string" && parentKey === "slot" && slots.has(v)) return `<fence-slot ${label(slots.get(v)!)}>`
    if (typeof v === "string") return str(v)
    if (Array.isArray(v)) return v.map((x) => walk(x, parentKey))
    if (!v || typeof v !== "object") return v
    const out: Record<string, unknown> = {}
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      const nk = parentKey === "fenceSlots" && slots.has(k) ? `<fence-slot ${label(slots.get(k)!)}>` : str(k)
      out[nk] = walk(x, k)
    }
    return out
  }
  return walk(value, "") as T
}
