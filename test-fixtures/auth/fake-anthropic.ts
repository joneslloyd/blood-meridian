// A loopback stand-in for Anthropic's OAuth and usage endpoints, for the
// auth parity tests. It records every request and answers from a script.
//
//   bun test-fixtures/auth/fake-anthropic.ts --port 47831
//
// Control routes (never recorded):
//   POST /__fake/script    body: one reply or an array of replies, appended
//                          { match?, status?, headers?, body?, bodyJson? }
//                          `match` is a substring of "METHOD /path?query".
//   GET  /__fake/requests  the requests recorded so far, oldest first
//   POST /__fake/reset     clears the script and the record
//   GET  /__fake/health    200 "ok"
//
// Every other request is recorded as { method, path, headers, body } and
// answered by the first scripted reply whose `match` it contains. With no
// matching reply it gets 599 {"error":"unscripted"}, so a stray request is
// visible in the comparison rather than silently succeeding.
//
// It binds 127.0.0.1 only and never forwards anything anywhere. To test a
// request that fails without a response, point the client at a closed port.

type Reply = {
  match?: string
  status?: number
  headers?: Record<string, string>
  body?: string
  bodyJson?: unknown
}

type Recorded = {
  method: string
  path: string
  headers: [string, string][]
  body: string
}

function argValue(name: string, fallback: string): string {
  const at = process.argv.indexOf(name)
  return at >= 0 && process.argv[at + 1] ? process.argv[at + 1] : fallback
}

const port = Number(argValue("--port", "47831"))
let script: Reply[] = []
let recorded: Recorded[] = []

const server = Bun.serve({
  hostname: "127.0.0.1",
  port,
  async fetch(req) {
    const url = new URL(req.url)
    const path = url.pathname + url.search
    if (url.pathname.startsWith("/__fake/")) {
      if (url.pathname === "/__fake/health") return new Response("ok")
      if (url.pathname === "/__fake/reset") {
        script = []
        recorded = []
        return Response.json({ ok: true })
      }
      if (url.pathname === "/__fake/requests") return Response.json(recorded)
      if (url.pathname === "/__fake/script") {
        const body = await req.json() as Reply | Reply[]
        script.push(...(Array.isArray(body) ? body : [body]))
        return Response.json({ ok: true, queued: script.length })
      }
      return new Response("unknown control route", { status: 404 })
    }

    const headers: [string, string][] = []
    req.headers.forEach((value, name) => headers.push([name, value]))
    recorded.push({ method: req.method, path, headers, body: await req.text() })

    const line = `${req.method} ${path}`
    const at = script.findIndex(r => !r.match || line.includes(r.match))
    if (at < 0) return Response.json({ error: "unscripted", request: line }, { status: 599 })
    const [reply] = script.splice(at, 1)
    const body = reply.bodyJson !== undefined ? JSON.stringify(reply.bodyJson) : reply.body ?? ""
    const headersOut: Record<string, string> = { "content-type": "application/json", ...(reply.headers ?? {}) }
    return new Response(body, { status: reply.status ?? 200, headers: headersOut })
  },
  error() {
    return new Response(null, { status: 502 })
  },
})

console.log(`fake-anthropic listening on http://127.0.0.1:${server.port}`)
