# Setup reference

[← README](../README.md) · [Install](#install-options) · [Accounts](#what-stays-on-each-machine) · [Controls](#session-controls) · [Tool settings](#system-prompt-and-tools) · [Development](#repository-layout)

For examples of how to use jobs, delegate reviews or manage context, see the [runtime guide](runtime.md).

## Install options

Choose **one** installation method per profile. The default profile directory is `~/.pi/agent`. Set `PI_CODING_AGENT_DIR` for both installation and launch to use a separate profile.

| Goal | Start here |
| --- | --- |
| Use the bundled prompt, tools and defaults | [Full profile](#full-profile) |
| Keep your own prompt and settings | [Extensions only](#extensions-only) |
| Modify the source or preview changes | [Local checkout](#local-checkout) |

### Full profile

Run the [full setup](../README.md#install) in a macOS or Linux terminal with Git, Bash and curl. No GitHub login is needed. If Pi is missing, [Pi’s installer](https://pi.dev/install.sh) can prompt to install Node.js and npm. Accept its PATH suggestion or follow the printed instructions, then reopen your terminal if needed. In noninteractive environments, provision Node.js 22.19+ and npm first.

To review before running, download [bootstrap.sh](../bootstrap.sh) and read it first. It installs the Git package from the default branch with `pi install`, not a pinned release. Pi manages the checkout under `~/.pi/agent/git/github.com/zhuasy/pi-unopinionated`. Don't edit files there; updates can replace them.

Setup links the system prompt, sets Codemode to `only` with `inlineBudget: 0`, fills missing defaults and creates MCP configuration if absent. An explicit `-codemode` in your tool settings is preserved. It preserves existing prompts, model and theme choices. Changed settings are backed up under `backups/` in the profile. Rerun setup to reapply the profile. Neither history nor folds is enabled by the installer.

### Extensions only

Use `pi install git:github.com/zhuasy/pi-unopinionated` instead of full setup to register the tools, providers, UI and available theme without applying the profile. On stock Pi start with `pi --tools +codemode` to expose the bundled tools. For persistence set `"defaultTools": ["+codemode"]` in `~/.pi/agent/settings.json`. If you already have a list, append `+codemode` for a modifier list or `codemode` for an explicit allowlist. Do not mix the two forms. For this installation, `pi remove git:github.com/zhuasy/pi-unopinionated` removes the package. It does **not** undo a full profile install.

### Updates

- **Git install** (either method): run `pi update git:github.com/zhuasy/pi-unopinionated` in your terminal, then `/reload` in Pi.
- **Local checkout:** run `git pull --ff-only && ./install.sh` in the checkout, then `/reload` in Pi.

Finish any [background jobs](runtime.md#background-jobs) and collect [pending agent reports](runtime.md#where-results-go) before reloading.

### Local checkout

If you already cloned the repository, keep using that checkout. The installer requires Git, Node.js 22.19+ and npm. For development and [verification](../ARCHITECTURE.md#verification), use the Node 24 version pinned in [`.nvmrc`](../.nvmrc) and run `npm ci` to include dev dependencies.

```sh
git clone https://github.com/zhuasy/pi-unopinionated.git ~/pi-unopinionated
cd ~/pi-unopinionated
./install.sh --dry-run
```

| Command | What it does |
| --- | --- |
| `./install.sh --dry-run` | Preview the profile, links and settings changes without launching Pi or Rex. |
| `./install.sh` | Install Pi if missing, install locked dependencies once at the root, then register the checkout and apply the profile. |

**Upgrading from the old layout?** Run the installer before reloading. It changes the registration from `packages/` to the checkout root, backs up settings, and retires the old web, compact UI and theme links. If the old package has custom filters, review them first: their paths are now relative to the root.

#### What the local installer changes

- Existing Pi installations are kept. If missing, Pi 1.10.0 is installed using your global npm prefix. Use a writable prefix; the installer prints a PATH fix if needed.
- Setup registers the same [Pi package](../package.json) as the Git install. It backs up changed settings under the profile’s `backups/`, keeps unrelated packages, and preserves existing model choices, MCP config and conflicting prompt/theme files. It doesn't install credentials, sessions or keybindings.
- The installer records the checkout path and the profile links it manages in `.pi-unopinionated.json` inside the Pi profile. To move a checkout, move the directory first, then run `./install.sh --dry-run` from the new location. Review the plan and rerun without `--dry-run`. If the old checkout is still installed, setup stops rather than switching between two working copies.
- If a required step fails, fix the reported issue and rerun. Run `./install.sh --help` for options.

## What stays on each machine

Fresh full profiles default to `devin/gpt-6-3-astra` with high reasoning. [Profile defaults](../profile/defaults.json) fill missing settings; existing model choices and resumed sessions take precedence.

- Sign in with Pi’s `/login`. See the bundled [Devin](../packages/pi-better-devin-auth/README.md) and [Morph](../packages/pi-morph/README.md) guides for provider-specific instructions. Provider credentials, MCP OAuth, project trust and session history are not distributed.
- [Opening public URLs](#web-reader) works without a provider login. Search needs `/login devin`, even if your chat model is elsewhere. There is no automatic fallback.
- [PDF tables and citations](#pdf-optional) require a Reducto Parse key and Linux `systemd-creds`. For local text extraction, install Poppler (`pdftotext`).
- [Live documents, spreadsheets and slides](#reducto-office-optional) use a separate Reducto Office OAuth login.
- Rex is optional for Pi but required for subagents. Linux Rex TUI sessions enable native OSC 52 clipboard forwarding, including direct launches. Set `PI_CLIPBOARD_OSC52=0` to opt out.
- This repo doesn't install personal skills in `~/.agents/skills` or `~/.pi/agent/skills`. The [bundled MCP config](../profile/mcp.json) disables Cloudflare. Existing profile files and trusted project overrides in `.pi/mcp.json` may differ.

### Troubleshooting

| Symptom | Next step |
| --- | --- |
| GitHub can't find the repo | Check `git --version`, network access and the [repository URL](https://github.com/zhuasy/pi-unopinionated). |
| Destination already exists | Follow the [local checkout instructions](#local-checkout) to update an existing clone. Don't overwrite an unrelated directory. |
| npm reports `EACCES` | Check `npm prefix -g`. Use a user-writable prefix and put its `bin` on your PATH. |
| Settings preflight stops | Correct invalid JSON in the reported file. The installer won't replace a symlink or special file. |
| No web search results | Opening a public URL works out of the box. For search, sign in with `/login devin`. |

## Shell

Codemode runs JavaScript. Use `await tools.bash({ command: 'git status --short', timeout: 30 })` for a shell command. Commands run independently. Check `exit_code` and `truncated` before parsing output. If output is clipped, look for `full_output_path` or `full_output_error`.

Bash defaults to 120 seconds. Supply `timeout` per call or set `PI_BASH_TIMEOUT_SECONDS` before launching Pi. Use `String.raw` template literals for shell regexes and `tools.write` for generated source.

## Web reader

[Web tools](../packages/tools/web/README.md) are part of the root package. Public pages open locally; search needs `/login devin`. Existing managed `codex-web` entry points keep their custom provider. Install Poppler for text PDFs.

## PDF (optional)

For structured tables and citations, configure the [encrypted Reducto key](#linux-credentials-optional). The bundled helper needs Linux user-scoped `systemd-creds`. For local text extraction instead, use [the web reader](#web-reader) with Poppler.

Only submit public HTTPS URLs suitable for sending to Reducto. No local files are uploaded. The helper requests R-1 Latest with citations. The Pi extension caches four recent parses per session. Reopen with `refresh: true` for fresh data and use the new ID afterward.

```js
// Find the first table on page 23 and check its cell citations
const doc = await tools.pdf.open({url:'https://arxiv.org/pdf/2612.02442', page:23});
const table = doc.blocks.find(b => b.rows?.length);
if (!table) return 'No table on this page';
const source = await tools.pdf.cite({id:doc.id, ref:table.ref, detail:'cells'});
return {page:table.page, headers:table.rows[0], cells:source.citations.length};
```

Page numbers start at 1. Omit `page` for a full document. Blocks have `ref`, `page`, `type` and either text or flat JSON rows with zero-based `[row,column,height,width]` spans. Non-HTML and unsupported tables retain their original text. Use `cite` for original block content and bounding box, optionally with `detail: 'words'` or `'cells'`. Filter before returning large results.

## Reducto Office (optional)

New profiles include the Reducto Office server. If your existing MCP config lacks it, run `pi mcp add reducto_office --url https://office.reducto.ai/mcp/app --exposure codemode` first. Run `pi mcp login reducto_office`, then `/reload` in Pi. In codemode:

```js
// Create a workbook and read its first cell
const {url} = await tools.office.create({name:'Example.xlsx', kind:'xlsx'});
const values = await tools.office.exec({file:url, code:'return workbook.worksheets.getItemAt(0).getRange("A1").values;'});
return {url, values};
```

`file` accepts an editor URL or ID. Code runs remotely against `doc`, `presentation` or `workbook`. Return JSON-safe values. If the script also emits text or images, the result is `{value, logs, images}`. Live edits can persist even if a script fails. Calls are never cached or retried by the adapter. `tools.office.export({file})` returns short-lived private download links. Use the underlying MCP for other commands and SDK guides.

## Linux credentials (optional)

Run `./scripts/set-reducto-key` in an interactive SSH terminal to provision or replace the Reducto key. Input is hidden. Requires user-scoped `systemd-creds` support. The encrypted file lives at `${XDG_CONFIG_HOME:-$HOME/.config}/pi/credentials.encrypted/pi-reducto-api-key`, outside Git. Reprovision on a new machine. This protects storage at rest, not against processes running as your user. Provisioning does not export the key. To parse a public document, run `node scripts/reducto-parse.mjs PUBLIC_HTTPS_URL [PAGE] > result.json`. This sends the URL to Reducto and returns the full response. The helper always requests `r-1-latest` with citations, without fallback. Keep results outside Git.

## Rex session recovery

Use a Rex version with built-in Pi recovery. Setup never writes Rex configuration or removes older custom rules.

## Session controls

| Command | Effect |
| --- | --- |
| **Ctrl+O** | Expand or collapse scripts, tool output and [agent reports](runtime.md#where-results-go). |
| **Ctrl+T** | Toggle provider-supplied thinking blocks. |
| **Alt+S** | Park, restore or swap one [unsent draft](#writing-and-reading). |
| **Tab** after an inline `/skill:` prefix | Complete a [visible skill reference](#writing-and-reading). |
| `/jobs` | Inspect [background jobs](runtime.md#background-jobs). Use `/jobs stop ID` to cancel or `/jobs history` for recorded outcomes. |
| `/rename <name>` | Rename the Pi session and its Rex tab (only its pane in a split). Use `/rename` alone for a prompt. |
| `/new` · `/clear` | Start a fresh session. This doesn't delete saved transcripts. |
| `/compact` | Summarize older work and keep a recent tail. [Context behavior](runtime.md#working-context). |
| `/fast` | Toggle priority for `openai-codex/gpt-6.3-astra` only. Persists across sessions and can increase usage. It does not apply to the default Devin provider. |
| `/devin-status` · `/devin-refresh` | Check Devin account status and quota, or refresh its model catalog and JWT. |
| `/agent` · `/agents` | [Launch or steer Rex agents](runtime.md#rex-agents). |
| `/latency` | Inspect [first-call timing and transport](#latency-and-transport). |
| `/motion` · `/spinner` | Change the [tool animation](#codemode-activity-labels) or [footer spinner](#universal-footer). |
| `/postmortem` | Toggle [paid explanations for script errors](#codemode-activity-labels). Off by default. |

### Writing and reading

**Alt+S** parks the current text and clears the composer without sending. Start another prompt and press it again to swap; with an empty composer it restores the parked text. The footer shows **draft · Alt+S** while the slot is occupied. Text includes expanded pastes, not image attachments. Only the shortcut captures text. The slot lives in memory and clears on tree navigation, session changes, reload or exit. This is not secure deletion: normal editor undo may still recall text.

In ordinary prose, type a space followed by `/skill:` and a partial skill name, then **Tab**. One match inserts the name and quoted local file path; multiple matches open a picker. Review the path before sending: it becomes part of the prompt. No skill body is loaded by the completion and unaccepted mentions aren't rewritten on submission. Leading commands still use Pi’s native handling.

In Pi 1.10 fullscreen, scrolling up keeps the same passage near the top while you resize or replies arrive. Scroll to the end to follow new replies again. This is a display-only adjustment; if a message disappears, the viewport runs out of space or the layout isn't recognized, normal Pi scrolling applies. Regular terminal scrollback stays native.

Assistant level 3–6 headings now use Pi's bold level 2 style without a literal `###` prefix. The display transform only affects top-level headings, not saved Markdown, code samples, user prompts or the model's input.

### Latency and transport

Run `/latency` after a prompt to see cumulative timings for its first model call. For a queued prompt, “Queue wait ended” marks delivery to the agent. The next row shows both time since submit and time spent preparing the request after delivery. “Request prepared” is Pi’s payload hook, before serialization and network I/O. For Codex on Pi 1.10.0, the first event is labeled HTTP/SSE if Pi received HTTP response headers, or WebSocket otherwise. This doesn't tell you whether the server reused the prompt. The first nonempty delta may be hidden thinking or tool arguments; the render time is when Pi draws assistant text or a compact activity row, not when the terminal paints pixels. The requested tier comes from the payload hook or the Fast extension when it adds priority. The reported tier comes from the completion event. [ChatGPT-authenticated Codex can report `default` even with Fast enabled](https://github.com/openai/codex/issues/14204#issuecomment-4033184620). Only the latest sample is kept in memory. No prompt or response content is recorded by the diagnostic.

The bundled Pi 1.10.0 CLI normally stays on HTTP after a Codex WebSocket failure. The [recovery extension](../packages/src/core/codex-recovery.ts) clears that session’s fallback flag and transport counters before a later request. A mid-stream disconnect allows a retry on the next request. If Pi fell back before streaming, the first request on fallback starts a one-minute cooldown. Further resets are at least five minutes apart. No background calls, message replays, or changes to your configured transport. Unsupported builds keep Pi’s normal behavior.

## Codemode activity labels

A small amber dot pulses beside the shimmering tool label. The result mark replaces it when the tool finishes. Use `/motion` to preview Shimmer (default), Pixel orbit, Bloom, or Static. Use ↑/↓ and Enter to apply a style for this session, or Esc to cancel.

The compact view shows one status and label per script. The bundled profile asks agents to start every Codemode script, including one-liners, with a short action comment such as `// Check the project configuration`. If present, `// @options:` stays on the first line and the label goes on the second. This is a prompt instruction, not an execution requirement. Extensions-only installs keep their own prompt. The label appears as soon as the comment line is complete, while the rest of the script can still be streaming. Without a label, Pi falls back to tool names. A ✗ means the script failed. An amber ! means the script finished but a nested operation reported an error, including a handled no-match or a web error. If an explanation arrives, it appears underneath. Raw errors are only visible with **Ctrl+O**.

`/postmortem` turns automatic error explanations on or off. The preference persists across reloads and new sessions in your Pi profile (off by default). It uses your `/login devin` account and **paid SWE-2.1 Ultrafast** even if your main model is elsewhere. Only failed scripts with an intact error can send an excerpt (up to 4,000 characters). Handled nested failures, cancellations and truncated results are skipped. Each session checks for opt-out before dispatch. Turning it off cannot recall an excerpt already sent. Logs can contain sensitive data. The model gets no tools or conversation history. Explanations never change the original result or enter the agent’s context.

Press **Ctrl+O** for the script, call details and output. Press **Ctrl+T** to toggle provider-supplied thinking blocks. Pi remembers the preference. Hidden blocks take up no space.

## Universal footer

While Pi works, the footer below the prompt shows an animated spinner, a rotating verb with a subtle shimmer, elapsed time, and output tokens for the current run across tool calls. The live count is estimated until provider usage arrives. The counter excludes input and tool results. Narrow terminals drop details first.

Pi picks one spinner per run. Open `/spinner` to preview the original star and nine handpicked single-cell animations from [briandowns/spinner](https://github.com/briandowns/spinner). IDs match the upstream collection. Use ↑/↓ or PgUp/PgDn, Enter to select, or Esc to cancel. Pin one for this session with `/spinner star` or `/spinner 53` (the flare). Choose **Off · text only** or run `/spinner off` to hide the icon and keep the verb, time and token count. This persists across restarts until you select a spinner or run `/spinner shuffle`. This doesn’t change the tool animations controlled by `/motion`.

[`compact-ui.ts`](../packages/src/ui/compact-ui.ts) adds an OpenCode-inspired prompt with a thin accent line (silver in Clean Dark) and a highlighted input area with half-row padding above and below. The bottom half-row leaves a gap before the footer. Pi still handles wrapping, the cursor, autocomplete and multiline scroll indicators. Below the prompt, the working directory gives way to progress or retry status during a run. The model, Fast status, reasoning level and context percentage sit together on the right. Narrow terminals drop details to preserve the context percentage. Use `/devin-status` for quota. No provider installs or resets the footer.

## System prompt and tools

A fresh full profile exposes only `codemode` directly to the model (`codemode.mode: "only"`, `inlineBudget: 0`, `defaultTools: ["+codemode"]`). Built-ins, local tools and enabled MCP tools stay callable from scripts unless hidden. A one-line [context meter](runtime.md#working-context) accompanies each request. Scripts can transform active conversation history with `tools.context.load()` and `tools.context.save(history)` without changing the original transcript. See [verification](../ARCHITECTURE.md#verification) to check the loadout offline.

The installer links [SYSTEM.md](../profile/SYSTEM.md) unless an existing file conflicts. Pi supplies the built-in tool descriptions and discovers user and project skills normally. Editing the prompt doesn't change which skills are visible. Global AGENTS.md and APPEND_SYSTEM.md can still add instructions.

### Optional tools

[Background jobs](runtime.md#background-jobs) are available by default with Codemode. No flag is needed. `tools.bash()` stays synchronous; only `tools.jobs.start()` runs work in the background. Launch with `PI_JOBS=0 pi` to disable the four job tools, receipt renderer and `/jobs` command. An explicit `PI_JOBS=1` still works. Other explicit values disable jobs.

The [two optional pilots](runtime.md#optional-tools) are off by default. Enable either or both before starting Pi:

```sh
PI_CHOOSER=1 PI_DEVIN_QUOTA=1 pi
```

They add interactive preference questions and a confirmation-gated quota read, respectively. Restart without the flags to disable them. As with other environment variables, children may inherit them.

### Optional context tools

The [working copy](runtime.md#working-context) and usage meter need no special flags. To enable an experiment, set its environment variable **before starting Pi**. These are independent, per-process options, not changes to `settings.json`.

| Launch | Additional Codemode tools |
| --- | --- |
| `pi` | Neither experiment. Use `tools.context.load()` and `tools.context.save()`. |
| `PI_CONTEXT_HISTORY=1 pi` | [`history()`](runtime.md#read-only-history-opt-in) reads eligible originals from the current branch across compaction. |
| `PI_CONTEXT_FOLDS=1 pi` | [`fold()` and `zoom()`](runtime.md#experimental-folds) group completed exchanges and inspect their sources. |

For an extensions-only installation without Codemode in your defaults, append `--tools +codemode`. To verify availability, ask the agent to run `return await api("context")`. Restart without the flags to disable the tools. This doesn't undo saved edits or erase messages. See [why the default stays small](../evals/context/coding/README.md).

### Profile migration

Only recognized legacy profiles migrate stock Devin and Morph registrations and the retired four-tool context bundle. Setup stops for conflicting Git registrations or filtered or pinned providers rather than replacing them. Pi keeps your active tools on reload and can restore them from a saved session.

## Repository layout

[Architecture](../ARCHITECTURE.md) maps each tool and control to its source files.

| If you want to change… | Start here |
| --- | --- |
| The system prompt, theme, model defaults or MCP defaults | [profile/](../profile/) |
| Fast mode or session behavior | [packages/src/core/](../packages/src/core/) |
| Codemode grouping, footer or diffs | [packages/src/ui/](../packages/src/ui/) |
| Agent tools, by codemode name | [packages/tools/](../packages/tools/) |
| Extension registration and dependencies | [Root manifest](../package.json) · [Source](../packages/) |
| Installation and credential helpers | [bootstrap.sh](../bootstrap.sh) · [install.sh](../install.sh) · [scripts/](../scripts/) |
| Profile and integration tests | [tests/](../tests/) |
| Context, skill discovery, handoff and terminal evaluations | [Evidence and decisions](../evals/README.md) |

Only the system prompt needs a profile link. Pi loads the extensions and theme directly from the package. Reinstalling fills missing settings and creates MCP configuration only if absent.

## Local source

Edit these sources directly. Pi updates do not pull changes into them; review upstream updates manually. Pi supplies peer dependencies through its extension loader.

| Directory | Source (MIT) | Local changes |
| --- | --- | --- |
| `packages/pi-better-devin-auth` | [zhuasy/pi-better-devin-auth](https://github.com/zhuasy/pi-better-devin-auth) `30795c0` | On-demand quota via `/devin-status` |
| `packages/pi-morph` | [abhi-reducto/pi-morph](https://github.com/abhi-reducto/pi-morph) by Abhi Reducto, [fork](https://github.com/zhuasy/pi-morph) `a79a3ca` | Automatic catalog refresh with offline defaults |
