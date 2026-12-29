// Scoped to one adapter: it must not run for any other.
export default {
  name: "scoped",
  adapters: ["pi"],
  onRequest(ctx) {
    return { ...ctx, systemContext: (ctx.systemContext ?? "") + " [pi only]" }
  },
}
