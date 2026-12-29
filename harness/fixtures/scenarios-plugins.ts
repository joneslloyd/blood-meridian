/**
 * Plugin scenarios (PL1, and L3 for the plugin admin routes).
 *
 * The opencode-scrub plugin is the published
 * `@rynfar/meridian-plugin-opencode-scrub@0.2.0`, fetched and integrity-
 * checked by `bun setup.ts` into `harness/.vendor/`, never taken from the
 * operator's `~/.config`. Each side gets its own copy under the sandbox config
 * dir, installed the way upstream's docs/plugins.md says (`npm install` into
 * the config dir, absolute path in `plugins.json`). The copy is input, not
 * state, so it is left out of the state comparison.
 *
 * The comparison that matters is the CLI record: the system prompt the CLI
 * receives after the plugin's `onRequest` hook has scrubbed it.
 */
import type { Scenario } from "../lib/scenario"
import { capturedHeaders, frame, once, upstreamJson, type Helpers, type Msg } from "./common"

const PLUGIN_DIR = "home/.config/meridian/node_modules/@rynfar/meridian-plugin-opencode-scrub"

export function buildPluginScenarios(h: Helpers, reseed: (name: string) => void): Scenario[] {
  const out: Scenario[] = []
  for (const stream of [true, false]) {
    const name = `plugin-opencode-scrub-${stream ? "stream" : "nonstream"}`
    reseed(name)
    const body = { ...upstreamJson("fixtures/opencode-request.json"), stream }
    const events = stream
      ? [h.messageStart(), h.textBlockStart(0), h.textDelta(0, "ok"), h.blockStop(0), h.messageDelta(), h.messageStop(), h.assistantMessage([{ type: "text", text: "ok" }])]
      : [h.assistantMessage([{ type: "text", text: "ok" }])]
    out.push({
      name,
      task: "PL1",
      description: `The captured OpenCode request${stream ? ", streamed," : ", non-streamed,"} through the opencode-scrub 0.2.0 plugin registered in plugins.json: the CLI's system prompt is the scrubbed one. Also /health's plugin block and /plugins/list.`,
      sources: [
        "plugin-integration.test.ts :: Plugin integration — end-to-end via HTTP › reads plugins.json from MERIDIAN_CONFIG_DIR when no plugin path is given",
        "plugin-integration.test.ts :: Plugin integration — end-to-end via HTTP › loads an absolute-path plugin and applies its onRequest hook to a live request",
        "fixtures/opencode-request.json",
        "fixtures/client-headers.json :: opencode[0]",
        "E2E.md :: Scrub plugin headless acceptance",
        "docs/plugins.md",
      ],
      copies: [{ from: ".vendor/opencode-scrub-0.2.0", to: PLUGIN_DIR }],
      files: [{ path: "home/.config/meridian/plugins.json", content: { plugins: [{ path: `{ROOT}/${PLUGIN_DIR}/dist/index.js`, enabled: true }] } }],
      stateExcludes: ["home/.config/meridian/node_modules"],
      requests: [
        { method: "POST", path: "/v1/messages", headers: { ...capturedHeaders("opencode", 0), "x-request-id": `harness-req-${name}` }, body },
        { method: "GET", path: "/health" },
        { method: "GET", path: "/plugins/list" },
      ],
      cli: [once(frame(events as Msg[], "ok")), {}, {}],
    })
  }
  return out
}
