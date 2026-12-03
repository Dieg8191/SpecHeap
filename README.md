# SpecHeap

**A local-first workspace for Spec-Driven Development.** SpecHeap keeps the full chain from
business intent to proof, lets AI agents write specifications through [MCP](https://modelcontextprotocol.io),
and keeps a human in charge of approving them.

```
Epic  →  Feature  →  Requirement  →  Spec  →  Verification
 why       what         must hold      how        proof
```

Specs written by AI are only useful if you can trust them. SpecHeap makes that trust explicit:
agents can create and propose, **only humans can approve**, and nothing is "verified" until a
verification actually passed.

> **Status: early development (v0.1).** The core, the MCP server, the web UI and the CLI work and
> are covered by tests. It is not published to PyPI yet; see [Status and roadmap](#status-and-roadmap).

## Highlights

- **Traceability you can query.** Every requirement links to the specs that satisfy it and the
  verifications that prove it. Gaps (a requirement with no spec, a spec nobody verifies, a failing
  test) are reported on demand.
- **AI proposes, humans approve.** The rule lives in the core, not in the interfaces: an agent that
  tries to approve gets `FORBIDDEN_FOR_AGENT`, and the MCP server has no approve tool at all.
- **"Verified" means proven.** An item becomes `verified` by itself when all its verifications pass,
  and goes `stale` if one later fails. Nobody can assert it by hand.
- **Changes ripple.** Editing an approved requirement sends it back to review and marks every spec
  and verification built on it as `stale`, so nothing silently drifts.
- **Safe with several writers.** One SQLite file, atomic multi-step operations, unique ids and
  optimistic concurrency, so an agent over MCP and you in the browser can work at the same time.
- **Built for agents to recover on their own.** Errors are structured (`code`, `message`, `hint`),
  and updates must carry the revision the writer last read, so a stale write is rejected with
  `REVISION_CONFLICT` instead of overwriting someone else's work.
- **Three interfaces, one set of rules.** MCP for agents, a web UI for review, a CLI for scripts and
  CI. They all go through the same service layer.

## How it works

### Items

| Level | Answers | Example |
|---|---|---|
| **Epic** | Which goal? | *Traceable specification workspace* |
| **Feature** | Which capability? | *Lifecycle and review workflow* |
| **Requirement** | What must hold? | *WHEN an agent tries to approve, THE SYSTEM SHALL reject it* |
| **Spec** | How is it built? | *Actor-based permissions: modules, contracts, decisions* |
| **Verification** | How do we prove it? | *`pytest tests/test_lifecycle.py::test_agent_cannot_approve`* |

Ids are stable and readable: `EPIC-001`, `FEAT-003`, `REQ-012`, `SPEC-007`, `VER-020`. A spec can
also satisfy other requirements, and a verification can also verify other requirements or specs,
through typed links.

### Lifecycle

```
draft ──▶ proposed ──▶ approved ──▶ implemented ──▶ verified
                          ▲                             │
                          └──── stale ◀── upstream change / failed verification
```

| Transition | Human | AI agent | System |
|---|:-:|:-:|:-:|
| create → `draft` | ✅ | ✅ | |
| `draft` → `proposed` | ✅ | ✅ | |
| `proposed` → `approved` | ✅ | ❌ | |
| `proposed` → `draft` (request changes, with a comment) | ✅ | ❌ | |
| `stale` → `approved` | ✅ | ❌ | |
| `approved` → `implemented` | ✅ | ✅ | |
| `implemented` → `verified` | | | ✅ derived |
| `verified` → `implemented` (a verification is missing a passing result) | | | ✅ derived |
| anything reviewed → `stale` | | | ✅ derived |

### Test cases

Every verification is **manual** (a person runs it; agents can write it but cannot report its
result) or **automated**. A result counts only while the verification is approved. Editing or
moving it, an agent changing what it verifies, or an upstream change clears the result (the
history keeps it). Agents read the evidence people attach with `get_attachment`.

Upgrading from an earlier version changes the database the first time it is opened: existing
verifications become automated and nothing else changes. Stop every SpecHeap process first and
copy `.specheap/` as a backup; older versions cannot open the upgraded database.

Only requirements and specs are implemented and verified; epics, features and verifications stop
at `approved`.

## Quick start

SpecHeap is not on PyPI yet, so install it from source. You need Python 3.12+ and, to build the
web UI, a recent Node.js.

```bash
git clone https://github.com/Dieg8191/SpecHeap.git
cd SpecHeap

python -m venv .venv
source .venv/bin/activate            # Windows: .venv\Scripts\activate
pip install -e .

cd frontend
npm install
npm run build                        # builds the web UI into the Python package
cd ..
```

Then, inside the project you want to specify:

```bash
specheap init       # creates .specheap/specheap.db
specheap serve      # review UI at http://127.0.0.1:8765
```

Connect an agent (next section), let it propose requirements, and approve them in the browser.

## Connect an AI agent

`specheap mcp` is a standard MCP server over **stdio**, so any client that can launch a stdio
server can use it.

### Using SpecHeap on SpecHeap

This repository ships a [`.mcp.json`](.mcp.json), so you can specify SpecHeap with SpecHeap. After
the [quick start](#quick-start) install:

```bash
specheap init          # creates .specheap/specheap.db here (git-ignored: it is your local data)
specheap serve         # the review UI, in another terminal
```

Then open the project in Claude Code. It asks you to approve the project's `specheap` server the
first time; once approved, the agent can read and write your workspace and you review in the UI.

The file simply runs the `specheap` command, so **`specheap` must be on the `PATH` of the
program that launches it**. Either:

- activate the virtual environment where you ran `pip install -e .` and start Claude Code from
  that shell, or
- install SpecHeap as a standalone tool so the command is always available, from the repository
  root: `pipx install -e .` (or `uv tool install -e .`).

If the server shows as failed to connect, `specheap` is not on that `PATH`: run `specheap
--version` in the same shell to check.

### In your own project

Copy the same file to the root of any project (the project needs its own `specheap init`):

```json
{
  "mcpServers": {
    "specheap": {
      "command": "specheap",
      "args": ["mcp", "--root", "."]
    }
  }
}
```

If you would rather not rely on the `PATH`, use the absolute path of the script instead, for
example `/path/to/SpecHeap/.venv/bin/specheap` (on Windows
`C:\path\to\SpecHeap\.venv\Scripts\specheap.exe`). Add `"--readonly"` to the arguments to expose
only the read tools. Run `specheap init` in the project first: the server refuses to start
without a workspace.

### What the agent gets

| Read tools | Write tools |
|---|---|
| `get_overview`: counts, coverage, gaps | `create_item`: always starts as `draft` |
| `list_items`: filtered, paginated | `update_item`: needs the revision you last read |
| `get_item` | `move_item`: give an item another parent |
| `get_context`: an item with its ancestors and descendants (the best first call) | `propose_item`: ask for human review |
| `trace`: up to the epic, down to the proofs | `link_items` / `unlink_items` |
| `get_history`: recent changes to an item, including a reviewer's comment | `mark_implemented` |
| `list_gaps` | `report_verification`: pass, fail, blocked or skipped on an approved automated check |
| `next_work`: approved items ready to build | |
| `get_attachment`: an evidence file a person attached | |

There is no approval tool. When a reviewer sends an item back, it returns to `draft`; the agent
reads the comment with `get_history`, revises the item and proposes it again. The server also offers resources (`specheap://overview`,
`specheap://{type}/{id}`, `specheap://feature/{id}/context`) and four guided prompts:
`decompose_feature`, `draft_specs`, `plan_verifications` and `review_gaps`.

A typical session: ask the agent to run `decompose_feature` on a feature, then `draft_specs` and
`plan_verifications` for each requirement. Everything lands as `proposed` in your review queue.

Errors are structured (`code`, `message`, `hint`) so an agent can recover on its own, for example
`REVISION_CONFLICT` tells it to re-read the item and retry.

## Web UI

`specheap serve` starts a React + Material UI app with a sidebar and seven pages:

| Page | What it is for |
|---|---|
| **Overview** | Items, requirement coverage, open gaps, a status bar, and previews of the review queue, recent activity and next work. |
| **Review** | The queue of proposed and stale items. The list is on the left, the selected item on the right. Approve one item or a selection in bulk. A stale item says why: *"REQ-008 was edited by an agent 2 h ago"*. |
| **Test cases** | Manual checks waiting to be run, plus failed, skipped, passed and unapproved ones. Run them one after another beside the list. |
| **Explorer** | The full traceability tree, filterable by text and status, with verification progress per requirement. |
| **Gaps** | Requirements without a spec or verification, unverified specs, failed verifications and stale items. |
| **Activity** | A timeline of the audit log: who (human, agent or system) did what, and what it set off. Filter by actor or item. |
| **Next work** | Approved requirements and specs that are ready to implement. |

Item pages show the lifecycle stepper, highlighted EARS requirements, verification results with
their evidence, the item's history and the actions you may take. Light and dark themes.

**You can author, not only review.** From an item page you can:

- **Edit** its title and description. Before saving, the dialog tells you what the edit sets off:
  *"This verified item becomes proposed and needs approval again. It also marks 4 dependents as
  stale"*, listing them. If an agent changed the item while you were editing, you see their
  version and must explicitly choose to overwrite it.
- **Add** an epic (from the Explorer or the command palette) or a child of any item (a feature
  under an epic, a requirement under a feature, and so on). It is created as a draft.
- **Link** a spec to more requirements, or a verification to more requirements or specs, and
  remove those links. Statuses derived from verifications follow.
- **Move** an item to another parent, keeping its id and everything below it. The dialog shows
  what the move sets off before you save.
- **Report a result** on an approved verification: pass, fail, blocked or skipped. Fail and
  blocked need an explanation, and you can attach screenshots, logs or PDF files. When all
  verifications of an implemented requirement are approved and pass, it becomes `verified`.
- **Request changes** on a proposal (in Review, press `r`): it goes back to `draft` with your
  comment, which the author, human or agent, sees on the item and in its history.

**It updates by itself.** The page checks for changes every few seconds (a tiny request, paused
while the tab is hidden), so what an agent proposes over MCP appears in your queue without
reloading. The green *Live* dot turns amber if the server cannot be reached.

**Keyboard.** `Ctrl+K` (or `/`) opens a search that jumps to any page or item; typing `req9` goes
straight to `REQ-009`. In Review: `j` / `k` move, `a` approves, `r` requests changes, `x` selects, `o` opens the item.

The UI can approve specs and has no login, so it is built for local use: it binds to loopback,
validates the `Host` header, requires a CSRF token for every action and sends a strict
Content-Security-Policy. Binding to another interface prints a warning; do not expose it to a
network you do not trust.

## Command line

```bash
specheap init                 # create the workspace database
specheap serve                # web UI (--host, --port, --allowed-host)
specheap mcp                  # MCP server over stdio (--readonly)
specheap approve REQ-012      # approve a proposed item, as a human
specheap gaps                 # list traceability gaps; exits 1 if there are any (handy for CI)
specheap gaps --scope FEAT-003
```

Every command takes `--root DIR` (default: the current directory).

## Storage

A workspace is one **SQLite database**, `.specheap/specheap.db`, and it is the only source of
truth. The MCP server, the web UI and the CLI can run against it at the same time, each in its own
process:

- multi-step operations are **atomic**: an edit that marks dependents stale, a result that makes a
  requirement verified, or creating an item either fully happens or not at all;
- writers are serialized, so concurrent agents get **unique ids** and an edit made with an outdated
  revision is rejected instead of overwriting someone else's;
- every change, including the ones the system derives, is recorded in the `audit_log` table;
- the schema is versioned, so future releases can migrate it.

Details, schema and backups: [docs/storage.md](docs/storage.md).

## Project layout

```
MCP server ─┐
Web API ────┼──▶ Service(actor) ──▶ Storage (SQLite)
CLI ────────┘     rules live here
```

```
src/specheap/
  core/       models, lifecycle rules, graph, service, errors (no I/O, no interface code)
  storage/    SQLite adapter and an in-memory adapter for tests
  mcp/        MCP server: a thin adapter over the service, always acting as the agent
  web/        JSON API that also serves the compiled frontend
  cli.py      the `specheap` command
frontend/     React + Vite + Material UI single-page app
tests/        backend tests, run against every storage adapter
docs/         design notes
```

## Development

```bash
pip install -e ".[dev]"
python -m pytest                       # backend tests (memory and SQLite adapters)
ruff check .                           # lint

cd frontend
npm test && npm run typecheck          # frontend tests and type check
npm run dev                            # hot-reloading UI, proxies /api to `specheap serve`
```

The compiled UI is written to `src/specheap/web/static/`, which is git-ignored but bundled into
the Python wheel. Build it (`npm run build`) before packaging a release.

## Status and roadmap

**Works today:** the traceability model and lifecycle, manual and automated test cases with
evidence, atomic SQLite storage, the MCP server (tested over a real stdio connection with the
official SDK client), the review and authoring UI and the CLI. SpecHeap is developed with itself:
its own backlog lives in a SpecHeap workspace that Claude Code reads and writes over MCP.

**Not done yet:**

- Not published to PyPI, so `uvx specheap` does not work yet; there is no CI.
- The MCP server has only been used day to day with Claude Code, on this project. Other agents and
  other people's projects are the next validation step.
- The UI cannot delete items.
- No authentication or multi-user hosting. The web UI is local-only by design for now.

**Planned:** item history and diffs (an `item_versions` table, see
[docs/storage.md](docs/storage.md)), a "code mode" where agents write scripts against the service
instead of chaining tool calls, accessibility work on the UI, and an optional hosted mode.

## Documentation

- [docs/storage.md](docs/storage.md): database schema, transactions, concurrency, migrations.
- [docs/mcp-scope.md](docs/mcp-scope.md): scope and design of the MCP interface (in Spanish).

## License

[MIT](LICENSE)
