<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/voxel-modern-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/voxel-modern-light.png">
  <img alt="pi-unopinionated — a voxel island with a terminal tucked into the hillside beside a waterfall" src="./docs/assets/voxel-modern-light.png" width="100%">
</picture>

A terminal profile for the [Pi coding agent](https://pi.dev/). It adds background jobs, parallel reviews in Rex, and tools for trimming long conversations without rewriting the transcript.

Pi chooses the workflow. You see one line per script, like **Check why the PDF test was skipped**. Press **Ctrl+O** to see the script, tool calls and output.

[Install](#install) · [Watch the demo](docs/demos.md) · [Keyboard shortcuts](docs/setup.md#session-controls) · [Architecture](ARCHITECTURE.md)

## Install

**Full profile (macOS or Linux).** The [installer](bootstrap.sh) sets up Pi and the extensions. It routes tool calls through [Codemode](docs/setup.md#system-prompt-and-tools), where Pi can run commands and filter their output in JavaScript. It keeps an existing prompt or links [this one](profile/SYSTEM.md).

```sh
curl -fsSL https://raw.githubusercontent.com/zhuasy/pi-unopinionated/main/bootstrap.sh | sh
```

Run `pi`. A fresh profile defaults to Devin. Use `/login devin`, or sign in to another provider with `/login` and choose a model with `/model`.

**Extensions only.** If you already use Pi and want to keep your defaults, run this instead:

```sh
pi install git:github.com/zhuasy/pi-unopinionated
pi --tools +codemode
```

[Preview a local install](docs/setup.md#local-checkout) · [Save tool settings](docs/setup.md#extensions-only) · [Update](docs/setup.md#updates) · [Troubleshoot](docs/setup.md#troubleshooting)

## Try it

Open Pi in a project with a test suite and ask:

> Run the tests in the background. While they run, review my diff for regressions. Check the results before you finish. Don’t edit anything.

Use `/jobs` to see what’s running and `/jobs history` to check outcomes. For a Node test run, a result might look like this:

```text
301 passed, 0 failed. One PDF test skipped: Poppler was missing.
```

A [background job](docs/runtime.md#background-jobs) runs a shell command. By default it just posts a receipt. You can ask Pi to follow up when the command finishes or a monitor signals a change. If you want a second opinion, a [Rex agent](docs/runtime.md#rex-agents) runs a separate Pi session in the same working directory, with your permissions.

## Everyday controls

| When you want to… | Use |
| --- | --- |
| Ask a side question without losing your draft | **Alt+S** to park it, then **Alt+S** to restore it |
| Mention a skill mid-prompt | Type `/skill:` and part of its name, then **Tab** |
| Read a completed agent report | **Ctrl+O** in the chat that requested it |
| Steer a review in progress | `/agents` to find the ID, then `/agents send a1 Check the timeout too` |

## Guides

- [Setup and integrations](docs/setup.md#what-stays-on-each-machine) — web search, PDF extraction, Reducto Office and provider logins.
- [Runtime guide](docs/runtime.md) — job lifetimes, agent permissions and [working context](docs/runtime.md#working-context).
- [Development](ARCHITECTURE.md#verification) — dependencies and offline checks.

Inspired by Microsoft’s [FreeHand](https://microsoft.github.io/FreeHand/).
