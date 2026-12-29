// Reads the context it is given.
export default {
  name: "reads-system",
  onRequest(ctx) {
    return { ...ctx, systemContext: ctx.systemContext + "!" }
  },
}
