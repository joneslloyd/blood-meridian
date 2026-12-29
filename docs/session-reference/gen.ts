// Reference generator for the Blood session store port (task P1).
//
// Runs Meridian's own code from `upstream/` against a temporary store
// directory and records what it writes and computes, so the Blood tests
// compare against Meridian itself rather than a reading of its source. Every
// input is synthetic.
//
//   bun docs/session-reference/gen.ts
//
// Writes the fixtures beside this script and regenerates
// `session_fixtures.blood` in the repository root.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import {
  attachSharedTranscriptLocator,
  claimPriorityAttempt,
  evictSharedSession,
  finalizeSharedSessionAndPriorityAssignment,
  lookupPriorityAssignmentResult,
  lookupSharedSessionResult,
  readSessionStoreGenerationSnapshot,
  setSessionStoreDir,
  storeSharedSession,
  storeSharedSessionAndPriorityAssignment,
} from "../../upstream/src/proxy/sessionStore"
import { keyDigest, getStoredSessionGeneration } from "../../upstream/src/proxy/session/bookkeeping/legacyCodec"
import { parseLegacySidecar, serializeLegacySidecar } from "../../upstream/src/proxy/session/bookkeeping/legacyCodec"
import { resourceKey } from "../../upstream/src/proxy/session/bookkeeping/locator"
import { getRecoveryClaimPath, getRecoveryClaimTombstonePath } from "../../upstream/src/proxy/session/recoveryClaim"
import {
  computeLineageHash,
  computeMessageBlockHashes,
  computeMessageHashes,
  measurePrefixOverlap,
  measureSuffixOverlap,
} from "../../upstream/src/proxy/session/lineage"

const here = import.meta.dir
const repo = resolve(here, "../..")
const dir = mkdtempSync(join(tmpdir(), "bm-session-ref-"))
const store = join(dir, "sessions.json")
setSessionStoreDir(dir)

const usage = {
  input_tokens: 1200, output_tokens: 34, cache_read_input_tokens: 0, cache_creation_input_tokens: 512,
  iterations: [{ input_tokens: 7, output_tokens: 2, type: "message" }],
}

// --- A version 1 store built through the public mutation API ---
await storeSharedSession("ses_alpha", "11111111-1111-4111-8111-111111111111", 2, "aaaa", ["m0", "m1"],
  ["sdk-u0", null], usage, [["b0"], ["b1", "b2"]], undefined, undefined,
  { sessionId: "11111111-1111-4111-8111-111111111111", configDir: "/synthetic/config", projectDir: "/synthetic/project" })
await storeSharedSession("work:ses_alpha", "22222222-2222-4222-8222-222222222222", 3)
await storeSharedSession("42", "33333333-3333-4333-8333-333333333333", 1, "", [], [], undefined, undefined,
  "sdk-assistant", ["toolu_1", "toolu_2"], undefined, undefined, null, "client-proof",
  "c".repeat(64))
await storeSharedSession("ünï🦀\"\\\n\u0001", "44444444-4444-4444-8444-444444444444", 5)
// The SDK session changes: the old one is kept as previous.
await storeSharedSession("ses_alpha", "55555555-5555-4555-8555-555555555555", 4, "bbbb", undefined, undefined,
  undefined, undefined, null, null,
  { sessionId: "55555555-5555-4555-8555-555555555555", configDir: "/synthetic/config" })
await evictSharedSession("work:ses_alpha")
await attachSharedTranscriptLocator("42", "33333333-3333-4333-8333-333333333333",
  { sessionId: "33333333-3333-4333-8333-333333333333", configDir: "/synthetic/config", lifecycleGeneration: "r:x:1" })
const v1 = readFileSync(store, "utf8")

const generationKeys = ["ses_alpha", "work:ses_alpha", "42", "ünï🦀\"\\\n\u0001", "missing"]
const v1Generations = Object.fromEntries(generationKeys.map((key) => {
  const result = lookupSharedSessionResult(key)
  return [key, result.status === "error" ? "error" : result.generation]
}))
const v1Snapshot = readSessionStoreGenerationSnapshot("ses_alpha", ["work", "home", "default"])

