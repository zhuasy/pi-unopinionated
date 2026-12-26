import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';

async function renameInRex(pi: ExtensionAPI, block: string, name: string) {
  const rex = async (...args: string[]) => {
    const result = await pi.exec('rex', ['--autostart=false', ...args], { timeout: 1500 });
    if (result.code !== 0 || result.killed) throw Error('Rex command failed');
    return result.stdout;
  };
  // A session's active window is not necessarily the one running this Pi.
  type Window = { window_id: string; layers: { blocks: { block_id: string }[] }[] };
  const { windows }: { windows: Window[] } = JSON.parse(await rex('session', 'inspect', block, '--json'));
  for (const window of windows) {
    const panes = window.layers.flatMap(layer => layer.blocks);
    if (!panes.some(pane => pane.block_id === block)) continue;
    const solo = panes.length === 1;
    return rex(solo ? 'window' : 'block', 'rename', '-s', block, '--', solo ? window.window_id : block, name);
  }
  throw Error('Rex pane not found');
}

export function bashTimeout(value = process.env.PI_BASH_TIMEOUT_SECONDS) {
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds > 0 && seconds <= 2147483 ? seconds : 120;
}

export default function sessionBasics(pi: ExtensionAPI) {
  pi.registerCommand('clear', {
    description: 'Start a fresh session (alias for /new)',
    handler: async (_args, ctx) => {
      await ctx.newSession();
    },
  });

  pi.registerCommand('rename', {
    description: 'Rename the current Pi session and its Rex tab or pane',
    handler: async (args, ctx) => {
      const name = args.trim() || (await ctx.ui.input('Rename session', pi.getSessionName()))?.trim();
      if (!name) return;

      pi.setSessionName(name);
      const saved = pi.getSessionName() ?? name;
      if (ctx.mode === 'tui' && process.env.REX_BLOCK) {
        try {
          await renameInRex(pi, process.env.REX_BLOCK, saved);
        } catch {
          ctx.ui.notify(`Pi session renamed to ${saved}, but Rex couldn't update its label.`, 'warning');
          return;
        }
      }
      ctx.ui.notify(`Session name set: ${saved}`, 'info');
    },
  });

  // Rex can launch Pi without an interactive shell, even with stale display variables.
  pi.on('session_start', (_, ctx) => {
    if (ctx.mode === 'tui' && process.platform === 'linux' &&
        (process.env.TERM_PROGRAM === 'rex' || process.env.TERM === 'xterm-rex')) {
      process.env.PI_CLIPBOARD_OSC52 ??= '1';
    }
  });

  pi.on('tool_call', (event) => {
    if (event.toolName !== 'bash') return;
    if (typeof event.input.command === 'string' && event.input.command.includes('\0')) {
      return {
        block: true,
        reason:
          'Bash command contains a NUL byte. Use String.raw for literal backslashes or tools.write for source files.',
      };
    }
    if (event.input.timeout === undefined) event.input.timeout = bashTimeout();
  });
}
