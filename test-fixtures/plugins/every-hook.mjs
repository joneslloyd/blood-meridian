// Defines every hook the Transform interface has and reads the parts of the
// context that are not plain JSON.
export default {
  name: "every-hook",
  version: "2.1.0",
  adapters: ["opencode", "pi"],
  onRequest(ctx) {
    return {
      ...ctx,
      model: ctx.model + "-seen",
      messages: [...ctx.messages, { role: "user", content: "added by every-hook" }],
      metadata: {
        ...ctx.metadata,
        header: ctx.headers.get("x-test"),
        headerType: ctx.headers instanceof Headers,
        bodyMarker: ctx.body.marker,
        mapper: typeof ctx.extractFileChangesFromToolUse,
        hooks: typeof ctx.sdkHooks,
        self: this.name,
      },
    }
  },
  onResponse(ctx) {
    return { ...ctx, content: [...ctx.content, { type: "text", text: "tail" }], metadata: { touched: ctx.adapter } }
  },
  onTelemetry(ctx) {
    console.error(`[every-hook] telemetry ${ctx.requestId} ${ctx.inputTokens}+${ctx.outputTokens} hit=${ctx.cacheHitRate}`)
  },
  onSession(ctx) {
    console.error(`[every-hook] session ${ctx.lineage} ${ctx.reason ?? "-"} ${ctx.mismatch?.index ?? "-"}`)
    return { ...ctx, note: "seen" }
  },
  onToolUse(ctx) { return ctx },
  onToolResult(ctx) { return ctx },
  onError(ctx) { return ctx },
}
