// Golden cases for the token, credential-store, refresh and owned-source
// modules; gen.ts calls this after its own sections. Every token and account
// here is synthetic; store files live in a fresh temporary directory.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

export default async function more(up: string, L: string[], lit: (s: string) => string): Promise<void> {
  const token = await import(`${up}/src/proxy/codex/token.ts`)
  const credentials = await import(`${up}/src/proxy/chatgpt/credentials.ts`)
  const lease = await import(`${up}/src/proxy/chatgpt/lease.ts`)
  const owned = await import(`${up}/src/proxy/chatgpt/owned.ts`)
  const dir = mkdtempSync(join(tmpdir(), "chatgpt-goldens-store-"))
  const b64 = (s: string) => Buffer.from(s).toString("base64url")
  const tok = (payload: string) => `${b64('{"alg":"none"}')}.${b64(payload)}.sig`

  L.push(`priv fn g_claims(t: str) -> str {
    blood_meridian.openai.stringify(codex_token_claims_json(decode_codex_token(.Some(t.clone()))))
}

priv fn g_store_parse(raw: str) -> str {
    let accounts = parse_store_document("/store.json", .Some(raw.clone())) catch {
        ChatGptStoreCorrupt { path, detail } => return "THROW \${ChatGptStoreCorrupt { path, detail }.message()}",
    }
    serialize_store_document(accounts)
}
`)

  // ---- decodeCodexToken
  const raw = [
    tok('{"exp":1789494103,"iat":1788630103.5,"https://api.openai.com/auth":{"chatgpt_account_id":"ws","chatgpt_account_user_id":"u__ws","chatgpt_user_id":"u","chatgpt_plan_type":"plus"}}'),
    tok('{"exp":"1","iat":null,"https://api.openai.com/auth":[1]}'),
    tok('{"https://api.openai.com/auth":{"chatgpt_plan_type":""}}'),
    tok("[]"), tok("null"), tok("1"), tok('{"exp":1e400}'),
    `x.${b64('{"exp":5}')}==junk.y`, `x.${b64('{"exp":5}').replace(/(.{3})/, "$1 !")}.y`,
    `x.${Buffer.from('{"exp":7}').toString("base64")}.y`, `x..y`, `.${b64("{}")}.`,
    `x.${Buffer.from([0xef, 0xbb, 0xbf, ...Buffer.from("{}")]).toString("base64url")}.y`,
    `x.${Buffer.from([0x7b, 0x22, 0x61, 0x22, 0x3a, 0x22, 0xff, 0x22, 0x7d]).toString("base64url")}.y`,
  ]
  L.push('test "golden: decodeCodexToken (codex/token.ts)" {')
  for (const t of raw) L.push(`    assert g_claims(${lit(t)}) == ${lit(JSON.stringify(token.decodeCodexToken(t)))}`)
  L.push("}", "")

  // ---- renewalDueAt
  const DAY = 86_400_000
  const NOW = 1_800_000_000_000
  const timed = (iat: number, exp: number) => tok(JSON.stringify({ iat: iat / 1000, exp: exp / 1000 }))
  const cases: Array<[string | null, number | null, number | undefined]> = [
    [timed(NOW, NOW + 10 * DAY), NOW + 10 * DAY, undefined],
    [timed(NOW + 1, NOW + 10 * DAY + 3), NOW + 10 * DAY + 3, undefined],
    [timed(NOW + 0.5, NOW + 7), NOW + 7, undefined],
    [timed(NOW, NOW + 10 * DAY), NOW + 10 * DAY, 6 * 3_600_000],
    [timed(NOW, NOW + DAY), NOW + 2 * DAY, 240 * 3_600_000],
    ["opaque", NOW, 3_600_000], [null, NOW, undefined], ["", NOW, undefined], [timed(NOW, NOW), null, undefined],
  ]
  L.push('test "golden: renewalDueAt (chatgpt/owned.ts)" {')
  for (const [t, e, i] of cases) {
    const due = owned.renewalDueAt({ accessToken: t, expiresAt: e }, i)
    L.push(`    assert blood_meridian.openai.number_string(renewal_due_at(${t === null ? ".None" : `.Some(${lit(t)})`}, ${e === null ? ".None" : `.Some(${e}.0)`}, ${i === undefined ? ".None" : `.Some(${i}.0)`})) == ${lit(String(due))}`)
  }
  L.push("}", "")

  // ---- the store document: upstream reads each file, then a leased commit
  // rewrites it, so both the parse and the serialisation are upstream's.
  const docs = [
    `{"version":1,"accounts":[]}`,
    `{"version":1,"accounts":[{"accountUserId":"u1","accountId":"ws","refreshToken":"r1","email":"","accessToken":5,"expiresAt":1.5,"tokenRotatedAt":"x","exchangeStartedAt":null,"extra":true,"renewals":[{"at":1,"outcome":"kept","cause":"","issuedAt":2,"expiresAt":"3"},{"at":"1","outcome":"kept"},{"at":2,"outcome":"bogus"},null,{"at":3,"outcome":"refused","cause":"${"c".repeat(64)}","expiresAt":9}]},{"accountUserId":"u2","accountId":"ws","refreshToken":"r2","email":"a@example.invalid","renewals":[{"at":1,"outcome":"x"}]}]}`,
    `{"version":1,"accounts":[{"accountUserId":"u3","accountId":"ws","refreshToken":"r3","renewals":[{"at":4,"outcome":"unverified","cause":"${"d".repeat(65)}"}],"accessToken":"t\\u00e9\\n"}]}`,
    `{"version":1.0,"accounts":[]}`, `{"version":"1","accounts":[]}`, `{"accounts":[]}`, `{"version":null}`, `{"version":1,"accounts":{}}`,
    `{"version":1,"accounts":[[]]}`, `{"version":1,"accounts":[{"accountUserId":"u","accountId":"","refreshToken":"r"}]}`, `[]`, `nope`, ``,
  ]
  const lockPath = join(dir, "store.json.lock")
  const held = await lease.acquireWriterLease({ lockPath, waitMs: 0 })
  L.push('test "golden: credential store parse and serialisation (chatgpt/credentials.ts)" {')
  for (const doc of docs) {
    const path = join(dir, "store.json")
    writeFileSync(path, doc)
    const store = credentials.createChatGptCredentialStore({ path, lease: held })
    let out: string
    try {
      const accounts = store.readAccounts()
      if (accounts.length > 0) {
        store.commitAccount(accounts[0].accountUserId, (c: unknown) => c)
        out = readFileSync(path, "utf8")
      } else {
        out = `{\n  "version": 1,\n  "accounts": []\n}\n`
      }
    } catch (e) {
      out = `THROW ${(e as Error).message.replace(path, "/store.json")}`
    }
    L.push(`    assert g_store_parse(${lit(doc)}) == ${lit(out)}`)
  }
  L.push("}", "")
  held.release()

  // ---- windows, plans, credit rates
  const cw = await import(`${up}/src/proxy/codex/windows.ts`)
  const gw = await import(`${up}/src/proxy/chatgpt/windows.ts`)
  const plan = await import(`${up}/src/proxy/codex/plan.ts`)
  const rates = await import(`${up}/src/proxy/chatgpt/creditRates.ts`)
  L.push(`priv fn g_headers(pairs: [(str, str)], now: f64) -> str {
    let h = FetchHeaders.new()
    for p in pairs { h.set(p.0, p.1) catch { _ => {} } }
    let rl = chatgpt_rate_limit_from_headers(h)
    let until = chatgpt_cooldown_until(rl, now)
    let c = chatgpt_credits_from_headers(h)
    "\${blood_meridian.openai.stringify(rate_limit_json(rl))}|\${blood_meridian.openai.stringify(num_or_null(until))}|\${blood_meridian.openai.stringify(codex_credits_json(c))}|\${credits_can_serve(c)}"
}

priv fn g_plan(v: Option<str>) -> str {
    let d = describe_codex_plan(v)
    let o = blood_meridian.openai.Obj.new()
    o.set("slug", str_or_null(d.slug))
    o.set("label", .Str(d.label.clone()))
    o.set("multiplier", str_or_null(d.multiplier))
    o.set("price", str_or_null(d.price))
    "\${blood_meridian.openai.stringify(str_or_null(normalize_codex_plan_slug(v)))}|\${blood_meridian.openai.stringify(o.finish())}"
}

priv fn g_rate(model: str, at: f64) -> str {
    match codex_credit_rate(model, at) {
        .Found { rate, usd_fallback, approximate } => {
            let r = blood_meridian.openai.Obj.new()
            r.set("input", blood_meridian.openai.num(rate.input))
            r.set("cachedInput", blood_meridian.openai.num(rate.cached_input))
            r.set("output", blood_meridian.openai.num(rate.output))
            let o = blood_meridian.openai.Obj.new()
            o.set("ok", .Bool(true))
            o.set("rate", r.finish())
            o.set("source", .Str(if usd_fallback { "usd_fallback" } else { "rate_card" }))
            o.set("approximate", str_or_null(approximate))
            blood_meridian.openai.stringify(o.finish())
        }
        .UnknownModel => "{\\"ok\\":false,\\"reason\\":\\"unknown_model\\"}",
        .RateExpired => "{\\"ok\\":false,\\"reason\\":\\"rate_expired\\"}",
    }
}

priv fn g_burn(ms: [BurnMetric], now: f64) -> str {
    let r = credit_burn(ms, now)
    let o = blood_meridian.openai.Obj.new()
    match r.0 {
        .Idle { window_minutes } => {
            o.set("status", .Str("idle"))
            o.set("windowMinutes", blood_meridian.openai.num(window_minutes))
        }
        .UnknownRate { window_minutes, models } => {
            o.set("status", .Str("unknown_rate"))
            o.set("windowMinutes", blood_meridian.openai.num(window_minutes))
            let l: Vec<std.json.Value> = []
            for m in models { l.push(.Str(m.clone())) }
            o.set("models", blood_meridian.openai.list(move l))
        }
        .Burning { credits_per_hour, window_minutes, turns, mix, approximate } => {
            o.set("status", .Str("burning"))
            o.set("creditsPerHour", blood_meridian.openai.num(credits_per_hour))
            o.set("windowMinutes", blood_meridian.openai.num(window_minutes))
            o.set("turns", blood_meridian.openai.num_u64(turns))
            let l: Vec<std.json.Value> = []
            for m in mix {
                let e = blood_meridian.openai.Obj.new()
                e.set("model", .Str(m.0.clone()))
                e.set("share", blood_meridian.openai.num(m.1))
                l.push(e.finish())
            }
            o.set("mix", blood_meridian.openai.list(move l))
            let a: Vec<std.json.Value> = []
            for x in approximate { a.push(.Str(x.clone())) }
            o.set("approximate", blood_meridian.openai.list(move a))
        }
    }
    let rep: Vec<str> = []
    for x in r.1 { rep.push("\${x.0}:\${x.1}") }
    "\${blood_meridian.openai.stringify(o.finish())}|\${std.text.join(rep, ",")}"
}
`)
  L.push('test "golden: codexWindowLabel (codex/windows.ts)" {')
  for (const x of [1, 59, 89, 90, 3599, 3600, 5399, 5400, 86399, 86400, 129600, 18000, 604800, 2592000, 1.5, 0.4, 0, -5]) {
    L.push(`    assert codex_window_label(.Some(${String(x).includes(".") ? x : x + ".0"})) == ${lit(cw.codexWindowLabel(x))}`)
  }
  L.push("}", "")
  const NOWS = 1_800_000_000_000
  const hcases: Array<Array<[string, string]>> = [
    [["x-codex-primary-window-minutes", "300"], ["x-codex-primary-used-percent", "100"], ["x-codex-primary-reset-after-seconds", "120"], ["x-codex-secondary-window-minutes", "10080"], ["x-codex-secondary-used-percent", "100.0"], ["x-codex-secondary-reset-at", "1800086400"]],
    [["x-codex-primary-window-minutes", "300"], ["x-codex-primary-used-percent", "99.9"], ["x-codex-primary-reset-at", "1800000060"]],
    [["x-codex-primary-window-minutes", "43200"], ["x-codex-primary-used-percent", "100"], ["x-codex-primary-reset-at", "1999999999"]],
    [["x-codex-primary-window-minutes", " 0x10 "], ["x-codex-primary-used-percent", "1e2"], ["x-codex-primary-reset-at", "0"], ["x-codex-primary-reset-after-seconds", "-1"]],
    [["x-codex-primary-window-minutes", "abc"], ["x-codex-secondary-window-minutes", "60"], ["x-codex-secondary-used-percent", "100"], ["x-codex-secondary-reset-at", "1799999999"]],
    [["x-codex-primary-used-percent", "100"], ["x-codex-primary-reset-at", "1800000600"]],
    [["x-codex-credits-has-credits", " TRUE "], ["x-codex-credits-unlimited", "False"], ["x-codex-credits-balance", "0"]],
    [["x-codex-credits-has-credits", "True"], ["x-codex-credits-unlimited", "False"], ["x-codex-credits-balance", "12.50"]],
    [["x-codex-credits-has-credits", "False"], ["x-codex-credits-unlimited", "True"]],
    [["x-codex-credits-has-credits", "True"]],
  ]
  L.push('test "golden: chatGptRateLimitFromHeaders, chatGptCooldownUntil, chatGptCreditsFromHeaders (chatgpt/windows.ts)" {')
  for (const pairs of hcases) {
    const h = new Headers(pairs)
    const rl = gw.chatGptRateLimitFromHeaders(h)
    const c = gw.chatGptCreditsFromHeaders(h)
    const out = `${JSON.stringify(rl)}|${JSON.stringify(gw.chatGptCooldownUntil(rl, NOWS))}|${JSON.stringify(c)}|${gw.creditsCanServe(c)}`
    L.push(`    assert g_headers([${pairs.map(([k, v]) => `(${lit(k)}, ${lit(v)})`).join(", ")}], ${NOWS}.0) == ${lit(out)}`)
  }
  L.push("}", "")
  L.push('test "golden: normalizeCodexPlanSlug and describeCodexPlan (codex/plan.ts)" {')
  for (const v of [null, "", "  ", "pro", "PRO", "chatgpt-pro-plan", "ChatGPT Team Plan", "team_x", "teamx", "self_serve_business_prolite", "business_premium", "enterprise_business", "businessx", "business standard", "pro_5x", "legacy_pro_5x", "pro-20x", "pro lite", "prolite", "go", "free", "plus", "some_FUTURE__tier ", "plan", "chatgpt", "x-plan", "edu"]) {
    const d = plan.describeCodexPlan(v)
    L.push(`    assert g_plan(${v === null ? ".None" : `.Some(${lit(v)})`}) == ${lit(`${JSON.stringify(plan.normalizeCodexPlanSlug(v))}|${JSON.stringify({ slug: d.slug, label: d.label, multiplier: d.multiplier, price: d.price })}`)}`)
  }
  L.push("}", "")
  L.push('test "golden: codexCreditRate (chatgpt/creditRates.ts)" {')
  const promo = Date.parse("2026-11-22T00:00:00Z")
  for (const m of ["gpt-6-astra", "GPT-6.1-SOL", "gpt-5.6-sol", "gpt-daybreak-blue-latest", "gpt-5.6-sol-2026-01-02", "gpt-5", "gpt-5-mini-2025-08-07", "gpt-5.4", "gpt-6.2-sol", "gpt-6-astra-law", "o3", "claude-opus-4-6", "", "gpt-5.2-2026-1-02"]) {
    for (const at of [0, promo - 1, promo]) L.push(`    assert g_rate(${lit(m)}, ${at}.0) == ${lit(JSON.stringify(rates.codexCreditRate(m, at)))}`)
  }
  L.push("}", "")
  L.push('test "golden: creditBurn (chatgpt/creditRates.ts)" {')
  const T = 1_790_000_000_000
  const metric = (dt: number, model: string, i: number, c: number, o: number) => ({ timestamp: T - dt, model, inputTokens: i, cacheReadInputTokens: c, outputTokens: o })
  const sets = [
    [],
    [metric(1000, "gpt-6-luna", 1000, 500, 200)],
    [metric(1000, "gpt-6-luna", 1000, 500, 200), metric(2 * 3600_000, "gpt-5.5", 10, 0, 0), metric(4 * 3600_000, "gpt-5.5", 99, 0, 0)],
    Array.from({ length: 6 }, (_, k) => metric(k * 60_000, k % 2 ? "gpt-5.6-sol" : "gpt-6-sol", 100 * k, 10, 5)),
    [metric(1000, "gpt-6-luna", 0, 0, 0), metric(2000, "mystery", 5, 0, 0), metric(3000, "mystery", 5, 0, 0), metric(3000, "gpt-5", 5, 1, 1), metric(4000, "abc", 1, 0, 0)],
    [metric(-1000, "gpt-6-luna", 5, 0, 0), metric(3600_000, "gpt-6-luna", 5, 0, 0)],
  ]
  for (const ms of sets) {
    const reported: string[] = []
    const r = rates.creditBurn(ms, T, (m: string, reason: string) => reported.push(`${m}:${reason}`))
    const ordered = r.status === "burning" ? { status: r.status, creditsPerHour: r.creditsPerHour, windowMinutes: r.windowMinutes, turns: r.turns, mix: r.mix, approximate: r.approximate } : r
    const lits = ms.map(m => `BurnMetric { timestamp: ${m.timestamp}.0, model: ${lit(m.model)}, input_tokens: ${m.inputTokens}.0, cache_read_input_tokens: ${m.cacheReadInputTokens}.0, output_tokens: ${m.outputTokens}.0 }`)
    L.push(`    assert g_burn(${ms.length ? `[${lits.join(", ")}]` : "Vec<BurnMetric>.new()"}, ${T}.0) == ${lit(`${JSON.stringify(ordered)}|${reported.join(",")}`)}`)
  }
  L.push("}", "")
  // ---- health, the oc-codex pool, and /wham/usage reading
  const health = await import(`${up}/src/proxy/chatgpt/health.ts`)
  const pool = await import(`${up}/src/proxy/codex/pool.ts`)
  const usage = await import(`${up}/src/proxy/codex/usage.ts`)
  L.push(`priv fn g_verdict(v: BackendVerdict) -> str {
    let o = blood_meridian.openai.Obj.new()
    o.set("status", .Str(v.status.as_str()))
    if v.error is .Some(e) { o.set("error", .Str(e.clone())) }
    blood_meridian.openai.stringify(o.finish())
}

priv fn g_pool(text: str) -> str {
    match parse_codex_pool("/pool.json", .Text(text.clone())) {
        .Err(e) => "{\\"pool\\":null,\\"error\\":\\"\${e.as_str()}\\"}",
        .Ok(p) => {
            let items: Vec<std.json.Value> = []
            for a in p.accounts { items.push(codex_pool_account_json(a)) }
            "{\\"pool\\":{\\"path\\":\\"/pool.json\\",\\"accounts\\":\${blood_meridian.openai.stringify(blood_meridian.openai.list(move items))}},\\"error\\":null}"
        }
    }
}

priv fn g_wham(token: str, account_id: str, usage_body: str, reset_status: u16, reset_body: str) -> str {
    let c = CodexCredentials { account_id: .Some(account_id.clone()), access_token: .Some(token.clone()), email: .Some("fallback@example.invalid") }
    let .Ok(t) = usable_token(c, 1000.0) else { return "error" }
    let body = gj(usage_body)
    let .Ok(u) = read_usage_body(c, t.1, .Some(body), 1000.0) else { return "error" }
    let rb = gj(reset_body)
    let err: Option<CodexUsageError> = if reset_status == 200 { .None } else { .Some(classify_usage_status(reset_status)) }
    let rc = reset_credits(blood_meridian.openai.get(body, "rate_limit_reset_credits"), err, .Some(rb))
    let ws: Vec<std.json.Value> = []
    for w in u.windows {
        let o = blood_meridian.openai.Obj.new()
        o.set("type", .Str(w.window_type.clone()))
        o.set("utilization", num_or_null(w.utilization))
        o.set("resetsAt", num_or_null(w.resets_at))
        o.set("limitWindowSeconds", num_or_null(w.limit_window_seconds))
        ws.push(o.finish())
    }
    let r = blood_meridian.openai.Obj.new()
    r.set("availableCount", num_or_null(rc.available_count))
    r.set("applicableAvailableCount", num_or_null(rc.applicable_available_count))
    r.set("listedCount", num_or_null(rc.listed_count))
    if rc.credits is .Some(cs) {
        let l: Vec<std.json.Value> = []
        for x in cs {
            let o = blood_meridian.openai.Obj.new()
            o.set("status", .Str("available"))
            o.set("expiresAt", num_or_null(x.expires_at))
            l.push(o.finish())
        }
        r.set("credits", blood_meridian.openai.list(move l))
    } else { r.set("credits", .Null) }
    r.set("error", if rc.error is .Some(e) { .Str(e.as_str()) } else { .Null })
    let o = blood_meridian.openai.Obj.new()
    o.set("windows", blood_meridian.openai.list(move ws))
    o.set("planType", str_or_null(u.plan_type))
    o.set("email", str_or_null(u.email))
    o.set("resetCredits", r.finish())
    o.set("credits", codex_credits_json(u.credits))
    o.set("fetchedAt", blood_meridian.openai.num(u.fetched_at))
    blood_meridian.openai.stringify(o.finish())
}
`)
  L.push('test "golden: chatGptVerdict (chatgpt/health.ts)" {')
  const counts: Array<Record<string, unknown>> = [
    { mode: "owned", serving: false, accounts: 1, eligible: 0, ready: 0, unavailable: {} },
    { mode: "follow-external", serving: false, accounts: 1, eligible: 0, ready: 0, unavailable: {} },
    { mode: "owned", serving: true, accounts: 0, eligible: 0, ready: 0, unavailable: {} },
    { mode: "owned", serving: true, accounts: 2, eligible: 0, ready: 0, unavailable: { no_authority: 1, disabled: 1 } },
    { mode: "owned", serving: true, accounts: 2, eligible: 2, ready: 0, unavailable: {}, nextSeatFreeAt: "" },
    { mode: "owned", serving: true, accounts: 4, eligible: 0, ready: 0, unavailable: { expired: 2, bogus: 1, excluded: 1 }, nextSeatFreeAt: "soon" },
  ]
  for (const c of counts) {
    const un = Object.entries(c.unavailable as Record<string, number>).map(([k, v]) => `(${lit(k)}, ${v})`).join(", ")
    L.push(`    assert g_verdict(chatgpt_verdict(ChatGptSeatCounts { mode: .${c.mode === "owned" ? "Owned" : "FollowExternal"}, serving: ${c.serving}, accounts: ${c.accounts}, eligible: ${c.eligible}, ready: ${c.ready}, unavailable: ${un ? `[${un}]` : "Vec<(str, u64)>.new()"}${c.nextSeatFreeAt !== undefined ? `, next_seat_free_at: .Some(${lit(c.nextSeatFreeAt as string)})` : ""} })) == ${lit(JSON.stringify(health.chatGptVerdict(c)))}`)
  }
  L.push("}", "")

  L.push('test "golden: readCodexPool (codex/pool.ts)" {')
  const poolPath = join(dir, "pool.json")
  process.env.MERIDIAN_CODEX_POOL_PATH = poolPath
  for (const doc of [
    `{"version":3,"accounts":[{"accountId":"ws","accountUserId":"u__ws","organizationId":"","email":"a@example.invalid","accountLabel":"L","planType":"pro","accessToken":"t","expiresAt":1.5,"enabled":"no"},{"planType":"x"},null,{"email":"b@example.invalid","enabled":false,"expiresAt":"5"}]}`,
    `{"version":3,"accounts":{}}`, `{"version":"3","accounts":[]}`, `[]`, `nope`,
  ]) {
    writeFileSync(poolPath, doc)
    L.push(`    assert g_pool(${lit(doc)}) == ${lit(JSON.stringify({ ...pool.readCodexPool(), ...(pool.readCodexPool().pool ? { pool: { ...pool.readCodexPool().pool, path: "/pool.json" } } : {}) }))}`)
  }
  delete process.env.MERIDIAN_CODEX_POOL_PATH
  L.push("}", "")

  L.push('test "golden: fetchCodexAccountUsage reading (codex/usage.ts)" {')
  const utok = tok(JSON.stringify({ exp: 9e9, "https://api.openai.com/auth": { chatgpt_account_id: "ws", chatgpt_user_id: "u" } }))
  const ucases: Array<[string, number, string]> = [
    [`{"account_id":"ws","user_id":"u","plan_type":"pro","email":"","rate_limit":{"primary_window":{"used_percent":100,"limit_window_seconds":18000,"reset_at":1800000000.5},"secondary_window":{"reset_at":5},"x":{}},"credits":{"has_credits":true,"unlimited":"yes","balance":12},"rate_limit_reset_credits":{"available_count":2,"applicable_available_count":"1"}}`, 200, `{"available_count":1.5,"credits":[{"status":"available","expires_at":"2026-03-01"},{"status":"available","expires_at":"garbage"},{"status":"available","expires_at":"2026-01-02T03:04:05.678+01:00"},{"status":"expired"}]}`],
    [`{"account_id":"ws","rate_limit":[],"credits":{"balance":" "},"rate_limit_reset_credits":[]}`, 429, `{}`],
    [`{"user_id":"u","credits":{"balance":"1e3","overage_limit_reached":true}}`, 200, `{"available_count":4,"credits":"x"}`],
    [`{"credits":[]}`, 401, `{}`],
  ]
  for (const [ub, rs, rb] of ucases) {
    const fetchImpl = (async (url: string) => {
      if (String(url).endsWith("/wham/usage")) return new Response(ub, { status: 200 })
      return new Response(rb, { status: rs })
    }) as unknown as typeof fetch
    const out = await usage.fetchCodexAccountUsage({ accountId: "ws", accountUserId: null, accessToken: utok, email: "fallback@example.invalid" }, { fetchImpl, now: 1000 })
    L.push(`    assert g_wham(${lit(utok)}, "ws", ${lit(ub)}, ${rs}, ${lit(rb)}) == ${lit(out.usage ? JSON.stringify(out.usage) : "error")}`)
  }
  L.push("}", "")
  rmSync(dir, { recursive: true, force: true })
}
