// Reference outputs for the Blood port of @rynfar/meridian-plugin-opencode-scrub
// 0.2.0 and of upstream's plugin loading. Run with bun under a temporary HOME:
//   bun ref.ts <unpacked npm package dir> <upstream checkout>
// It runs the published plugin itself (dist/index.js, dist/scrub.js) and
// upstream's own transform.ts, messages.ts, plugins/loader.ts and stats.ts.
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, readFileSync, rmSync, realpathSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"

const PKG = process.argv[2]
const UP = process.argv[3]
if (!PKG || !UP) throw new Error("usage: bun ref.ts <package dir> <upstream dir>")
// Upstream's modules resolve paths under HOME; keep them inside a scratch one.
if (!process.env.HOME || !realpathSync(process.env.HOME).startsWith(realpathSync(tmpdir()))) {
  throw new Error("run with HOME set to a temporary directory, such as HOME=\"$(mktemp -d)\"")
}

const manifest = JSON.parse(readFileSync(join(PKG, "package.json"), "utf8"))
if (manifest.name !== "@rynfar/meridian-plugin-opencode-scrub" || manifest.version !== "0.2.0") {
  throw new Error(`expected @rynfar/meridian-plugin-opencode-scrub@0.2.0, got ${manifest.name}@${manifest.version}`)
}
const plugin = (await import(join(PKG, "dist/index.js"))).default
const { scrubOpencodeFingerprints } = await import(join(PKG, "dist/scrub.js"))
const transform = await import(`${UP}/src/proxy/transform.ts`)
const messages = await import(`${UP}/src/proxy/messages.ts`)
const loader = await import(`${UP}/src/proxy/plugins/loader.ts`)
const stats = await import(`${UP}/src/proxy/plugins/stats.ts`)

// ---- Synthetic system prompts, written for these tests in the shape of
// OpenCode's anthropic.txt, its environment() append, and an OhMyOpenCode
// Sisyphus persona. None is copied from those projects.

const VANILLA = `You are OpenCode, the best coding agent on the planet.

You are an interactive command-line tool for software engineering work. Follow the rules below and use your tools to help.

IMPORTANT: Do not invent URLs.

If the user asks for help or wants to give feedback inform them of the following:
- ctrl+p lists the available actions
- To give feedback, users should report the issue at
  https://github.com/anomalyco/opencode/issues

When the user directly asks about OpenCode (eg. "can OpenCode do..."), or asks how to use an OpenCode feature, use the WebFetch tool to read the OpenCode docs at https://opencode.ai/docs

# Tone and style
Answer briefly.

# Professional objectivity
Prefer accuracy to agreement. It is best for the user if OpenCode honestly applies the same standards to every idea.

# Code references
Cite code as \`file_path:line_number\`.
`

const POWERED = "You are powered by the model named claude-opus-4-6. The exact model ID is anthropic/claude-opus-4-6\n"
const ENV = `Here is some useful information about the environment you are running in:
<env>
  Working directory: /work/project
  Is directory a git repo: yes
  Platform: darwin
  Today's date: Tue Dec 29 2026
</env>
`
const DIRS = "<directories>\n</directories>"

const SISYPHUS = `You are "Sisyphus" - a capable agent with orchestration from OhMyOpenCode. Named after the myth.

<Role>
Phase 0 - Intent Gate: classify the request before acting.
Delegate search to explore and librarian; consult Oracle on hard calls.
</Role>
<omo-env>
  Current date: 2026-12-29
  Timezone: Europe/Budapest
</omo-env>

`

const CLAUDE_MD = "\nInstructions from: /work/project/CLAUDE.md\n# Project rules\nCommit with OpenCode-style messages; the opencode binary stays lowercase.\n"

