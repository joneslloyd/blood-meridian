// Takes the host process down when asked to, to test restarts.
export default {
  name: "crash",
  onRequest(ctx) {
    if (ctx.metadata && ctx.metadata.crash) process.exit(3)
    return { ...ctx, metadata: { ...ctx.metadata, alive: true } }
  },
}
