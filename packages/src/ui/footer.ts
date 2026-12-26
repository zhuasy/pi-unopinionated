import { homedir } from 'node:os';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { truncateToWidth, visibleWidth } from '@earendil-works/pi-tui';
import { FooterEditor } from './footer-editor.ts';
import { registerWorking } from './working.ts';
import { formatContext } from './footer-format.ts';

function formatCwd(cwd: string): string {
  const home = process.env.HOME || process.env.USERPROFILE || homedir();
  if (!home) return cwd;
  const resolvedCwd = resolve(cwd);
  const resolvedHome = resolve(home);
  const rel = relative(resolvedHome, resolvedCwd);
  const inside = rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
  if (!inside) return cwd;
  return rel === '' ? '~' : `~${sep}${rel}`;
}

function fitPath(path: string, width: number): string {
  if (width < 1) return '';
  if (visibleWidth(path) <= width) return path;
  const chars = Array.from(path);
  let tail = '';
  for (let i = chars.length - 1; i >= 0; i--) {
    if (visibleWidth(chars[i] + tail) >= width) break;
    tail = chars[i] + tail;
  }
  return '…' + tail;
}

export function registerFooter(pi: ExtensionAPI) {
  const working = registerWorking(pi);
  let rerender: (() => void) | undefined;
  pi.on('model_select', () => rerender?.());
  pi.on('session_start', (_event, ctx) => {
    if (!ctx.hasUI) return;
    let editor: FooterEditor | undefined;
    const cwd = formatCwd(ctx.cwd).replace(/[\x00-\x1f\x7f]/g, ' ');

    ctx.ui.setEditorComponent((tui, theme, keys) => {
      editor = new FooterEditor(tui, theme, keys, { embedWorkingStatus: true, paddingX: 4 });
      editor.palette = ctx.ui.theme;
      editor.working = width => working(ctx.ui.theme, width);
      return editor;
    });

    ctx.ui.setFooter((tui, theme, data) => {
      rerender = () => tui.requestRender();
      return {
        render(width) {
          const margin = width >= 30 ? 2 : 0;
          const room = width - 2 * margin;
          const percent = formatContext(ctx.getContextUsage()?.percent ?? null, theme);
          const model = theme.fg('accent', ctx.model?.id || 'no-model');
          const statuses = data.getExtensionStatuses();
          const fast = statuses.get('codex-fast');
          const badges = ['jobs', 'draft'].map(k => statuses.get(k)).filter(Boolean).join('  ');
          const effort = ctx.model?.reasoning ? pi.getThinkingLevel() : '';
          const full = [
            model, fast && theme.fg('muted', fast), effort && theme.fg('muted', effort), percent,
          ].filter(Boolean).join('  ');
          // Leave space for the path or spinner as the terminal narrows.
          const compact = model + '  ' + percent;
          const settings = [full, compact].find(line => visibleWidth(line) <= room - 14);
          const withBadges = badges && [full, compact, percent]
            .map(line => theme.fg('accent', badges) + '  ' + line)
            .find(line => visibleWidth(line) <= room - 14);
          const reminder = statuses.get('draft') && theme.fg('accent', 'Alt+S') + '  ' + percent;
          const right = withBadges || (reminder && visibleWidth(reminder) <= room ? reminder : settings)
            || truncateToWidth(percent, room, '');
          const free = Math.max(0, room - visibleWidth(right) - 2);
          const status = editor?.status(free);
          const left = status ? truncateToWidth(status, free) : theme.fg('muted', fitPath(cwd, free));
          const gap = room - visibleWidth(left) - visibleWidth(right);
          return [' '.repeat(margin) + left + ' '.repeat(gap) + right];
        },
        invalidate() {},
        dispose() { rerender = undefined; },
      };
    });
  });
}