// --- Upgrade to version 3 through a priority publication ---
const routeKey = "route-1"
const assignmentGeneration = (lookupPriorityAssignmentResult(routeKey) as { generation: string }).generation
const claim = await claimPriorityAttempt({
  routeKey, expectedAssignmentGeneration: assignmentGeneration, turn: { turnId: "a".repeat(43), issuedAt: 1000 },
})
if (!claim) throw new Error("claim failed")
const mappingGeneration = (lookupSharedSessionResult("home:ses_beta") as { generation: string }).generation
const published = await storeSharedSessionAndPriorityAssignment({
  key: "home:ses_beta", claudeSessionId: "66666666-6666-4666-8666-666666666666", messageCount: 2,
  lineageHash: "dddd", messageHashes: ["x", "y"], messageBlockHashes: [["x0"], ["y0"]],
  expectedMappingGeneration: mappingGeneration, attemptOwnerToken: claim.ownerToken,
  priority: {
    routeKey, profileId: "home", lastHumanTurnDigest: "a".repeat(43), lastHumanTurnIssuedAt: 1000,
    expectedAssignmentGeneration: assignmentGeneration,
  },
})
if (!published) throw new Error("publication failed")
const v3Pending = readFileSync(store, "utf8")
await finalizeSharedSessionAndPriorityAssignment({
  key: "home:ses_beta", routeKey, expectedMappingGeneration: published.mappingGeneration,
  expectedAssignmentGeneration: published.assignmentGeneration, attemptOwnerToken: claim.ownerToken,
})
const v3 = readFileSync(store, "utf8")
const assignmentAfter = lookupPriorityAssignmentResult(routeKey) as { generation: string }

// --- A hand-written legacy document, rewritten by Meridian ---
// No generationId, an unknown field, unusual numbers, and an index-like key.
const legacyIn = `{"7":{"claudeSessionId":"77777777-7777-4777-8777-777777777777","createdAt":1.5e12,"lastUsedAt":1700000000000.25,"messageCount":0,"extra":{"z":1,"10":2,"a":[1e-7,1E21,-0]}},"\\u0000meridian-session-store":{"slots":{"00ff":2,"1234":1,"abcd":0},"version":1},"plain":{"lastUsedAt":5,"claudeSessionId":"88888888-8888-4888-8888-888888888888","createdAt":4,"messageCount":1}}`
writeFileSync(store, legacyIn)
const legacyGenerations = {
  seven: (lookupSharedSessionResult("7") as { generation: string }).generation,
  plain: (lookupSharedSessionResult("plain") as { generation: string }).generation,
}
await storeSharedSession("zz", "99999999-9999-4999-8999-999999999999", 1)
const legacyOut = readFileSync(store, "utf8")

// --- Digests ---
const digestInputs = ["", "ses_alpha", "work:ses_alpha", "ünï🦀", "priority:route-1", "\u0000"]
const digests = Object.fromEntries(digestInputs.map((s) => [s, keyDigest(s)]))
const legacyEntry = { claudeSessionId: "x", createdAt: 1, lastUsedAt: 2, messageCount: 0 }
const legacyGeneration = getStoredSessionGeneration(legacyEntry as never, "k")

// --- session-gc.json ---
const locator = { sessionId: "11111111-1111-4111-8111-111111111111", configDir: "/synthetic/config" }
const rk = resourceKey(locator)
const rk2 = resourceKey({ sessionId: "s", configDir: "/c", projectDir: "/p" })
const sidecarV1 = JSON.stringify({
  version: 1,
  resources: {
    [rk]: { key: rk, locator, state: "retired", createdAt: 10, updatedAt: 20, attempts: 1, nextAttemptAt: 30, lastError: "boom" },
  },
})
const sidecarUpgraded = serializeLegacySidecar(parseLegacySidecar(sidecarV1))
const sidecarV2In = `{"version":2,"meta":{"fenceSlots":{"${rk.slice(0, 4)}":3}},"resources":{"${rk}":{"key":"${rk}","generation":"r:${rk}:2","locator":{"sessionId":"${locator.sessionId}","configDir":"/synthetic/config"},"state":"live","createdAt":1,"updatedAt":2.5,"attempts":0,"activeLeases":{"tok":{"token":"tok","owner":{"version":1,"pid":4242,"hostId":"${"e".repeat(64)}","bootId":"12345678-1234-1234-1234-123456789abc","startId":"Mon Jan  5 10:00:00 2026","startIdKind":"darwin-ps-lstart"},"purpose":"publication","createdAt":3}}}}}`
const sidecarV2Out = serializeLegacySidecar(parseLegacySidecar(sidecarV2In))

