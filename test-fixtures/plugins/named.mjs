// No default export: the module namespace itself is the transform.
export const name = "named"
export const description = "Named exports only"
export function onSession(ctx) {
  return { ...ctx, namedSaw: this.name }
}
