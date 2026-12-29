# ChatGPT golden tests

These scripts regenerate `chatgpt_golden_tests.blood` from upstream's own
ChatGPT and Codex modules (`src/proxy/chatgpt/`, `src/proxy/codex/`,
`src/proxy/upstream/provider.ts`), so the Blood port can be checked byte for
byte after an upstream bump.

To regenerate the golden tests, run these commands from the repository root:

```sh
HOME="$(mktemp -d)" bun tools/goldens/chatgpt/gen.ts "$PWD/upstream" > chatgpt_golden_tests.blood
blood test chatgpt_golden_tests.blood
```

`gen.ts` covers the request and stream path, the catalogue and the settings;
`more.ts` covers tokens, the credential store, renewal times, usage windows,
credit rates, health, the oc-codex pool and `/wham/usage` reading.

Every input is synthetic. The scripts run with a temporary `HOME`, point
`MERIDIAN_CONFIG_DIR` and `MERIDIAN_CODEX_POOL_PATH` at fresh temporary
directories, and delete them afterwards, so upstream never reads your real
Meridian config, Codex pool or credentials. The one fetch-based function
(`fetchCodexAccountUsage`) gets a stub fetch; nothing contacts a network.