const prompts: Record<string, string> = {
  "empty": "",
  "unrelated": "You are Claude Code, Anthropic's CLI.\n\n# Tone\nBe concise and direct.",
  "unrelated with trailing space": "Plain prompt.  \n\n\n",
  "vanilla": VANILLA,
  "vanilla with env": VANILLA + "\n" + POWERED + ENV + DIRS,
  "vanilla with env and CLAUDE.md": VANILLA + "\n" + POWERED + ENV + DIRS + CLAUDE_MD,
  "env only": POWERED + ENV,
  "env at start": ENV + "Rules follow.",
  "env without final newline": "Rules.\n" + ENV.slice(0, -1),
  "env twice": "Rules.\n" + ENV + "Middle.\n" + ENV + "End.",
  "env windows path": "Rules.\n" + ENV.replace("/work/project", "C:\\Users\\Ada\\project") + "Tail.",
  "env crlf": ("Rules.\n" + ENV + "Tail.").replace(/\n/g, "\r\n"),
  "powered-by without model": "Rules.\nYou are powered by the model named \nTail.",
  "powered-by at end": "Rules.\nYou are powered by the model named claude-haiku-4-5",
  "sisyphus": SISYPHUS + POWERED + ENV + DIRS,
  "sisyphus with CLAUDE.md": SISYPHUS + POWERED + ENV + DIRS + CLAUDE_MD,
  "sisyphus bold (OMO 4.x)": SISYPHUS.replace('"Sisyphus"', "**Sisyphus**"),
  "sisyphus marker mid-sentence": SISYPHUS.replace("from OhMyOpenCode.", "from OhMyOpenCode, named"),
  "sisyphus marker on next line": 'You are "Sisyphus" the agent\nfrom OhMyOpenCode.\nRest.',
  "sisyphus agent-identity (OMO 4.x)": "<agent-identity>\nAlways identify as Sisyphus from OhMyOpenCode.\n</agent-identity>\n" + SISYPHUS,
  "omo-env unclosed": "A\n<omo-env>\n  x\nB",
  "identity twice": "You are OpenCode, the best coding agent on the planet.\nOne.\nYou are OpenCode, the best coding agent on the planet.\nTwo.",
  "identity without newline": "You are OpenCode, the best coding agent on the planet.",
  "identity mid-line": "Note: You are OpenCode, the best coding agent on the planet. Really.\n\n\nNext.",
  "feedback without its link": "If the user asks for help or wants to give feedback, say so.\nThat is all.",
  "feedback link on last line": "A\nIf the user asks for help or wants to give feedback go to github.com/anomalyco/opencode",
  "docs paragraph": "When the user directly asks about OpenCode, read https://opencode.ai/docs/agents first.\n\nAfter.",
  "brand boundaries": "OpenCode xOpenCode OpenCodex OpenCode_ _OpenCode 'OpenCode' OpenCode2 (OpenCode) opencode OPENCODE",
  "brand next to unicode": "\u00e9OpenCode OpenCode\u00e9 \u2014OpenCode\u2014 \u{1F600}OpenCode",
  "blank line runs": "a\n\n\nb\n\n\n\n\nc\r\n\r\n\r\nd",
  "trailing unicode space": "text\u00a0\u2028\u3000\ufeff",
  "leading space only": "   \n\t",
  "objectivity alone": "It is best for the user if OpenCode honestly applies rigour.",
}

const scrub: Record<string, { out: string; again: string }> = {}
for (const [name, text] of Object.entries(prompts)) {
  const out = scrubOpencodeFingerprints(text)
  scrub[name] = { out, again: scrubOpencodeFingerprints(out) }
}

// ---- The plugin's onRequest through upstream's own pipeline, from the
// request body's `system` field as server.ts reads it.
const systems: Array<{ adapter: string; system?: unknown }> = [
  { adapter: "opencode", system: VANILLA + "\n" + POWERED + ENV },
  { adapter: "opencode", system: [{ type: "text", text: VANILLA }, { type: "text", text: POWERED + ENV + DIRS }] },
  { adapter: "opencode", system: [{ type: "text", text: "x-anthropic-billing-header: cc_version=1" }, { type: "image", text: "ignored" }, { type: "text", text: "" }, { type: "text", text: SISYPHUS, cache_control: { type: "ephemeral" } }] },
  { adapter: "opencode" },
  { adapter: "opencode", system: "" },
  { adapter: "opencode", system: "You are Claude Code, Anthropic's CLI." },
  { adapter: "opencode", system: 42 },
  { adapter: "claude-code", system: VANILLA },
  { adapter: "pi", system: VANILLA },
  { adapter: "crush", system: VANILLA },
  { adapter: "openai", system: VANILLA },
  { adapter: "passthrough", system: [{ type: "text", text: SISYPHUS }] },
]
const pipeline = transform.buildPipeline([], [plugin])
const requests = systems.map(({ adapter, system }) => {
  const systemContext = messages.extractSystemText(system)
  const ctx = transform.runTransformHook(pipeline, "onRequest", transform.createRequestContext({
    adapter, body: { system }, headers: new Headers(), model: "m", messages: [], systemContext, stream: false, workingDirectory: "/tmp",
  }), adapter)
  return { adapter, system: system === undefined ? null : JSON.stringify(system), systemContext: ctx.systemContext }
})

