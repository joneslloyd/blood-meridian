// A slow synchronous hook: upstream sets no time limit, so it simply delays.
export default {
  name: "slow",
  onRequest(ctx) {
    const until = performance.now() + 40
    while (performance.now() < until) {}
    return { ...ctx, metadata: { ...ctx.metadata, slow: true } }
  },
}
