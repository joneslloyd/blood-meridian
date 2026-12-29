/**
 * Normalisation of genuinely volatile values before diffing.
 *
 * Each side of a scenario gets its own Normaliser. Rules are listed in
 * `RULES` with the reason each one exists; README.md repeats them. Anything
 * not covered here is compared exactly. When a new volatile value turns up,
 * add a narrow rule here with its reason rather than widening an existing one.
 */

export interface Rule {
  id: string
  what: string
  why: string
}

export const RULES: Rule[] = [
  { id: "root-path", what: "The scenario's temp root (and its /private alias) becomes <ROOT>.", why: "Both sides run at the same root, one after the other, so this never hides a difference between them; it keeps artefacts readable and comparable across runs." },
  { id: "port", what: "The scenario's port becomes <PORT> after 127.0.0.1, localhost or [::1].", why: "As root-path: both sides share it; it changes between runs." },
  { id: "uuid", what: "Each distinct UUID becomes <uuid:N>, numbered by first appearance across that side's artefacts.", why: "Session ids, generation ids and request ids are random. Numbering by appearance keeps relations (the header's session id equals the one in sessions.json and in --session-id) while ignoring the values." },
  { id: "control-request-id", what: "SDK control request ids (request_id of control_request/control_response) become <ctrl:N>.", why: "The Agent SDK generates them randomly (Math.random base36)." },
  { id: "epoch-ms", what: "Integers in the epoch-millisecond range (2001 onwards) under keys ending At/_at/time/timestamp/date become <epoch-ms>; 'msg_<13 digits>' ids become msg_<epoch-ms>.", why: "Meridian stamps createdAt/lastUsedAt/updatedAt and builds non-streamed message ids from Date.now()." },
  { id: "epoch-s", what: "An OpenAI `created` field holding epoch seconds becomes <epoch-s>.", why: "Wall-clock time of each completion and chunk." },
  { id: "header-date", what: "Response headers `date` is dropped.", why: "Wall-clock time." },
  { id: "connection-keep-alive", what: "A `connection: keep-alive` response header is dropped (lib/capture.ts).", why: "Blood's `http` package writes no `Connection` line on a persistent HTTP/1.1 reply, where Node writes `keep-alive`; both mean the same. Any other value, such as `close` on a JSON reply, is still compared." },
  { id: "sse-connection", what: "On a `text/event-stream` response the `connection` header is dropped (lib/capture.ts).", why: "Blood's `http` package always closes a streamed (`Outcome.Pull`) body with `Connection: close`; Node keeps the connection alive. A client cannot reuse the connection after a Blood Meridian stream; the events are unchanged." },
  { id: "macos-cf-env", what: "The env var name __CF_USER_TEXT_ENCODING is dropped from the CLI's logged environment.", why: "macOS CoreFoundation sets it in any process that loads CF (Node does, Bun does not) and children inherit it; the implementation never chooses it." },
  { id: "stub-pid", what: "The stub log's pid field is dropped.", why: "Process ids." },
  { id: "derived-resource-key", what: "A 64-hex value equal to sha256(configDir + NUL + sessionId) for a locator in the same artefacts becomes <resource-key configDir|sessionId>; a meta.fenceSlots key equal to its first 4 hex becomes <fence-slot …>. Applied before the rules above (lib/derived.ts).", why: "Transcript resource keys and lifecycle fence slots hash the random session id. The derivation is recomputed, not ignored: a wrongly derived key still differs." },
]

const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi
const MSG_EPOCH = /\bmsg_(\d{13})\b/g
const EPOCH_MS_MIN = 978_307_200_000 // 2001-01-01
const EPOCH_MS_MAX = 9_999_999_999_999
const TIME_KEY = /(At|_at|[Tt]ime|[Tt]imestamp|[Dd]ate)$/

export class Normaliser {
  private uuids = new Map<string, string>()
  private ctrl = new Map<string, string>()
  private roots: string[]

  constructor(root: string, private port: number) {
    const variants = new Set([root])
    if (root.startsWith("/private/")) variants.add(root.slice("/private".length))
    else variants.add(`/private${root}`)
    // Longest first so /private/var/... wins over /var/...
    this.roots = [...variants].sort((a, b) => b.length - a.length)
  }

  string(s: string): string {
    let out = s
    for (const r of this.roots) out = out.split(r).join("<ROOT>")
    out = out.replace(new RegExp(`(127\\.0\\.0\\.1|localhost|\\[::1\\]):${this.port}\\b`, "g"), "$1:<PORT>")
    out = out.replace(UUID, (u) => {
      const k = u.toLowerCase()
      if (!this.uuids.has(k)) this.uuids.set(k, `<uuid:${this.uuids.size}>`)
      return this.uuids.get(k)!
    })
    out = out.replace(MSG_EPOCH, "msg_<epoch-ms>")
    return out
  }

  controlId(id: string): string {
    if (!this.ctrl.has(id)) this.ctrl.set(id, `<ctrl:${this.ctrl.size}>`)
    return this.ctrl.get(id)!
  }

  value(v: unknown, key = "", parent?: Record<string, unknown>): unknown {
    if (typeof v === "string") {
      if (key === "request_id" && parent && (parent.type === "control_request" || parent.subtype === "success" || parent.subtype === "error")) return this.controlId(v)
      return this.string(v)
    }
    if (typeof v === "number") {
      if (key === "created" && Number.isInteger(v) && v > 978_307_200 && v < 9_999_999_999) return "<epoch-s>"
      if (TIME_KEY.test(key) && Number.isInteger(v) && v >= EPOCH_MS_MIN && v <= EPOCH_MS_MAX) return "<epoch-ms>"
      return v
    }
    if (Array.isArray(v)) return v.map((x) => this.value(x, key))
    if (v && typeof v === "object") {
      const o = v as Record<string, unknown>
      const out: Record<string, unknown> = {}
      for (const k of Object.keys(o)) {
        if (key === "env" && k === "__CF_USER_TEXT_ENCODING") continue
        out[this.string(k)] = this.value(o[k], k, o)
      }
      return out
    }
    return v
  }
}
