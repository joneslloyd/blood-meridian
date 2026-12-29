// A TypeScript plugin, which Meridian loads when its runtime strips types.
interface Ctx { systemContext?: string; [key: string]: unknown }

const plugin: { name: string; onRequest(ctx: Ctx): Ctx } = {
  name: "typed",
  onRequest(ctx: Ctx): Ctx {
    const tag: string = "[typed]"
    return { ...ctx, systemContext: `${ctx.systemContext ?? ""} ${tag}` }
  },
}

export default plugin
