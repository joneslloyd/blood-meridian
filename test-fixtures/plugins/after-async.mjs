// Runs after async-hook and reports what it was given.
export default {
  name: "after-async",
  onRequest(ctx) {
    return { metadata: { thenable: typeof ctx.then, keys: Object.keys(ctx).length } }
  },
}
