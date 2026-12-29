// Edits the system prompt, as most real plugins do.
export default {
  name: "system-prompt",
  description: "Appends a line to the system prompt",
  version: "1.0.0",
  onRequest(ctx) {
    const base = ctx.systemContext ?? ""
    return { ...ctx, systemContext: `${base}\n\nAlways answer in British English.`, metadata: { ...ctx.metadata, edited: true } }
  },
}
