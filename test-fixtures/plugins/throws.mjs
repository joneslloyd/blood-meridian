// Throws an Error from onRequest and a string from onSession; the pipeline
// keeps the previous context both times.
export default {
  name: "throws",
  onRequest() {
    throw new Error("boom from onRequest")
  },
  onSession() {
    throw "plain string from onSession"
  },
}