// --- Recovery claim paths ---
const claimPath = getRecoveryClaimPath("/s/sessions.json.lock", "{\"pid\":1}")
const tombstonePath = getRecoveryClaimTombstonePath(claimPath, "tok")

// --- Lineage hashes ---
const conversations: Record<string, Array<{ role: string; content: unknown }>> = {
  plain: [
    { role: "user", content: "hello" },
    { role: "assistant", content: [{ type: "text", text: "hi there" }] },
  ],
  structured: [
    { role: "user", content: [
      { type: "text", text: "<system-reminder>noise</system-reminder>look<system-reminder>a\nb</system-reminder>!" },
      { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" }, cache_control: { type: "ephemeral" } },
    ] },
    { role: "assistant", content: [
      { type: "thinking", thinking: "hidden", signature: "sig" },
      { type: "text", text: "calling" },
      { type: "tool_use", id: "toolu_1", name: "read", input: { z: 1, a: { y: [1, 2.5, null], b: "é" }, "10": true, "2": false } },
    ] },
    { role: "user", content: [
      { type: "tool_result", tool_use_id: "toolu_1", content: "file body" },
      { type: "tool_result", tool_use_id: "toolu_2", is_error: true, content: [{ type: "text", text: "bad" }, { type: "image", source: {} }] },
      { type: "tool_result", tool_use_id: "toolu_3", is_error: null },
    ] },
  ],
  odd: [
    { role: "user", content: [null, 0, "", false, "raw", [1, 2], { type: "redacted_thinking", data: "x" }, { b: 1, a: 2, "\uffff": 3, "\u{10000}": 4 }] },
    { role: "assistant", content: { not: "an array", "5": 1 } },
    { role: "user", content: undefined },
    { role: "system", content: [{ type: "text" }, { type: "tool_use" }] },
    { role: "user", content: [{ type: "text", text: "<system-reminder>unterminated" }] },
  ],
}
const lineage = Object.fromEntries(Object.entries(conversations).map(([name, messages]) => [name, {
  history: computeLineageHash(messages as never),
  messages: computeMessageHashes(messages as never),
  blocks: computeMessageBlockHashes(messages as never),
}]))
const overlaps = {
  prefix: measurePrefixOverlap(["a", "b", "c"], ["a", "b", "x", "c"]),
  suffix: measureSuffixOverlap(["a", "b", "c"], ["z", "b", "c", "q", "c"]),
}

rmSync(dir, { recursive: true, force: true })

const reference = {
  digests, legacyGeneration, v1Generations, v1Snapshot, legacyGenerations,
  assignmentAfterGeneration: assignmentAfter.generation,
  resourceKey: rk, resourceKeyWithProject: rk2, claimPath, tombstonePath, lineage, overlaps,
  // JSON.stringify drops `content: undefined`; the Blood test reads a missing key as undefined.
  conversations,
}
const files: Record<string, string> = {
  "store-v1.json": v1,
  "store-v3-pending.json": v3Pending,
  "store-v3.json": v3,
  "store-legacy-in.json": legacyIn,
  "store-legacy-out.json": legacyOut,
  "sidecar-v1-in.json": sidecarV1,
  "sidecar-v1-upgraded.json": sidecarUpgraded,
  "sidecar-v2-in.json": sidecarV2In,
  "sidecar-v2-out.json": sidecarV2Out,
  "reference.json": `${JSON.stringify(reference, null, 2)}\n`,
}
for (const [name, text] of Object.entries(files)) writeFileSync(join(here, name), text)

// The Blood tests embed the fixtures as raw strings.
const constName = (name: string): string => `REF_${name.replace(/\.json$/, "").replace(/[^a-z0-9]+/gi, "_").toUpperCase()}`
let blood = "namespace blood_meridian.session\n\n"
blood += "// Generated by docs/session-reference/gen.ts from Meridian's own code. Do not edit.\n"
for (const [name, text] of Object.entries(files)) {
  if (text.includes("\"###")) throw new Error(`${name} cannot be a raw string`)
  blood += `\npriv const ${constName(name)}: str = r###"${text}"###\n`
}
writeFileSync(join(repo, "session_fixtures.blood"), blood)
console.log(`wrote ${Object.keys(files).length} fixtures to ${here}`)
