<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/blood-meridian-dark.svg">
    <img src="docs/brand/blood-meridian-light.svg" alt="Blood Meridian" width="1280">
  </picture>
</p>

# Blood Meridian

Blood Meridian is a port of [Meridian](https://github.com/rynfar/meridian) to
the [Blood programming language](https://github.com/anomalyco/blood). It is a
drop-in replacement: it listens on the same port, reads the same environment
variables and config files, keeps the same on-disk state, and serves the same
HTTP routes and dashboard.

All credit for the design and behaviour belongs to Meridian and its author,
Trevor Walker. Blood Meridian is an independent project and is not endorsed by
Meridian. It follows Meridian; it does not replace it. Bugs in Blood Meridian
belong here, not upstream.

> **Status: pre-alpha.** The binary starts and answers Meridian's health and
> admin routes, but does not yet serve model requests. Blood itself is
> pre-alpha, with no backwards compatibility before 1.0. See
> [`SECURITY.md`](SECURITY.md) for what is unaudited.

## Why port it

Meridian runs on Node. A freshly started Meridian has a physical footprint of
about 75 MiB, and a long-running one grows well past that: one instance in
daily use measured 543 MB idle and 853 MB at peak after ten days. The work it
does (a loopback HTTP server, JSON and SQLite bookkeeping, a dashboard, and a
driver for the `claude` CLI) needs a fraction of that in a native binary. The
`claude` CLI that Meridian starts for each request is unchanged, so its memory
use is the same either way. [`tools/bench/`](tools/bench/) measures both
implementations under the same workload.

## How it tracks upstream

The pinned upstream version lives in [`UPSTREAM_VERSION`](UPSTREAM_VERSION), and the matching
source is checked out in the `upstream/` submodule. Meridian's own documents are
the specification: `goal-and-requirements.md`, `ARCHITECTURE.md`, the `SPEC.md`
in each module, and `.agents/references/api-contract.md`.

A daily workflow checks for new Meridian releases and opens an issue listing
the port work each one needs. [`tools/track-upstream/`](tools/track-upstream/)
writes that report and moves the pin.

Correctness is checked by comparison, not by a second test suite. The harness in
[`harness/`](harness/) runs Meridian and Blood Meridian side by side against a
stub `claude` CLI, sends both the same requests, and compares their responses
and stored state. Any difference is a bug in the port.

## Repository layout

The repository is laid out as follows:

| Path | Contents |
| --- | --- |
| `*.blood`, `package.blood` | The Blood Meridian binary. |
| `harness/` | The side-by-side test harness and stub CLI (TypeScript, run with Bun). |
| `spikes/` | Throwaway feasibility programs. |
| `upstream/` | Meridian at the pinned version (git submodule). |

## Licence

MIT. See [`LICENSE`](LICENSE), which carries Meridian's copyright notice as well
as this project's.
