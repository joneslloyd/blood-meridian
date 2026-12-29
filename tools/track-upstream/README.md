# Upstream tracking

`track.ts` turns a new Meridian release into a list of port work. It compares
the version pinned in `UPSTREAM_VERSION` with a newer `meridian-v*` tag and
writes a Markdown report to `docs/upstream/<tag>.md`. A daily GitHub Actions
workflow (`.github/workflows/track-upstream.yml`) runs the report step and
opens one `Track upstream <tag>` issue per release.

## What the report covers

The report has these sections, each computed between the two tags:

| Section | Contents |
| --- | --- |
| Summary and port work | Headline counts, changed source per module, and a checklist of concrete tasks. |
| Changelog | Upstream `CHANGELOG.md` entries after the pinned version, up to the new tag. |
| Specification documents | `goal-and-requirements.md`, `ARCHITECTURE.md`, every `SPEC.md` and `*.spec.md`, `.agents/references/api-contract.md`, `docs/configuration.md` and `E2E.md`: which sections were added, removed or changed, with line counts, then the diff. |
| Source changes by module | Changed files under `src/`, `bin/`, `apps/desktop/` and `plugin/`, grouped by the modules in `ARCHITECTURE.md`'s table. Each file lists the Blood files mapped to it and the root Blood files whose text cites it. |
| Anthropic dependencies | `@anthropic-ai/*` versions in `bun.lock`. The transport port reproduces the pinned Agent SDK, so a change there is port work. |
| Environment variables | Variables the code starts or stops reading, variables whose read sites changed, and names added to or dropped from `docs/configuration.md`, each checked against `docs/config-inventory.md`. |
| Harness fixtures | Which upstream files cited by `harness/fixtures/manifest.json` changed, and the result of the committed `extract.ts --check` run against the new tree. |
| Model golden inputs | Whether `tools/goldens/models/ref.ts` still runs, which reference values moved, and how `models_golden_tests.blood` would change. |

The report step clones Meridian into a temporary directory (`git clone
--filter=blob:none`, about 15 seconds) and checks both tags out there. It never
touches `upstream/`. To run the committed `extract.ts --check` against another
tree, it copies `harness/` into the temporary directory beside a link to that
tree, so `harness/fixtures/extract.ts` needs no option for it.

## Run it

You need Bun and Git. To check for a new release, run this from the repository
root:

```sh
bun tools/track-upstream/track.ts
```

It prints `Up to date` when the pinned version is the latest. Otherwise it
writes `docs/upstream/<tag>.md` and prints the summary.

Other runs:

```sh
bun tools/track-upstream/track.ts --to meridian-v1.102.0           # a given release
bun tools/track-upstream/track.ts --from meridian-v1.98.0 --to meridian-v1.101.0 \
  --out /tmp/sample.md                                             # dry run between any two tags
bun tools/track-upstream/track.ts --issue-body /tmp/issue.md       # also a compact copy for an issue
bun tools/track-upstream/track.ts --keep                           # keep the temporary clone
bun tools/track-upstream/track.ts --bump                           # report, then bump (below)
bun test tools/track-upstream                                      # unit tests for lib.ts
```

Set `TRACK_UPSTREAM_TMP` to choose where the temporary clone goes.

### Bump

`--bump` writes the report, then:

1. Fetches the tag into `upstream/` and checks it out.
2. Writes `<tag> <sha>` to `UPSTREAM_VERSION`.
3. Runs `bun setup.ts` in `harness/` (installs upstream's dependencies, replaces
   the real Claude binaries, and builds `dist/`).
4. Runs `bun fixtures/extract.ts --check` to show drift, then `bun
   fixtures/extract.ts` to regenerate the scenarios and manifest.
5. Regenerates `models_golden_tests.blood` with `ref.ts` (under a temporary
   `HOME`) and `gen.ts`, then runs `blood test models_golden_tests.blood`.
6. Runs `bun run.ts --self-check` (macOS only, because of the sandbox).

It refuses to start if `upstream/`, `UPSTREAM_VERSION`, `harness/fixtures/` or
`models_golden_tests.blood` has uncommitted changes. It commits nothing. A
failing drift check or `blood test` is reported but does not fail the bump,
since that failure is the port work; any other failing step makes it exit 1.

## Act on a report

To take a release on, work through the report's checklist:

1. Run `bun tools/track-upstream/track.ts --bump` and review `git diff`.
2. If `extract.ts` refused to regenerate, a cited upstream test or title has
   gone: re-read the test, update `harness/fixtures/scenarios.ts`, and run
   `bun fixtures/extract.ts` again.
3. If `ref.ts` failed, `models.ts` changed its API: update `ref.ts` and
   `gen.ts`, then regenerate the goldens.
4. Read each changed spec section and update the Blood files the source table
   names. Start with the files under **cited by**; they port the changed file
   directly.
5. Add new environment variables to `docs/config-inventory.md` and port them in
   `config*.blood`; retire removed ones.
6. Run `blood test`, then the harness against Blood Meridian, until neither
   shows differences.
7. Commit the bump, the regenerated fixtures and goldens, the Blood changes and
   `docs/upstream/<tag>.md` together, and close the issue.

## Keep the module map current

`module-map.json` assigns each upstream path to a module and each module to the
plan tasks (`docs/plan.md`) and root Blood files that port it. Rules match in
order, specific ones first, and `files` overrides the Blood files for one
upstream file. A Blood glob that matches nothing yet is shown as planned.

Update the map when:

- the report warns that `ARCHITECTURE.md`'s module table and the map disagree;
- a new Blood file prefix appears, such as `server_*.blood` for P3;
- a module lands in an unexpected group, or in `unmapped`.

The **cited by** column needs no maintenance: it comes from the `upstream
src/…` references in each Blood file's header comment.

## The workflow

`.github/workflows/track-upstream.yml` runs daily at 06:23 UTC and on demand
(`workflow_dispatch`) on `ubuntu-24.04`. It runs the report step only, never
`--bump`. When there is a new release, it uploads the full report as the
`upstream-report` artifact (kept 90 days) and opens an issue titled `Track
upstream <tag>` with the compact report as its body: inline diffs are dropped
and the body is capped at 60,000 characters, under GitHub's 65,536 limit. It
opens no issue if one with that exact title already exists, open or closed, so
closing an issue without bumping does not bring it back the next day.

The workflow uses the default `GITHUB_TOKEN`. The workflow-level
`permissions` block is empty and the job has only `contents: read` (checkout)
and `issues: write`. Every action is pinned to a full commit SHA, and the
checkout does not persist credentials.

## Limits

- Environment variable names built with template literals (``
  `MERIDIAN_${x}` ``) are not detected, and `CLAUDE_PROXY_X` is folded into
  `MERIDIAN_X`.
- Section diffs match headings by their full path, so a renamed heading shows
  as one removed and one added section.
- Renamed files show as a removal and an addition.
- The fixture check and the golden comparison run against the committed
  fixtures and goldens, which describe the pinned version. In a dry run whose
  `--to` is the pinned version they pass by construction.
