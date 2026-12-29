// Prints, as JSON on stdout, what Node answers for local time in a list of
// zones: `getTimezoneOffset()` and `toLocaleString()` (en-US and en-GB) at
// fixed instants and around every offset change in sample years, the zone's
// abbreviation from the C library (`date +%Z`), the zoneinfo bytes each zone
// was read from, and how Node resolves a set of `TZ` values on this host.
//
// Usage: node tools/goldens/tz/ref.mjs > ref.json
import { execFileSync } from "node:child_process"
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs"
import { join, relative } from "node:path"

const ZONEINFO = process.env.TZDIR || "/usr/share/zoneinfo"

export const ZONES = [
  "Europe/Budapest",
  "Europe/London",
  "America/New_York",
  "America/St_Johns",
  "Asia/Kolkata",
  "Asia/Kathmandu",
  "Australia/Lord_Howe",
  "Pacific/Chatham",
  "UTC",
  "Etc/GMT+5",
]

const FIXED = [
  -8.64e15, -62198755200000, -5e12, -2.5e12, -2e12, -1e12, -1, 0, 1e12,
  1767225600000, 1783209599000, 1798502703000, 1798545600000, 4e12, 1e13,
  253402300799000, 8.64e15,
]

const SAMPLE_YEARS = [1916, 1970, 2026, 2027, 2037, 2038, 2050, 2100, 2500]

// TZ values whose resolution is recorded. Each is run in its own process.
const TZ_CASES = [
  null, "", "Europe/London", ":Europe/London", "posix/Europe/London",
  "right/Europe/London", "europe/london", "Asia/Calcutta", "EST", "EST5EDT",
  "CET-1CEST", "EST5EDT4,M3.2.0,M11.1.0", "UTC0", "AAA4", "ABCD", "GMT+5",
  "garbage", "Foo/Bar", "Factory", "posixrules", "localtime",
  join(ZONEINFO, "America/New_York"), ":" + join(ZONEINFO, "Asia/Kolkata"),
  "/etc/localtime", ":/etc/localtime",
]

const RESOLVE_AT = [1767225600000, 1783209599000]

function child(tz, code) {
  const env = { ...process.env }
  delete env.LC_ALL
  delete env.LC_MESSAGES
  delete env.LANG
  if (tz === null) delete env.TZ
  else env.TZ = tz
  return JSON.parse(execFileSync(process.execPath, ["-e", code], { env, encoding: "utf8" }))
}

// Runs in a child under one zone: offset-change instants, then every instant's facts.
const ZONE_CODE = `
const fixed = ${JSON.stringify(FIXED)}
const years = ${JSON.stringify(SAMPLE_YEARS)}
const off = ms => new Date(ms).getTimezoneOffset()
const changes = []
for (const y of years) {
  const start = Date.UTC(y, 0, 1), end = Date.UTC(y + 1, 0, 1)
  for (let t = start; t < end; t += 3600000) {
    if (off(t) !== off(t + 3600000)) {
      let lo = t, hi = t + 3600000
      while (hi - lo > 1) { const mid = Math.floor((lo + hi) / 2); if (off(mid) === off(lo)) lo = mid; else hi = mid }
      changes.push(hi)
    }
  }
}
const set = new Set(fixed)
for (const c of changes) { set.add(c - 1); set.add(c) }
const instants = [...set].sort((a, b) => a - b)
process.stdout.write(JSON.stringify({ changes, instants: instants.map(ms => ({ ms, offset: off(ms), en_us: new Date(ms).toLocaleString("en-US"), en_gb: new Date(ms).toLocaleString("en-GB"), default: new Date(ms).toLocaleString() })) }))
`

function abbrev(zone, ms) {
  const secs = Math.floor(ms / 1000)
  const args = process.platform === "darwin" ? ["-r", String(secs), "+%Z"] : ["-d", "@" + secs, "+%Z"]
  try {
    return execFileSync("date", args, { env: { ...process.env, TZ: zone }, encoding: "utf8" }).trim()
  } catch {
    return null
  }
}

const zones = []
for (const zone of ZONES) {
  const r = child(zone, ZONE_CODE)
  for (const row of r.instants) {
    // `date` handles only years it can format; skip abbreviations outside 1..9999.
    row.abbrev = row.ms >= -62135596800000 && row.ms <= 253402300799000 ? abbrev(zone, row.ms) : null
    if (row.default !== row.en_us) throw new Error(`default locale is not en-US for ${zone}`)
    delete row.default
  }
  zones.push({ zone, changes: r.changes, instants: r.instants, tzif: readFileSync(join(ZONEINFO, zone)).toString("hex") })
}

let localtime = null
try { localtime = realpathSync("/etc/localtime") } catch {}

// The files resolving each TZ value can read, as `tz_wanted_paths` names them,
// with whether each path's letter case matches the directory entries.
const skipPrefix = s => (s.startsWith("posix/") || s.startsWith("right/")) ? s.slice(6) : s
const wanted = new Set(["/etc/localtime"])
for (const tz of TZ_CASES) {
  if (tz === null) continue
  const s = tz.startsWith(":") ? tz.slice(1) : tz
  if (s.startsWith("/")) wanted.add(s)
  else if (s !== "") { wanted.add(join(ZONEINFO, s)); wanted.add(join(ZONEINFO, skipPrefix(s))) }
}
if (localtime !== null && localtime.includes("/zoneinfo/")) {
  wanted.add(join(ZONEINFO, skipPrefix(localtime.slice(localtime.indexOf("/zoneinfo/") + 10))))
}
function exactCase(path) {
  if (!path.startsWith(ZONEINFO + "/")) return true
  let cur = ZONEINFO
  for (const seg of relative(ZONEINFO, path).split("/")) {
    if (!readdirSync(cur).includes(seg)) return false
    cur = join(cur, seg)
  }
  return true
}
const files = []
for (const path of [...wanted].sort()) {
  try {
    if (!statSync(path).isFile()) continue
    const bytes = readFileSync(path)
    if (bytes.length > 1048576) continue
    files.push({ path, exact_case: exactCase(path), tzif: bytes.toString("hex") })
  } catch {}
}

const resolve = TZ_CASES.map(tz => ({
  tz,
  ...child(tz, `process.stdout.write(JSON.stringify({ id: Intl.DateTimeFormat().resolvedOptions().timeZone ?? null, offsets: ${JSON.stringify(RESOLVE_AT)}.map(ms => new Date(ms).getTimezoneOffset()) }))`),
}))

process.stdout.write(JSON.stringify({
  node: process.version,
  icu: process.versions.icu,
  icu_tz: process.versions.tz,
  platform: process.platform,
  zoneinfo: ZONEINFO,
  zoneinfo_version: (() => { try { return readFileSync(join(ZONEINFO, "+VERSION"), "utf8").trim() } catch { return null } })(),
  localtime,
  resolve_at: RESOLVE_AT,
  zones,
  files,
  resolve,
}, null, 1) + "\n")
