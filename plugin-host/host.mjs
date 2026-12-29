// Blood Meridian's JavaScript plugin host (plan task L3).
//
// Blood Meridian cannot run JavaScript, so it starts this program under Node
// (22 or later) or Bun when plugins.json lists a plugin with no native port.
// It loads plugin modules exactly as Meridian's loader does
// (src/proxy/plugins/loader.ts), reports each export so Blood Meridian can
// validate it with upstream's rules, and runs hooks as Meridian's pipeline
// runner does (src/proxy/transform.ts): synchronously, timed with
// performance.now(), with a throw reported instead of the new context.
//
// The protocol is newline-delimited JSON: one request per line on stdin, one
// reply per line on stdout, in request order. docs/plugins.md describes it.
// What a plugin writes to stdout is forwarded as {"stdout":"..."} lines;
// stderr is the host's own and is shared with Blood Meridian.
//
// The program has no static imports and no top-level await, so it runs as a
// script (`node -e`, `bun -e`) as well as a module. Blood Meridian embeds this
// file (plugin_host_source.blood); regenerate that after editing it.

const PROTOCOL = 1
const KNOWN_HOOKS = ["onRequest", "onResponse", "onTelemetry", "onSession", "onToolUse", "onToolResult", "onError"]
const OBSERVE_HOOKS = new Set(["onTelemetry"])
const MAX_REFS = 1024

// Meridian's process-level handlers (installProxyProcessErrorHandlers in
// server.ts), which its CLI installs: an async hook that rejects is logged
// and survives instead of killing the process.
process.on("uncaughtException", (err) => {
  console.error(`[PROXY] Uncaught exception (recovered): ${err && err.message}`)
})
process.on("unhandledRejection", (reason) => {
  console.error(`[PROXY] Unhandled rejection (recovered): ${reason instanceof Error ? reason.message : reason}`)
})

// The protocol owns stdout. Plugin output written through process.stdout
// (console.log, console.info, console.debug, process.stdout.write) is
// forwarded so Blood Meridian can write it to its own stdout.
const rawWrite = process.stdout.write.bind(process.stdout)
function send(line) {
  rawWrite(line + "\n")
}
process.stdout.write = function (chunk, encoding, cb) {
  const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString(typeof encoding === "string" ? encoding : "utf8")
  send(JSON.stringify({ stdout: text }))
  if (typeof encoding === "function") encoding()
  else if (typeof cb === "function") cb()
  return true
}
if (typeof Bun !== "undefined") {
  // Bun's console writes to fd 1 directly, past process.stdout.write.
  const format = (args) => args.map(a => typeof a === "string" ? a : Bun.inspect(a)).join(" ") + "\n"
  console.log = (...args) => process.stdout.write(format(args))
  console.info = console.log
  console.debug = console.log
}

// ---- Loading (loader.ts) ----

let loadCounter = 0
let modules = [] // per module: its exports (array) or null when it failed
let active = new Map() // plugin name -> transform

function typeOf(v) {
  return typeof v
}

// What validateTransform (validation.ts) reads from one export.
function describe(item) {
  const out = { typeOf: typeOf(item), isNull: item === null }
  if (item == null || typeof item !== "object") return out
  out.nameType = typeof item.name
  if (typeof item.name === "string") out.name = item.name
  out.hookTypes = []
  for (const hook of KNOWN_HOOKS) {
    if (item[hook] !== undefined) out.hookTypes.push([hook, typeof item[hook]])
  }
  if (Array.isArray(item.adapters)) {
    out.adapters = item.adapters.map(a => typeof a === "string" ? a : null)
  } else if (item.adapters) {
    out.adaptersNotArray = true
  }
  if (typeof item.description === "string") out.description = item.description
  if (typeof item.version === "string") out.version = item.version
  return out
}

async function loadOne(filePath) {
  try {
    const cacheBuster = `?t=${Date.now()}-${++loadCounter}`
    const { pathToFileURL } = await import("node:url")
    const specifier = process.platform === "win32"
      ? pathToFileURL(filePath).href + cacheBuster
      : filePath + cacheBuster
    const mod = await import(specifier)
    const exported = mod.default ?? mod
    const transforms = Array.isArray(exported) ? exported : [exported]
    return { ok: true, items: transforms }
  } catch (err) {
    return { ok: false, error: `Failed to load: ${err instanceof Error ? err.message : String(err)}` }
  }
}

async function opLoad(req) {
  const reply = []
  const next = []
  for (const m of req.modules) {
    const r = await loadOne(m.path)
    if (r.ok) {
      next.push(r.items)
      reply.push({ ok: true, exports: r.items.map(describe) })
    } else {
      next.push(null)
      reply.push({ ok: false, error: r.error })
    }
  }
  modules = next
  active = new Map()
  refs.clear()
  return { modules: reply }
}

function opActivate(req) {
  const next = new Map()
  for (const p of req.plugins) {
    const items = modules[p.module]
    if (!items || p.export >= items.length) throw new Error(`no export ${p.module}:${p.export} for "${p.name}"`)
    next.set(p.name, items[p.export])
  }
  active = next
  return {}
}

// ---- Contexts ----
//
// Blood Meridian sends a context as JSON. Top-level fields it cannot express
// as JSON arrive as markers: {"$bm":"keep","value":v} (plain JSON, returned by
// identity), {"$bm":"headers","entries":[[name,value],...]} (a Headers),
// {"$bm":"fn"} (a function that runs in Blood Meridian), and
// {"$bm":"opaque","value":v} (a template whose {"$bm":"fn"} leaves become
// functions). A top-level field of the result that is still the object the
// host made from a marker comes back as {"$bm":"same","key":field}.

const madeFrom = new WeakMap() // object made from a marker -> original field

