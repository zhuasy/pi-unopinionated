# Runtime guide

[← README](../README.md) · [Setup](setup.md) · [Optional tools](#optional-tools) · [Working context](#working-context)

| If you need… | Use | When you switch chats |
| --- | --- | --- |
| A second Pi session to review something | [Rex agent](#rex-agents) | It can finish in its own tab. Its report waits for the original chat. |
| A command to run while Pi keeps working | [Background job](#background-jobs) | Pi requests cancellation and drops the job handle. |
| A small value across turns | [Codemode storage](#codemode-storage) | It stays on the original branch. |

## Rex agents

Each model-launched agent opens an **unfocused, named tab in the current Rex session** by default. Its task title appears in the sidebar, Pi’s activity strip and the returned result. Use a short public title, not the private prompt. For example:

```js
// Ask a Rex agent to check PDF citation stability
const job = await tools.subagents.spawn({
  name: 'PDF citations',
  task: 'Check whether parallel opens preserve the same citation IDs.'
})
return job.id
```

- **Watch:** click a name to focus its tab. With several agents, expand the summary first. Agents needing input appear first.
- **Intervene:** `/agents` lists names and IDs. Use an ID for names containing spaces. Use `/agents focus a1`, `/agents send a1 Check cancellation too`, or `/agents stop a1`. From codemode use `tools.subagents.send({id: 'a1', message: '…'})`.
- **Resume:** a successful tab closes once the saved result is acknowledged. Sending another task reopens the same Pi history under the same title. Failed, unsaved, or manually engaged tabs stay open. Use `keepOpen: true` or `--keep-open` to keep a tab.
- **Launch manually:** `/agent --name=PDF_citations Check parallel opens` creates a tab titled **PDF citations**. Without a title the command uses a neutral ID rather than exposing the prompt. Use `--split=below` for a split (right, left, above or below).
- **Separate Rex sessions** require a human opt-in: `/agent --background task` or `PI_AGENT_PLACEMENT=background`. Rex can retain empty sessions in this mode. The model’s placement choices are tab and split.

### Where results go

A completed review appears as **Code review ready.** Press **Ctrl+O** to read the report. An agent the model launched can trigger another turn in the original chat. Pi records the report without starting a turn if there’s text in the editor, you used `/agent`, or the report was waiting when you returned.

If you switch chats in the same terminal, only the public title and status appear for six seconds. The report stays in memory until you return to the original session and a branch containing the launch point. It never enters the other chat’s transcript or model context. The child tab stays open for a queued result.

**Return before reloading or quitting.** Either action disconnects children and drops undelivered reports. If the original chat was never saved, check the child tab in Rex.

### Permissions and storage

- Agents have independent histories but share your working directory and OS permissions. Parent CLI restrictions aren’t forwarded. Use trusted projects and avoid concurrent edits to the same file.
- Children inherit the parent model and effort unless you set `model` (provider/id) or `thinking`. They can’t delegate again through these tools.
- A private local socket carries the task and reply. The strip above the editor shows elapsed time and activity, not command arguments. Follow-up work you do directly in a child after completion stays there.
- Replies over 6,000 characters go to private `~/Temp/subagent-*/reply.txt` files. The parent receives a preview and path. The files remain until you remove them.

## Background jobs

Background jobs are on by default. A job runs Bash with the same permissions as a foreground command. Only `tools.jobs.start()` runs in the background; `tools.bash()` still waits. Start Pi with `PI_JOBS=0 pi` to disable jobs.

| In Pi | In Codemode | Purpose |
| --- | --- | --- |
| `/jobs` | `await tools.jobs.list({})` | List active jobs first in Pi, including names, elapsed seconds, progress and wake settings. The footer shows one job or the running count. |
| `/jobs stop ID` | `await tools.jobs.stop({id})` | Request cancellation. Check again if the job is still running. |
| `/jobs wake ID` | — | Start a follow-up on completion, even if launched without one. |
| `/jobs mute ID` | — | Disable completion and event wakes without stopping the command. |
| `/jobs history` | — | Show the last 16 recorded outcomes on this branch. |
| — | `await tools.jobs.read({id})` | Check one job and retrieve its output while the handle is available. |

In slash commands, a unique prefix of the ID is enough. Use the full ID in Codemode. Muting clears pending events; `/jobs wake` restores completion only.

### Run and check a command

```js
// Run the repository checks in the background
const job = await tools.jobs.start({ command: 'npm run check', timeout: 600 })
store('check-id', job.id)
return job
```

In a **later** script, poll or wait up to 10 seconds. If the job is still running, check again before reporting a result.

```js
// Check the test results
return await tools.jobs.read({ id: load('check-id'), waitMs: 5000 })
```

By default, completion adds a line to the transcript without starting a model turn. Check `state` (`running`, `done`, `failed`, `cancelled`) and `exit_code` (nullable). A nonzero exit fails even if the tests passed. Pi’s nested launch snapshot can still say **unfinished**; the completion record shows the final state.

A single complete Node spec or TAP summary adds a `tests` field and a line like “301 passed, 0 failed. One PDF test skipped: Poppler was missing.” Recognized reasons use fixed labels. Unknown reasons show counts only. Missing, duplicate or inconsistent totals leave just the command status.

### Wake Pi without polling

Set `wakeOnCompletion: true` to follow up on success or failure, or use `'failure'` for errors and timeouts only. Cancellation stays quiet. The follow-up includes the public name, job ID, duration and status, not the command or logs. Pi can retrieve the final output with `tools.jobs.read({ id })`.

```js
// Check the build and interrupt only if it fails
return await tools.jobs.start({
  name: 'Build checks', command: 'npm run check', timeout: 600, wakeOnCompletion: 'failure'
})
```

To report progress from a trusted script, set `trackProgress: true` and print a line such as `PI_JOB_PROGRESS 64`. Pi shows the highest whole percentage seen (0–100) in the footer and `/jobs`. While running, `list` and `read` return `progress` and `elapsed_s`. Progress never starts a model turn and 100% does not mean the command exited.

For a **trusted monitor**, set `wakeOnEvent: true` independently or alongside `wakeOnCompletion`. Have the monitor save its latest metrics, then print and flush a line like `PI_JOB_EVENT 1`. Increase the positive integer (up to nine digits) for each significant change. For example, the monitor can signal when comparison volume crosses a threshold or a new bucket boundary is covered. Pi receives only the job identity and a change notice. Tell Pi where to read the saved metrics; live logs aren’t exposed by `jobs.read`.

- Signals come from Bash’s rolling output **before** result hooks. Any process writing to that output can trigger a turn. Markers that scroll out between updates can be missed.
- The first signal can wake Pi immediately. Further signals coalesce to one event wake per job every 30 seconds while it runs. Completion is independent.
- Progress and all wake options default to off. A wake can use model tokens. If Pi is busy, it combines pending notifications when the turn settles. Reading a finished job first clears its pending wake. Drafts, queued input and aborted turns suppress pending wakes; Pi doesn’t replay them later.

### Limits and cancellation

- Up to four jobs can run at once. Pi keeps 16 handles, including running jobs. The [Bash timeout](setup.md#shell) applies unless overridden (1–3,600 seconds).
- Output is available only after completion. Check `truncated`: `read()` returns at most the last 8,192 UTF-16 units after Bash hooks. History stores IDs, public names, elapsed seconds, state, exit code and recognized test metadata, not commands or logs. Keep secrets out of names. Pi can still record tool arguments, results and overflow files separately.
- Changing branches, switching chats, reloading or quitting cancels running jobs and drops handles and output. A stored ID doesn’t keep a job alive. Leaving a branch can prevent a completion record.
- Cancellation doesn’t undo writes or guarantee that detached processes stop. Avoid overlapping writers and keep secrets out of commands.

## Optional tools

Both tools below require [explicit launch flags](setup.md#optional-tools). Neither starts a model turn on its own.

### Preference questions

`PI_CHOOSER=1 pi` enables single- or multiple-choice questions in the interactive terminal:

```js
// Ask which views to include
return await tools.choose({ prompt: 'Which views should be included?', options: ['List', 'Grid'], multi: true })
```

Use ↑/↓ and **Space** to toggle, **t** to type a different answer, **Enter** to review, **Backspace** to edit and **s** to submit. Esc backs out of text entry or cancels. Only a submitted reply has `status: "answered"` with `selected` and possibly `custom`. Cancellation isn't an answer. Outside the TUI the tool returns `unavailable`. Answers can enter the transcript: don't use this for secrets or permission checks.

### Devin quota

`PI_DEVIN_QUOTA=1 pi` enables `await tools.devin.quota({})`. The terminal asks whether to **Share once** before each credential lookup. Cancel is first. With consent the existing Devin login may refresh and a fixed HTTPS request goes to `server.codeium.com` with redirects disabled. The tool accepts no URL, headers, credential or request content. Only `status` (`ok`, `declined` or `unavailable`) and rounded daily/weekly percentages are returned; null means unavailable or hidden. No provider error body, account ID, plan or balance is returned. Grants expire after 60 seconds. Cancellation can't recall a request already sent.

Use `/devin-status` instead to see quota yourself without giving this tool to the model. This scoped operation is not isolation from other processes or agents running with your OS permissions.

## Codemode storage

`store(key, value)` is for small state like IDs and paths, not copies of prompts or files. It persists on the session branch across compaction and resume. Pi 1.12.0 allows 262,144 JSON characters per value and 1,048,576 total including keys. Above 80% the meter shows remaining space and up to three large short key names, never values. Keep sensitive data out of key names.

To recover space, run `store('obsolete-key', undefined)` in a **separate successful call**. A script error rolls back all its store writes, but not tools it already ran. For parallel agents pass the task directly to `spawn`; keep larger shared material in a file under `~/Temp`.

## Working context

**Default:** Pi handles compaction. The agent can edit its working copy with `load()` and `save()`. There is no automatic handoff, background summarizer or separate memory service. A fresh full profile reserves 16,384 tokens for the next response and targets 20,000 recent tokens for retention; existing settings and model overrides can change these values.

| Need | Use |
| --- | --- |
| Inspect or shorten active context | `tools.context.load()`, then optionally `tools.context.save(h)` |
| Undo a working edit on an active message | `tools.context.load({ original: true })` and match by ID |
| Keep a small ID or cursor across compaction | [`store()` and `load(key)`](#codemode-storage), not `tools.context.load()` |
| Check a source no longer in active context | [Read-only history](#read-only-history-opt-in), if enabled |
| Group prior exchanges under a navigable summary | [Experimental folds](#experimental-folds), if enabled |

When carrying a decision forward, keep the original role, order and reference alongside the detail. A tool quoting an approval is not the same as a user granting it.

### Usage meter

Pi adds one new meter line per request, never to the saved transcript. With Codex, earlier readings stay in the outgoing history so Pi can send just the new messages over a reused WebSocket. The latest reading is current. Readings are held in memory and cleared on reload, compaction, branch navigation or a model change. It reports the turn, estimated context tokens / capacity, cumulative branch tokens (including cached tokens), estimated branch cost when available, and session age including idle time. A `?` means the estimate is unavailable, for example just after compaction. At 80% of the automatic compaction threshold, the meter flags the estimated threshold, including per-model reserves. It never triggers edits.

### Editing the working copy

In Codemode, `tools.context.load()` returns a working copy of the active conversation. The copy stays inside the script unless you print or return it. For example:

```js
// Measure the size of each active message
const h = await tools.context.load()
return h.items.map(({ id, role, content }) => ({ id, role, chars: content.length }))
```

After confirming what the result says, substitute its ID and your own summary:

```js
// Replace a verified build log with its summary
const h = await tools.context.load()
const result = h.items.find(m => m.id === 'RESULT_ID')
if (result?.role === 'toolResult') {
  result.content = 'Build passed. 84 tests.'
  delete result.images
  await tools.context.save(h)
}
```

- Load, transform and save once in the same turn. Keep the revision, IDs, roles and tool links unchanged. Edit `content` (text) and optional `images` (base64 `data` and `mimeType` on user messages or tool results). Omit items to remove them, or rearrange completed exchanges. Keep each tool call with its results and don't move anything across the latest user request.
- Pi commits only after the script succeeds. The current call and result are appended after the edited history. Earlier edits may invalidate the prompt cache. The meter, system instructions and provider internals aren't editable.
- `await tools.context.load({original: true})` returns unedited active messages in their original order. Use matching IDs to restore selected items, or save that whole object to reset the working copy. Edits are branch-local and don't rewrite the source transcript. Pi's native compaction uses chronological order, not the request’s custom order. After compaction, only the retained messages are editable. Restoring originals does not revive failed attempts Pi omitted during recovery.

### Read-only history (opt-in)

Start Pi with `PI_CONTEXT_HISTORY=1 pi` and [Codemode enabled](setup.md#optional-context-tools). Use this when logs may rotate or a long investigation may outlive its summary. Unlike `load({original:true})`, `history()` can inspect original messages from **before compaction** without prior bookmarking. It does not restore them into working context.

[Why opt in?](../evals/context/coding/README.md) History rescued two lost-log cases in 48 live coding trials. It added no successes with an advance handoff. The flag also expands which older messages scripts can inspect.

```js
// Find recent user requests with their original source IDs
const { items, nextBefore } = await tools.context.history({ limit: 50 })
const requests = items.filter(m => m.role === 'user').map(({ id, ordinal, role, content }) =>
  ({ id, ordinal, role, excerpt: content.slice(0, 150) }))
return { requests, nextBefore }
```

Pass a non-null `nextBefore` as `before` for older pages or use `history({id})` to check one citation. Pages default to 100 messages (max 500) and 65,536 UTF-16 code units of text. If an item has a non-null `nextOffset`, continue with `history({id: item.id, offset: item.nextOffset})`. Image counts are included, not image data. The live activity row counts returned items across reads, including repeats; the count is not saved to the transcript.

Only the current branch at the start of the turn is available. A successful `save` or `fold` with history enabled marks its edited source IDs as reversible, without copying their text. The reader excludes suppressed attempts and sources with unverified edits, including legacy edits or edits made while history was disabled. It cannot recover unrecorded output. Recorded public text may contain secrets; filter it inside Codemode. See the [contract and example search](context-history.md).

### Experimental folds

Start with `PI_CONTEXT_FOLDS=1 pi` to expose two extra Codemode tools. This experiment is independent of history and off by default. Nothing folds automatically. The [synthetic replays](../evals/context/README.md) exercise fold and zoom; the [coding trials](../evals/context/coding/README.md) compared history on and off, not folds.

```js
// Fold the completed Atlas exchange using IDs from context.load()
return await tools.context.fold({ from: 'FIRST_ID', to: 'LAST_ID', summary: 'Atlas staging accepted; batch revised.' })
```

A fold replaces that inclusive range with a labeled **assistant** summary. Include at least two messages, end at a plain assistant reply, and don't split tool pairs or cross runtime messages. Like save, it commits on a successful turn, may invalidate the prompt cache, and shares the one-edit-per-turn limit. The link records source IDs, not another copy of the logs.

```js
// Inspect the messages behind the Atlas summary
const index = (await tools.context.zoom()).items
const match = index.find(m => m.summary.includes('Atlas'))
if (match) {
  const { items } = await tools.context.zoom({ id: match.fold })
  return items.map(m => m.fold ? m : { id: m.id, role: m.role, preview: m.content.slice(0, 100) })
}
```

Zoom lists saved folds on this branch or opens **one level** of original public messages and child links. It doesn't restore them into working context. It can only recover recorded sources included in a fold, not arbitrary compacted history, unprinted Codemode data, or clipped output. As with save, this isn't deletion: editing or removing a label doesn't erase the saved fold. Turning off the flag hides the tools, not previously committed edits.
