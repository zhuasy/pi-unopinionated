# Architecture

Pi runs the agent loop and provides codemode, `read`, `write`, `edit` and `bash`. The [root package](package.json) is the only manifest. Both [Git](bootstrap.sh) and [local](install.sh) setup register it with Pi, then apply the same [profile](scripts/install-profile.mjs). Pi loads extensions and the theme; only `SYSTEM.md` needs a link.

## Design principles

- **Autonomous.** Give the model a choice of tools. Don’t require a planning phase, delegation or a particular order of operations.
- **Informed.** Let the model inspect the evidence it needs. For example, it can filter a log in Codemode before returning the relevant lines.
- **Transparent.** Show what is happening and where to intervene. A short action label expands to the actual script, and a running job has an ID you can stop.

## Agent tools

Start in [`packages/tools/`](packages/tools/). Most names after `tools.` match a file or directory. The `subagents` namespace is registered by `subagents/rex-agents.ts`. For example, [`web/search.ts`](packages/tools/web/search.ts) implements `tools.web.search()` and [`web/open.ts`](packages/tools/web/open.ts) implements `tools.web.open()`. Files in [`web/internal/`](packages/tools/web/internal/) support those two calls. They aren't additional tools.

| Capability | What the agent calls | Where the work happens |
| --- | --- | --- |
| Web search | `tools.web.search()` | [Web search](packages/tools/web/search.ts) validates queries and combines results. [Devin](packages/tools/web/internal/devin.ts) runs each search by default. |
| Read a URL | `tools.web.open()` | [Open](packages/tools/web/open.ts) fetches the page through the [HTTP client](packages/tools/web/internal/network.ts). The [local reader](packages/tools/web/internal/extract.ts) uses Readability for HTML and Poppler for text PDFs. No search provider is involved. |
| Parse and cite a PDF | `tools.pdf.open()`, `tools.pdf.cite()` | The [PDF extension](packages/tools/pdf.ts) calls [Reducto Parse](scripts/reducto-parse.mjs) for structured blocks and tables. Citations come from cached blocks, without a second parse. |
| Edit live documents | `tools.office.create()`, `exec()`, `export()` | The [Office extension](packages/tools/office.ts) calls the Reducto Office MCP server configured in [mcp.json](profile/mcp.json). |
| Inspect and edit working context | `tools.context.load()`, `tools.context.save()` | The [meter](packages/tools/context/meter.ts) reports usage. [Working context](packages/tools/context/history.ts) freezes the request boundary and commits edits only after a successful turn. [Message projection](packages/tools/context/messages.ts) keeps public content and tool links separate from provider internals. |
| Read older evidence (opt-in) | `tools.context.history()` | The [source reader](packages/tools/context/sources.ts) pages eligible originals from the frozen branch, including before compaction. [API and visibility rules](docs/context-history.md). |
| Group exchanges (experimental) | `tools.context.fold()`, `tools.context.zoom()` | [Folds](packages/tools/context/folds.ts) link an agent-written summary to its source IDs. They use the same edit validation as `save()`. |
| [Background jobs](docs/runtime.md#background-jobs) | `tools.jobs.start()`, `read()`, `list()`, `stop()` | [Jobs](packages/tools/jobs.ts) delegates to registered Bash, tracks branch-local handles and renders completion receipts. Opt-in progress and event markers are numeric. Wakes use public metadata only; output comes from the post-hook result. [Node test summaries](packages/tools/job-tests.ts) store counts and allowlisted reasons only. On by default; `PI_JOBS=0` disables registration. |
| [Optional tools](docs/runtime.md#optional-tools) | `tools.choose()`, `tools.devin.quota()` | [Preference UI](packages/tools/choose.ts) and [one-shot quota read](packages/tools/devin.ts). Each requires its own flag. |
| Delegate work | `tools.subagents.spawn()`, `list()`, `send()`, `stop()` | The [Rex extension](packages/tools/subagents/rex-agents.ts) launches Pi processes and exchanges messages over local sockets. [Reply storage](packages/tools/subagents/subagent-artifacts.ts) handles long answers. |

[Devin sign-in](packages/pi-better-devin-auth/extensions/index.ts) supplies the credential for search. The [web entry point](packages/tools/web/internal/register.ts) connects it to the [two Pi tool definitions](packages/tools/web/internal/index.ts). Page reads don't require a login.

Neither [context experiment](docs/runtime.md#working-context) is registered by default. The flags are independent. The reader and fold catalog share one lazy branch lookup per turn; neither changes when Pi compacts. No background summarizer, index service or second transcript is required.

## Human interface and session controls

| To change… | Start here |
| --- | --- |
| Codemode activity and errors | [Renderer](packages/src/ui/compact-ui.ts), [error explanations](packages/src/ui/postmortem.ts), [diff formatting](packages/src/ui/polish.ts), [write previews](packages/src/ui/write-preview.ts) |
| Draft and skill completion | [In-memory slot](packages/src/ui/draft.ts), [explicit Tab completion](packages/src/ui/skill-completion.ts). [Assistant Markdown](packages/src/ui/compact-ui.ts) changes only the display copy. |
| Status line and colors | [Footer](packages/src/ui/footer.ts), [composer](packages/src/ui/footer-editor.ts) and [working spinners](packages/src/ui/spinners/index.ts). [Clean Dark](profile/themes/clean-dark.json) is an optional theme. |
| Subagent status and controls | [Agent strip](packages/tools/subagents/agent-strip.ts) displays activity. [Rex](packages/tools/subagents/rex-agents.ts) handles `/agent` and `/agents`. An in-memory inbox per session routes results within a single TUI. Only the public title and status cross chats. |
| Priority requests and session defaults | [`/fast`](packages/src/core/fast.ts), [shell timeout and clipboard behavior](packages/src/core/session-basics.ts), [profile defaults](profile/defaults.json) |
| Model providers and login | [Codex WebSocket recovery](packages/src/core/codex-recovery.ts), [Devin](packages/pi-better-devin-auth/extensions/index.ts) and [Morph](packages/pi-morph/extensions/morph.ts) |

## Verification

Use the Node 24 version in [`.nvmrc`](.nvmrc) and run `npm ci`. No global Pi install or provider login is needed. Install Poppler (`pdftotext`) to include local PDF extraction. On macOS and Linux, Python 3 enables the [terminal regression test](tests/terminal.py).

```sh
npm run check -- tests/documentation.test.mjs                # local links, headings, assets and example syntax
npm run check -- tests/meter.test.ts                         # one file
npm run check -- --test-name-pattern=preview tests/install.test.mjs
npm run check                                                # all suites and types
```

[The check script](scripts/check.sh) creates a temporary Pi profile and clears inherited Rex and optional tool flags. Focused runs accept Node test flags and paths, not type checks. The full check runs TypeScript, Devin formatting and the test suites. It reports failed groups together, then exits nonzero.

[Context evaluations](evals/context/README.md) are separate from the test suite. Start with `node --import tsx evals/context/run.mjs --hard --arm history` for offline replays. The [48 coding trials](evals/context/coding/README.md) used Pi’s native summarizer and executable package tests, not the fixed checkpoints in the replay harness.

See [setup](docs/setup.md#repository-layout) for installation and profile files, or [runtime behavior](docs/runtime.md) for delegation and context editing.