function sentinel(key) {
  return function () {
    throw new Error(`${key} runs in Blood Meridian, not in the JavaScript plugin host`)
  }
}

function template(v, key) {
  if (Array.isArray(v)) return v.map(x => template(x, key))
  if (v && typeof v === "object") {
    if (v.$bm === "fn") return sentinel(key)
    const out = {}
    for (const [k, x] of Object.entries(v)) out[k] = template(x, key)
    return out
  }
  return v
}

function materialise(ctx) {
  if (!ctx || typeof ctx !== "object" || Array.isArray(ctx)) return ctx
  for (const [key, v] of Object.entries(ctx)) {
    if (!v || typeof v !== "object" || Array.isArray(v) || typeof v.$bm !== "string") continue
    let made
    if (v.$bm === "keep") made = v.value
    else if (v.$bm === "headers") made = new Headers(v.entries)
    else if (v.$bm === "fn") made = sentinel(key)
    else if (v.$bm === "opaque") made = template(v.value, key)
    else continue
    if (made !== null && (typeof made === "object" || typeof made === "function")) madeFrom.set(made, key)
    ctx[key] = made
  }
  return ctx
}

function kindOf(v) {
  if (v === undefined) return "undefined"
  if (v === null) return "null"
  if (typeof v === "object") {
    if (typeof v.then === "function") return "promise"
    return Array.isArray(v) ? "array" : "object"
  }
  return typeof v
}

// The result as JSON text, with markers for unchanged top-level fields.
function encode(v) {
  if (v === undefined || typeof v === "function" || typeof v === "symbol") return undefined
  const root = v
  return JSON.stringify(v, function (k, val) {
    if (this === root && root !== null && typeof root === "object" && !Array.isArray(root)) {
      const orig = root[k]
      if (orig !== null && (typeof orig === "object" || typeof orig === "function")) {
        const key = madeFrom.get(orig)
        if (key !== undefined) return { $bm: "same", key }
        if (typeof Headers !== "undefined" && orig instanceof Headers) return { $bm: "headers", entries: [...orig] }
      }
    }
    return val
  })
}

// Results kept by reference, so consecutive hosted hooks pass each other the
// very value upstream would (a Promise, a function-valued field, an object
// that is not plain JSON). Blood Meridian names one when its own context is
// still exactly what it decoded from that result.
const refs = new Map()
let refCounter = 0

function keep(v) {
  const ref = ++refCounter
  refs.set(ref, v)
  if (refs.size > MAX_REFS) refs.delete(refs.keys().next().value)
  return ref
}

// ---- Hooks (runTransformHook, runObserveHook) ----

function opCall(req, id) {
  const transform = active.get(req.plugin)
  if (!transform) throw new Error(`no active hosted plugin "${req.plugin}"`)
  const fn = transform[req.hook]
  if (!fn) return JSON.stringify({ id, ok: true, skipped: true })
  if (transform.adapters && !transform.adapters.includes(req.adapter)) return JSON.stringify({ id, ok: true, skipped: true })
  let acc
  if (req.ref !== undefined && refs.has(req.ref)) {
    // Kept, not taken: a hook that throws leaves the pipeline on this value.
    acc = refs.get(req.ref)
  } else {
    acc = materialise(req.ctx)
  }
  const startAt = performance.now()
  let result
  try {
    result = fn.call(transform, acc)
  } catch (err) {
    const ms = performance.now() - startAt
    return JSON.stringify({ id, ok: false, ms, error: err instanceof Error ? err.message : String(err) })
  }
  const ms = performance.now() - startAt
  if (OBSERVE_HOOKS.has(req.hook)) return JSON.stringify({ id, ok: true, ms })
  const kind = kindOf(result)
  let text
  try {
    text = encode(result)
  } catch (err) {
    return JSON.stringify({ id, ok: true, ms, kind: "unserialisable", ref: keep(result), why: err instanceof Error ? err.message : String(err) })
  }
  const head = JSON.stringify({ id, ok: true, ms, kind, ref: keep(result) })
  return text === undefined ? head : `${head.slice(0, -1)},"ctx":${text}}`
}

// ---- The loop ----

async function handle(line) {
  let req
  try {
    req = JSON.parse(line)
  } catch (err) {
    send(JSON.stringify({ id: null, ok: false, error: `bad request: ${err.message}` }))
    return
  }
  const id = req.id
  try {
    if (req.op === "call") {
      send(opCall(req, id))
      return
    }
    let body
    if (req.op === "load") body = await opLoad(req)
    else if (req.op === "activate") body = opActivate(req)
    else if (req.op === "ping") body = await new Promise(r => setTimeout(() => r({}), 0))
    else throw new Error(`unknown op ${JSON.stringify(req.op)}`)
    send(JSON.stringify({ id, ok: true, ...body }))
  } catch (err) {
    send(JSON.stringify({ id, ok: false, error: err instanceof Error ? err.message : String(err), host: true }))
  }
}

let pending = ""
let queue = Promise.resolve()
process.stdin.setEncoding("utf8")
process.stdin.on("data", (chunk) => {
  pending += chunk
  let nl
  while ((nl = pending.indexOf("\n")) >= 0) {
    const line = pending.slice(0, nl)
    pending = pending.slice(nl + 1)
    if (line.trim() === "") continue
    queue = queue.then(() => handle(line))
  }
})
process.stdin.on("end", () => {
  queue.then(() => setTimeout(() => process.exit(0), 0))
})

send(JSON.stringify({
  ready: true,
  protocol: PROTOCOL,
  runtime: typeof Bun !== "undefined" ? "bun" : "node",
  version: typeof Bun !== "undefined" ? Bun.version : process.versions.node,
}))
