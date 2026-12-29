# Blood Meridian: agent instructions

Blood Meridian is a drop-in Blood port of Meridian (`rynfar/meridian`). Read
`README.md` first.

## Blood

This is a Blood package (`package.blood` plus `.blood` files). Blood is newer
than most models' training data, so write it from the docs, not from memory:

- Read `~/.blood/toolchains/v0.0.26/share/skill/SKILL.md` and its
  `references/` (`language.md`, `traps.md`, `errors.md`, `packages.md`) before
  writing Blood.
- Run `blood guide` for syntax, `blood guide std` for typed stdlib signatures,
  and `blood guide list` for all topics.
- Before writing a helper, search for an existing one with `blood pkg search
  <kw>` and `blood map --sig 'std.*<kw>*'`.
- Inner loop: edit, then `blood test`. Finish gate: `blood check`, `blood lint`,
  and `blood build` for binaries.
- Put `~/.blood/bin` on `PATH`.

## Specification

Meridian's own documents are the specification. Do not write a parallel spec.
The pinned version is in `UPSTREAM_VERSION` and checked out in `upstream/`:

- `upstream/goal-and-requirements.md`, `upstream/ARCHITECTURE.md`.
- The `SPEC.md` in each module under `upstream/src/`.
- `upstream/.agents/references/api-contract.md`.
- `upstream/docs/configuration.md` for every endpoint, variable, and command.
- `upstream/E2E.md` for black-box procedures.

Never edit `upstream/`. It is a pinned submodule.

## Testing

A subsystem is done when the side-by-side harness in `harness/` shows no
differences between Meridian and Blood Meridian for it. Pure logic also gets
Blood unit tests (`test "..." { ... }` blocks). The harness is TypeScript run
with Bun, on purpose: it must not share an HTTP stack with the code it tests.

## Public repository rules

This repository is public. Never commit:

- OAuth tokens, API keys, or anything from `~/.claude*` or
  `~/.config/meridian/profiles/`.
- Real profile names, email addresses, organisation IDs, or account UUIDs.
- Conversation content from real sessions.

Live CLI recordings go in the gitignored `recordings/` directory. Only cleaned
copies, with every identifier replaced by a placeholder, go in
`harness/fixtures/recorded/`. Before each commit, run `git diff --cached` and
check for any of the above.

## Drop-in contract

Blood Meridian must match Meridian on: port 3456, environment variables, config
files under `~/.config/meridian/`, state under `~/.cache/meridian/`, HTTP routes,
response headers, and the dashboard. When in doubt, Meridian's behaviour wins,
including its quirks.
