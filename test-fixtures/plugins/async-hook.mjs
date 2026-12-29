// Async hooks. Upstream does not await them: an async onRequest's Promise
// becomes the context, and a rejected onSession is an unhandled rejection.
export default {
  name: "async-hook",
  async onRequest(ctx) {
    return { ...ctx, systemContext: "never seen" }
  },
  async onSession() {
    throw new Error("late rejection")
  },
}
