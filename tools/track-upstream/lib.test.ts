import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  architectureModules,
  canonicalEnv,
  changelogBetween,
  citingBlood,
  diffSections,
  documentedEnvNames,
  envReads,
  expandBlood,
  latestTag,
  loadModuleMap,
  moduleFor,
  sections,
} from "./lib"

test("latestTag orders numerically and ignores other tags", () => {
  const refs = [
    "aaa\trefs/tags/meridian-v1.9.0",
    "bbb\trefs/tags/meridian-v1.101.0",
    "ccc\trefs/tags/meridian-v1.101.0^{}",
    "ddd\trefs/tags/meridian-v1.100.3",
    "eee\trefs/tags/desktop-v9.0.0",
    "fff\trefs/tags/meridian-v2.0.0-rc.1",
  ]
  expect(latestTag(refs)).toBe("meridian-v1.101.0")
  expect(latestTag([])).toBeNull()
})

test("sections nest headings and skip fenced code", () => {
  const md = "intro\n# A\none\n## B\ntwo\n```sh\n# not a heading\n```\n# C\nthree\n## B\nfour\n"
  expect(sections(md).map((s) => s.path)).toEqual(["(preamble)", "A", "A › B", "C", "C › B"])
  expect(sections(md)[2]!.body).toContain("# not a heading")
})

test("diffSections reports added, removed and changed sections", () => {
  const a = "# A\nx\n# B\ny\n# C\nz\n"
  const b = "# A\nx\n# B\ny\ny2\n# D\nw\n"
  expect(diffSections(a, b)).toEqual([
    { path: "B", change: "changed", added: 1, removed: 0 },
    { path: "D", change: "added", added: 1, removed: 0 },
    { path: "C", change: "removed", added: 0, removed: 1 },
  ])
})

test("changelogBetween takes (from, to]", () => {
  const cl = "# Changelog\n\n## [1.3.0](x) (d)\n\n* c\n\n## [1.2.0](x) (d)\n\n* b\n\n## 1.1.0\n\n* a\n"
  const e = changelogBetween(cl, "meridian-v1.1.0", "meridian-v1.3.0")
  expect(e.map((x) => x.version)).toEqual(["1.3.0", "1.2.0"])
  expect(e[1]!.body).toBe("* b")
})

test("architectureModules reads the module spec table", () => {
  const md = "| Module | Spec | Code |\n|---|---|---|\n| Proxy core | [`proxy-core`](src/proxy/SPEC.md) | `src/proxy/` |\n"
  expect(architectureModules(md)).toEqual([{ id: "proxy-core", spec: "src/proxy/SPEC.md" }])
})

test("module map: specific rules win over proxy-core", () => {
  const rules = loadModuleMap(join(import.meta.dir, "module-map.json"))
  expect(moduleFor("src/proxy/profileCli.ts", rules)?.id).toBe("profiles-routing")
  expect(moduleFor("src/proxy/sessionStore.ts", rules)?.id).toBe("session")
  expect(moduleFor("src/proxy/adapter.ts", rules)?.id).toBe("adapters")
  expect(moduleFor("src/proxy/server.ts", rules)?.id).toBe("proxy-core")
  expect(moduleFor("src/proxy/backends/antigravityRuntime.ts", rules)?.id).toBe("antigravity-backend")
  expect(moduleFor("src/proxy/backends/chatgpt.ts", rules)?.id).toBe("chatgpt-backend")
  expect(moduleFor("src/__tests__/fixtures/x.json", rules)?.id).toBe("tests")
  expect(moduleFor("src/env.ts", rules)?.id).toBe("config")
  expect(moduleFor("src/utils/x.ts", rules)?.id).toBe("shared")
  expect(moduleFor("README.md", rules)).toBeNull()
})

test("expandBlood separates existing files from planned prefixes", () => {
  expect(expandBlood(["config*.blood", "server_*.blood"], ["config.blood", "config_env.blood", "main.blood"])).toEqual({
    files: ["config.blood", "config_env.blood"],
    planned: ["server_*.blood"],
  })
})

test("citingBlood matches full, shortened and unique bare names only", () => {
  const texts = new Map([
    ["a.blood", "// Port of upstream/src/proxy/models.ts"],
    ["b.blood", "// models.ts:52"],
    ["c.blood", "// see chatgpt/models.ts"],
    ["d.blood", "// session/fingerprint.ts"],
  ])
  const all = ["src/proxy/models.ts", "src/proxy/chatgpt/models.ts", "src/proxy/session/fingerprint.ts"]
  expect(citingBlood("src/proxy/models.ts", texts, all)).toEqual(["a.blood", "b.blood"])
  expect(citingBlood("src/proxy/session/fingerprint.ts", texts, all)).toEqual(["d.blood"])
})

test("envReads finds direct reads, helpers and name constants, outside tests", () => {
  const t = mkdtempSync(join(tmpdir(), "track-env-"))
  mkdirSync(join(t, "src", "__tests__"), { recursive: true })
  writeFileSync(
    join(t, "src", "a.ts"),
    'const p = process.env.MERIDIAN_PORT\nconst q = process.env["LISTEN_FDS"]\nenvBool("CREDENTIALS_READONLY")\nconst K = "MERIDIAN_API_KEY"\n',
  )
  writeFileSync(join(t, "src", "__tests__", "b.test.ts"), "process.env.MERIDIAN_TEST_ONLY\n")
  const reads = envReads(t)
  expect([...reads.keys()].sort()).toEqual(["LISTEN_FDS", "MERIDIAN_API_KEY", "MERIDIAN_CREDENTIALS_READONLY", "MERIDIAN_PORT"])
  expect(reads.get("MERIDIAN_PORT")![0]!.where).toBe("src/a.ts:1")
})

test("documentedEnvNames and canonicalEnv", () => {
  expect([...documentedEnvNames("Set `MERIDIAN_PORT=3457` or `CLAUDE_PROXY_HOST`; `GET` and `PORT` are not names.")]).toEqual([
    "MERIDIAN_PORT",
    "CLAUDE_PROXY_HOST",
  ])
  expect(canonicalEnv("CLAUDE_PROXY_HOST")).toBe("MERIDIAN_HOST")
})
