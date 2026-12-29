// Writes to stdout and stderr from a hook.
export default {
  name: "logs",
  onRequest(ctx) {
    console.log(`[logs] request for ${ctx.adapter}`)
    console.error(`[logs] stderr for ${ctx.adapter}`)
    return ctx
  },
}