// ---- Upstream's loader against real files: the published package under a
// config directory, plugins.json variants, and symbolic links in plugins/.
// `@PKG@` is the package directory, `@ROOT@` the temporary root.
const loaderCases: Array<{ name: string; config: string | null; pluginDir: boolean; links: string[] }> = [
  { name: "absolute entry", config: '{"plugins":[{"path":"@PKG@/dist/index.js","enabled":true}]}', pluginDir: true, links: [] },
  { name: "disabled entry", config: '{"plugins":[{"path":"@PKG@/dist/index.js","enabled":false}]}', pluginDir: true, links: [] },
  { name: "enabled missing", config: '{"plugins":[{"path":"@PKG@/dist/index.js"}]}', pluginDir: false, links: [] },
  { name: "enabled truthy and falsy", config: '{"plugins":[{"path":"@PKG@/dist/index.js","enabled":0},{"path":"@PKG@/dist/index.js","enabled":"yes"}]}', pluginDir: true, links: [] },
  { name: "listed twice", config: '{"plugins":[{"path":"@PKG@/dist/index.js","enabled":1},{"path":"@PKG@/dist/index.js","enabled":true}]}', pluginDir: true, links: [] },
  { name: "no config, no plugin dir", config: null, pluginDir: false, links: [] },
  { name: "relative entry not in the directory", config: '{"plugins":[{"path":"nope.js","enabled":true}]}', pluginDir: true, links: [] },
  { name: "invalid JSON", config: '{"plugins":[', pluginDir: true, links: [] },
  { name: "plugins not an array", config: '{"plugins":{"path":"@PKG@/dist/index.js"}}', pluginDir: true, links: [] },
  { name: "discovered link", config: null, pluginDir: true, links: ["scrub.js"] },
  { name: "relative entry disables a discovered link", config: '{"plugins":[{"path":"scrub.js","enabled":false}]}', pluginDir: true, links: ["scrub.js"] },
  { name: "config entry then discovered link", config: '{"plugins":[{"path":"@PKG@/dist/index.js","enabled":true}]}', pluginDir: true, links: ["scrub.js", "notes.txt", ".js"] },
]
const root = realpathSync(mkdtempSync(join(tmpdir(), "bm-plugins-")))
const loads: Array<{ name: string; list: string; reload: string; line: string | null }> = []
try {
  for (const c of loaderCases) {
    const caseRoot = join(root, String(loads.length))
    const cfg = join(caseRoot, "cfg")
    const pkg = join(cfg, "node_modules", "@rynfar", "meridian-plugin-opencode-scrub")
    mkdirSync(join(pkg, "dist"), { recursive: true })
    for (const f of ["package.json", "dist/index.js", "dist/scrub.js"]) writeFileSync(join(pkg, f), readFileSync(join(PKG, f)))
    const pluginDir = join(cfg, "plugins")
    if (c.pluginDir) mkdirSync(pluginDir)
    for (const l of c.links) symlinkSync(join(pkg, "dist", "index.js"), join(pluginDir, l))
    const configPath = join(cfg, "plugins.json")
    if (c.config !== null) writeFileSync(configPath, c.config.replaceAll("@PKG@", pkg))
    const loaded = await loader.loadPlugins(pluginDir, configPath)
    const list = JSON.stringify({
      plugins: loaded.map((p: any) => ({
        name: p.name, description: p.description, version: p.version, adapters: p.adapters, hooks: p.hooks,
        status: p.status, path: p.path,
        ...(p.error ? { error: p.error } : {}),
        ...(p.status === "active" ? { stats: stats.getPluginStats(p.name) } : {}),
      })),
    })
    const reload = JSON.stringify({ success: true, plugins: loaded.map((p: any) => ({ name: p.name, status: p.status, hooks: p.hooks, ...(p.error ? { error: p.error } : {}) })) })
    const count = (s: string) => loaded.filter((p: any) => p.status === s).length
    const line = loaded.length > 0 ? `[PROXY] Plugins loaded: ${count("active")} active, ${count("disabled")} disabled, ${count("error")} errors` : null
    const strip = (s: string) => s.replaceAll(caseRoot, "@ROOT@")
    loads.push({ name: c.name, list: strip(list), reload: strip(reload), line })
  }
} finally {
  rmSync(root, { recursive: true, force: true })
}

console.log(JSON.stringify({
  metadata: { name: plugin.name, version: plugin.version, description: plugin.description, adapters: plugin.adapters, hooks: Object.keys(plugin).filter(k => k.startsWith("on")) },
  prompts, scrub, requests, loaderCases, loads,
}, null, 1))
