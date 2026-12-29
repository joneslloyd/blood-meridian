// A CommonJS module exporting an array: one good transform, one invalid, and
// one whose name another plugin already took.
module.exports = [
  { name: "multi-a", onRequest(ctx) { return { ...ctx, metadata: { ...ctx.metadata, multi: 1 } } } },
  { name: "" },
  { name: "system-prompt", onRequest(ctx) { return ctx } },
]
