/**
 * Normalisation rules added with the H2 scenarios (OpenAI Responses,
 * telemetry, SQLite state). They live apart from `lib/normalise.ts` so that
 * file's rules stay as reviewed; `run.ts` applies these first, the way it
 * applies `lib/derived.ts`, and then the generic normaliser runs.
 *
 * Each rule is narrow: it matches one value shape under one key or in one
 * id format, and keeps relations by numbering values by first appearance
 * instead of erasing them. README.md lists them with the others.
 */
import type { Rule } from "./normalise"

export const VOLATILE_RULES: Rule[] = [
  {
    id: "responses-id",
    what: "A Responses API id `resp_<32 hex>` becomes `resp_<hex:N>`, numbered by first appearance; ids built from it (`msg_resp_…`, `fc_…`) keep their prefix and suffix.",
    why: "Meridian mints `resp_` + randomUUID without dashes per response (openaiResponses.ts). Numbering keeps the relation between a response's id and the item ids derived from it.",
  },
  {
    id: "epoch-s-created-at",
    what: "An integer in the epoch-seconds range under the key `created_at` becomes `<epoch-s>`.",
    why: "The Responses object's `created_at` is wall-clock seconds. Epoch-millisecond `…At`/`_at` values are already covered by epoch-ms; this only takes the seconds range, which epoch-ms leaves alone.",
  },
  {
    id: "epoch-ms-asof",
    what: "An integer in the epoch-millisecond range under the key `asOf` becomes `<epoch-ms>`.",
    why: "`/profiles/health` stamps its answer with Date.now(); the key does not end in At/_at, so epoch-ms does not reach it.",
  },
  {
    id: "iso-now",
    what: "An ISO-8601 UTC instant (`YYYY-MM-DDTHH:MM:SS[.sss]Z`), as a whole string or inside text, within two days of the run becomes `<iso-now>`.",
    why: "Wall-clock instants rendered as text (`/health` `upstream.claude.since`, the `/readyz` override expiry). The format is still compared exactly, and instants far from now (fixed dates in fixtures or upstream data) are left alone.",
  },
  {
    id: "telemetry-timing",
    what: "Only in responses to `/telemetry/*`, `/metrics` and `/plugins/list`, and in `telemetry.db` rows: measured durations become `<ms>` (a plugin hook's `totalMs`, `ttfbMs`, `totalDurationMs`, `upstreamDurationMs`, `proxyOverheadMs`, the three queue waits, `avgTotalMs`, `p50TotalMs`, `p50TtfbMs`, their `snake_case` columns, and every number in the `ttfb`/`totalDuration`/`upstreamDuration`/`proxyOverhead`/`queueWait` percentile objects); `requestsPerMinute` becomes `<rate>`; a timeseries window's `start`/`end` and bucket `start` become `<epoch-ms>`; in the Prometheus text, the sample values of `meridian_request_duration_ms_bucket` and `_sum` become `<timing>` (the `_count` and every label stay exact); a `sessionWait=<n>ms` token in a logged message becomes `sessionWait=<ms>`; and the `content-length` header of these responses is dropped.",
    why: "These are wall-clock measurements of the stub CLI and the scheduler, different on every run even for one implementation. Row counts, models, modes, statuses, token counts, costs, lineage and every key are still compared exactly. content-length follows the digits of the timings, and the body it measures is compared after normalisation.",
  },
]

/** Request paths whose responses carry telemetry timings (rule telemetry-timing). */
export function isTelemetryPath(path: string): boolean {
  return path === "/metrics" || path.startsWith("/metrics?") || path.startsWith("/telemetry/") || path === "/plugins/list"
}

const DURATION_KEY = /^(totalMs|(ttfb|totalDuration|upstreamDuration|proxyOverhead|queueWait|sessionQueueWait|sdkQueueWait|avgTotal|p50Total|p50Ttfb)Ms|(ttfb|total_duration|upstream_duration|proxy_overhead|queue_wait|session_queue_wait|sdk_queue_wait)_ms)$/
const DURATION_STATS_KEY = /^(ttfb|totalDuration|upstreamDuration|proxyOverhead|queueWait|sessionQueueWait|sdkQueueWait)$/
const PROM_TIMING = /^(meridian_request_duration_ms_(?:bucket|sum)\{[^}]*\}) \S+$/gm

/** Apply rule telemetry-timing to a value from a telemetry route or telemetry.db. */
export function normaliseTelemetryTiming(v: unknown, key = ""): unknown {
  if (typeof v === "string") return v.replace(PROM_TIMING, "$1 <timing>").replace(/\bsessionWait=\d+ms\b/g, "sessionWait=<ms>")
  if (typeof v === "number") {
    if (DURATION_KEY.test(key)) return "<ms>"
    if (key === "requestsPerMinute") return "<rate>"
    if ((key === "start" || key === "end") && Number.isInteger(v) && v >= 978_307_200_000) return "<epoch-ms>"
    return v
  }
  if (Array.isArray(v)) return v.map((x) => normaliseTelemetryTiming(x, key))
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {}
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (DURATION_STATS_KEY.test(k) && x && typeof x === "object" && !Array.isArray(x)) {
        out[k] = Object.fromEntries(Object.entries(x as Record<string, unknown>).map(([sk, sv]) => [sk, typeof sv === "number" ? "<ms>" : sv]))
      } else out[k] = normaliseTelemetryTiming(x, k)
    }
    return out
  }
  return v
}

const ISO_INSTANT = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z/g
const TWO_DAYS_MS = 2 * 24 * 3600 * 1000

const RESP_ID = /resp_([0-9a-f]{32})(?![0-9a-f])/g
const EPOCH_S_MIN = 978_307_200 // 2001-01-01
const EPOCH_S_MAX = 9_999_999_999

export class VolatileNormaliser {
  private respIds = new Map<string, string>()

  private string(s: string): string {
    s = s.replace(ISO_INSTANT, (t) => (Math.abs(Date.parse(t) - Date.now()) < TWO_DAYS_MS ? "<iso-now>" : t))
    return s.replace(RESP_ID, (_, hex: string) => {
      if (!this.respIds.has(hex)) this.respIds.set(hex, `<hex:${this.respIds.size}>`)
      return `resp_${this.respIds.get(hex)}`
    })
  }

  value(v: unknown, key = ""): unknown {
    if (typeof v === "string") return this.string(v)
    if (typeof v === "number") {
      if (key === "created_at" && Number.isInteger(v) && v >= EPOCH_S_MIN && v <= EPOCH_S_MAX) return "<epoch-s>"
      if (key === "asOf" && Number.isInteger(v) && v >= EPOCH_S_MAX) return "<epoch-ms>"
      return v
    }
    if (Array.isArray(v)) return v.map((x) => this.value(x, key))
    if (v && typeof v === "object") {
      const out: Record<string, unknown> = {}
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) out[this.string(k)] = this.value(x, k)
      return out
    }
    return v
  }
}
