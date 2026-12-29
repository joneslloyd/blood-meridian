// Reference verdicts for lineage verification (task P1c).
//
// Rebuilds the scenarios of upstream's lineage tests with Meridian's own
// lineage.ts and records what `verifyLineage`, `formatLineageMismatch` and
// `inheritSdkUuids` return for each. Every input is synthetic.
//
//   bun docs/session-reference/gen-lineage.ts
//
// Writes lineage-verdicts.json here and session_fixtures_lineage.blood in
// the repository root.

import { writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import {
  computeLineageHash,
  computeMessageBlockHashes,
  computeMessageHashes,
  formatLineageMismatch,
  inheritSdkUuids,
  verifyLineage,
  type SessionState,
} from "../../upstream/src/proxy/session/lineage"

type Message = { role: string; content: unknown }
const here = import.meta.dir
const repo = resolve(here, "../..")

const msg = (role: string, content: unknown): Message => ({ role, content })
const text = (value: string) => ({ type: "text", text: value })
const reminder = (body: string) => `<system-reminder>\n${body}\n</system-reminder>`
const user = (...blocks: string[]): Message => ({ role: "user", content: blocks.map(text) })
const assistant = (value: string): Message => ({ role: "assistant", content: [text(value)] })
const toolCall = (id: string): Message => ({
  role: "assistant",
  content: [
    { type: "thinking", thinking: `why ${id}`, signature: "sig" },
    { type: "tool_use", id, name: "bash", input: { command: id } },
  ],
})
const toolResult = (...ids: string[]): Message => ({
  role: "user", content: ids.map((id) => ({ type: "tool_result", tool_use_id: id, content: `${id} output` })),
})

/** A session as storeSession writes it (lineage-regroup.test.ts `stored`). */
function stored(messages: Message[], uuids?: Array<string | null>, blocks = true): SessionState {
  return {
    claudeSessionId: "sdk-source",
    lastAccess: 0,
    messageCount: messages.length,
    lineageHash: computeLineageHash(messages),
    messageHashes: computeMessageHashes(messages),
    ...(blocks ? { messageBlockHashes: computeMessageBlockHashes(messages) } : {}),
    ...(uuids ? { sdkMessageUuids: uuids } : {}),
  }
}
const uuidsFrom = (messages: Message[], from = 0, reply: string | null = "uuid-reply") =>
  [...messages.map((m, i) => m.role === "assistant" && i >= from ? `uuid-${i}` : null), reply]

interface Scenario { name: string; session: SessionState; incoming: Message[]; compactionSurvival?: boolean }
const scenarios: Scenario[] = []
const add = (name: string, session: SessionState, incoming: Message[], compactionSurvival?: boolean) =>
  scenarios.push({ name, session, incoming, ...(compactionSurvival ? { compactionSurvival } : {}) })

const abcd = [msg("user", "a"), msg("assistant", "b"), msg("user", "c"), msg("assistant", "d")]
const six = [msg("user", "a"), msg("assistant", "b"), msg("user", "c"), msg("assistant", "d"), msg("user", "e"), msg("assistant", "f")]

// lineage-unit.test.ts
add("lineage-unit.test.ts: returns diverged for an unverifiable legacy session",
  { claudeSessionId: "sdk-1", lastAccess: 0, messageCount: 0, lineageHash: "" }, [msg("user", "hi")])
add("lineage-unit.test.ts: returns continuation when prefix matches exactly",
  stored([msg("user", "hello"), msg("assistant", "hi")], undefined, false),
  [msg("user", "hello"), msg("assistant", "hi"), msg("user", "how are you?")])
add("lineage-unit.test.ts: returns diverged when no per-message hashes and lineage mismatches",
  { claudeSessionId: "sdk-1", lastAccess: 0, messageCount: 2, lineageHash: "abcd1234" }, [msg("user", "different")])
add("lineage-unit.test.ts: returns undo when prefix matches but suffix differs",
  { ...stored(abcd, undefined, false), sdkMessageUuids: [null, "uuid-1", null, "uuid-2"] },
  [msg("user", "a"), msg("assistant", "b"), msg("user", "new")])
{
  const msgs = [...six, msg("user", "g")]
  add("lineage-unit.test.ts: returns diverged when messages grow after a cached message changed",
    { ...stored(msgs, undefined, false), sdkMessageUuids: [null, "uuid-1", null, "uuid-2", null, "uuid-3", null] },
    [...six, msg("user", "g-modified"), msg("assistant", "h"), msg("user", "i")])
}
add("lineage-unit.test.ts: ignores cache_control changes when verifying a strict continuation",
  stored([{ role: "user", content: [{ type: "text", text: "hi", cache_control: { type: "ephemeral" } }] }, assistant("yo")]),
  [{ role: "user", content: [{ type: "text", text: "hi" }] }, assistant("yo"), user("more")])
add("lineage-unit.test.ts: replays a replacement assistant tail instead of dropping it",
  { ...stored(abcd, undefined, false), sdkMessageUuids: [null, "uuid-1", null, "uuid-2"] },
  [msg("user", "a"), msg("assistant", "b"), msg("user", "c"), msg("assistant", "d-modified")])
add("lineage-unit.test.ts: returns diverged when identical messages are replayed (same count, same content)",
  stored([msg("user", "hello")], undefined, false), [msg("user", "hello")])
add("lineage-unit.test.ts: replays a summarized head (compaction)",
  stored(six, undefined, false), [msg("user", "summary"), msg("user", "e"), msg("assistant", "f"), msg("assistant", "new response"), msg("user", "continue")])
add("lineage-unit.test.ts: replays a summarized head and preserves the legacy opt-in",
  stored(six, undefined, false), [msg("user", "summary"), msg("user", "e"), msg("assistant", "f"), msg("assistant", "new response"), msg("user", "continue")], true)
{
  const s = [msg("user", "a"), msg("assistant", "b"), msg("user", "large tool result"), msg("assistant", "d"), msg("user", "e"), msg("assistant", "f")]
  const incoming = [...s]
  incoming[2] = msg("user", "pruned tool result")
  incoming.push(msg("user", "continue"))
  add("lineage-unit.test.ts: keeps an equal-length pruned head on the stored checkpoint", stored(s, undefined, false), incoming)
}
{
  const s = [...six, msg("user", "shared-1"), msg("assistant", "shared-2")]
  add("lineage-unit.test.ts: does not false-detect compaction when suffix hashes appear at wrong positions (regression #283)",
    { ...stored(s, undefined, false), sdkMessageUuids: [null, "u1", null, "u2", null, "u3", null, "u4"] },
    [msg("user", "shared-1"), msg("assistant", "shared-2"), msg("user", "completely-new"), msg("assistant", "also-new")])
}
{
  const s = [user("go"), toolCall("t1"), toolResult("t1")]
  add("lineage-unit.test.ts: resumes from only the newly appended parallel tool result",
    stored(s), [user("go"), toolCall("t1"), toolResult("t1", "t2")])
  add("lineage-unit.test.ts (adapted): without block hashes an extended trailing slot is not an append-only continuation",
    stored(s, undefined, false), [user("go"), toolCall("t1"), toolResult("t1", "t2")])
  add("lineage-unit.test.ts (adapted): a repeated tool_use_id is not an append-only continuation",
    stored(s), [user("go"), toolCall("t1"), toolResult("t1", "t1")])
  add("lineage-unit.test.ts: continues when the trailing tool-result turn gains appended text blocks",
    stored(s), [user("go"), toolCall("t1"), { role: "user", content: [...(toolResult("t1").content as unknown[]), text("reminder")] }])
  add("lineage-unit.test.ts (adapted): text appended to a plain user slot is not an append-only continuation",
    stored([user("go"), assistant("A"), user("plain")]), [user("go"), assistant("A"), user("plain", "more")])
  add("lineage-unit.test.ts: continues on the #767 signature: trailing message extended, history grown",
    stored(s), [user("go"), toolCall("t1"), toolResult("t1", "t2"), assistant("done"), user("next")])
}
{
  const s = [...six, msg("user", "g"), msg("assistant", "h")]
  add("lineage-unit.test.ts: does not resume with nothing left to send (compaction reaching the end)",
    stored(s, undefined, false), [msg("user", "x"), msg("user", "e"), msg("assistant", "f"), msg("user", "g"), msg("assistant", "h")], true)
}

// lineage-regroup.test.ts
const regroup = (name: string, s: Message[], incoming: Message[]) => add(`lineage-regroup.test.ts: ${name}`, stored(s, uuidsFrom(s)), incoming)
regroup("two user messages merged into one", [user("a"), user("b"), assistant("A1"), user("c")], [user("a", "b"), assistant("A1"), user("c"), assistant("A2"), user("d")])
regroup("one user message split into two", [user("a", "b"), assistant("A1"), user("c")], [user("a"), user("b"), assistant("A1"), user("c"), assistant("A2"), user("d")])
regroup("a reminder-only user message added between turns", [user("a"), assistant("A1"), user("b"), assistant("A2"), user("c")], [user("a"), assistant("A1"), user(reminder("added")), user("b"), assistant("A2"), user("c"), assistant("A3"), user("d")])
regroup("a reminder-only user message dropped right before an assistant turn", [user("a"), user(reminder("gone")), assistant("A1"), user("b")], [user("a"), assistant("A1"), user("b"), assistant("A2"), user("c")])
regroup("a reminder-only message dropped from the stored history's last user run", [user("a"), assistant("A1"), user(reminder("gone")), user("b")], [user("a"), assistant("A1"), user("b"), assistant("A2"), user("c")])
regroup("several regrouped runs in one history", [user("a"), user("b"), assistant("A1"), user(reminder("x")), user("c"), assistant("A2"), user("d")], [user("a", "b"), assistant("A1"), user("c"), assistant("A2"), user("d"), assistant("A3"), user("e")])
regroup("an undo after a regroup forks at the moved assistant", [user("a"), user(reminder("x")), user("b"), assistant("A1"), user("c"), assistant("A2"), user("d")], [user("a", "b"), assistant("A1"), user("c-edited")])
regroup("an edited block inside a regrouped run", [user("a"), user("b"), assistant("A1"), user("c")], [user("a", "b-edited"), assistant("A1"), user("c"), assistant("A2"), user("d")])
regroup("reordered blocks", [user("a"), user("b"), assistant("A1"), user("c")], [user("b", "a"), assistant("A1"), user("c"), assistant("A2"), user("d")])
regroup("a block moved across an assistant turn", [user("a"), user("b"), assistant("A1"), user("c")], [user("a"), assistant("A1"), user("b", "c"), assistant("A2"), user("d")])
regroup("a dropped user message that held real text", [user("a"), user("b"), assistant("A1"), user("c")], [user("a"), assistant("A1"), user("c"), assistant("A2"), user("d")])
regroup("text appended to the stored history's trailing user slot", [user("a")], [user("a", "b"), assistant("A1")])
regroup("text appended after a reminder-only trailing run", [assistant("A0"), user(reminder("x")), user("a")], [assistant("A0"), user("a", "b"), assistant("A1")])
regroup("a reminder with text beside it is content, not a reminder-only message", [user("a"), user(`${reminder("x")}\n`), assistant("A1"), user("b")], [user("a"), assistant("A1"), user("b"), assistant("A2"), user("c")])
regroup("a run holding a block the hash ignores", [user("a"), user("b"), assistant("A1"), user("c")], [{ role: "user", content: [text("a"), { type: "thinking", thinking: "t", signature: "s" }, text("b")] }, assistant("A1"), user("c"), assistant("A2"), user("d")])
regroup("a regroup in the trailing user run, which no reply follows yet", [user("a"), assistant("A1"), user(reminder("x")), user("b")], [user("a"), assistant("A1"), user("b")])
{
  const s = [user("a"), user("b"), assistant("A1"), user("c")]
  add("lineage-regroup.test.ts: a session stored without block hashes", stored(s, uuidsFrom(s), false), [user("a", "b"), assistant("A1"), user("c"), assistant("A2"), user("d")])
}
{
  // An interrupted mapping withholds its SDK proof: only clientLineageHash.
  const s = [user("a"), user("b"), assistant("A1"), user("c")]
  const session = stored(s, uuidsFrom(s))
  add("interruptedTurn: a regrouped interrupted mapping keeps its withheld proof",
    { ...session, lineageHash: "", clientLineageHash: session.lineageHash }, [user("a", "b"), assistant("A1"), user("c"), assistant("A2"), user("d")])
}

const strip = (value: unknown): unknown => JSON.parse(JSON.stringify(value, (key, v) => key === "lastAccess" ? undefined : v))
const verdicts = scenarios.map((s) => {
  const result = verifyLineage(s.session, s.incoming as never, s.compactionSurvival ? { compactionSurvival: true } : {})
  const formatted = result.type === "diverged" && result.mismatch ? formatLineageMismatch(result.mismatch) ?? null : null
  const inherited = "session" in result ? inheritSdkUuids(result.session, result, s.incoming as never) : null
  return { ...s, session: strip(s.session), result: strip(result), formatted, inherited }
})
const json = JSON.stringify(verdicts, null, 1)
writeFileSync(join(here, "lineage-verdicts.json"), `${json}\n`)
if (json.includes("\"###")) throw new Error("fixture cannot be a raw string")
writeFileSync(join(repo, "session_fixtures_lineage.blood"),
  `namespace blood_meridian.session\n\n// Generated by docs/session-reference/gen-lineage.ts from Meridian's own code. Do not edit.\n\npriv const REF_LINEAGE_VERDICTS: str = r###"${json}"###\n`)
console.log(`wrote ${verdicts.length} lineage verdicts`)
