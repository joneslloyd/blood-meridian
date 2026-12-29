// Forgets to return: the next plugin gets undefined.
export default {
  name: "undefined-return",
  onRequest(ctx) {
    ctx.systemContext = "mutated"
  },
}
