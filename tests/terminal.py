"""Offline PTY regression for the installed package. Run with python3 terminal.py."""
import errno
import fcntl
import json
import os
from pathlib import Path
import pty
import select
import signal
import socket
import struct
import tempfile
import termios
import time

ROOT = Path(__file__).resolve().parents[1]
PI = ROOT / "node_modules/.bin/pi"

# The extension only observes real Pi screen rows, positions the initial scroll
# and supplies fixture data. Switch chats and type via the terminal, not the SDK.
OBSERVER = r"""
import fs from 'node:fs';
import { stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui';
export default function(pi) {
  let timer, ui;
  pi.on('session_start', (_, ctx) => {
    ctx.ui.setWidget('observe', tui => {
      ui = tui;
      timer = setInterval(() => {
        const rows = tui.getScreenLines();
        const screen = rows.map(s => stripTerminalSequences(s).trim());
        fs.writeFileSync('state.tmp', JSON.stringify({
          id: ctx.sessionManager.getSessionId(), screen, width: visibleWidth(rows[0] ?? ''),
          draft: ctx.ui.getEditorText(),
          reports: ctx.sessionManager.getBranch().filter(e => e.customType === 'rex-agent-result').length,
        }));
        fs.renameSync('state.tmp','state');
      }, 30);
      return { render: () => [], invalidate() {}, dispose() { clearInterval(timer); } };
    });
  });
  pi.registerCommand('receipt', { handler: async () => pi.appendEntry('job-receipt', {
    id: 'abcdef00-aaa', state: 'done', exit_code: 0,
    tests: { passed: 294, failed: 0, skipped: 1, cancelled: 0, todo: 0, skip: 'poppler' },
  }) });
  pi.registerCommand('step', { handler: async () => {
    const view = ui.layoutRoot.entries[0].component;
    view.scrollTo(view.render(ui.terminal.columns).findIndex(s => s.includes('Step 3:')));
  }});
  pi.registerCommand('back', { handler: async (_, ctx) => { await ctx.switchSession(process.cwd()+'/origin.jsonl'); } });
}
"""

def resize(fd, width):
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', 18, width, 0, 0))


def run(d):
    origin = '31acdf6a-a7ae-48cd-95f8-0b15cf833525'
    stamp = '2026-01-01T12:00:00.000Z'
    usage = dict(input=0, output=0, cacheRead=0, cacheWrite=0, totalTokens=0)
    body = 'Install Pi first. ' * 68 + '\n\n## Step 3: Choose a folder\n\n' + 'Select the folder. ' * 130
    entries = [
        dict(type='session', version=3, id=origin, cwd=str(d), timestamp=stamp),
        dict(type='message', id='1204abcd', parentId=None, timestamp=stamp, message=dict(
            role='assistant', api='openai-responses', provider='openai', model='gpt-5', stopReason='stop',
            usage=dict(**usage, cost=dict(**usage, total=0)), timestamp=1767268800000,
            content=[dict(type='text', text=body)])),
    ]
    (d/'origin.jsonl').write_text(''.join(json.dumps(e)+'\n' for e in entries))
    (d/'observe.ts').write_text(OBSERVER)
    (d/'rex').write_text("""#!/bin/sh
if [ "$1" = whoami ]; then echo '{"session_id":"s","block_id":"p"}'; exit; fi
for arg do case "$arg" in PI_REX_AGENT_SOCKET=*) echo "${arg#*=}" > endpoint;; esac; done
echo '{"block_ids":["fake"]}'
""")
    (d/'rex').chmod(0o700)
    extensions = ['packages/src/ui/compact-ui.ts',
                  'packages/tools/jobs.ts', 'packages/tools/subagents/rex-agents.ts']
    args = [str(PI), '--offline', '--no-approve', '--no-skills', '--model', 'openai/gpt-5', '--session', str(d/'origin.jsonl'), '--no-extensions']
    for ext in extensions:
        args.extend(['-e', str(ROOT/ext)])
    args.extend(['-e', str(d/'observe.ts')])
    pid, fd = pty.fork()
    if not pid:
        os.chdir(d)
        resize(0, 112)
        os.execve(PI, args, dict(HOME=str(d/'home'), XDG_RUNTIME_DIR=str(d), LANG='C.UTF-8',
                                 TERM='xterm-256color', PATH=str(d)+':'+os.environ['PATH']))

    def wait(label, check):
        end = time.monotonic() + 15
        screen, log = {}, b''
        while time.monotonic() < end:
            if select.select([fd], [], [], .05)[0]:
                try:
                    log = (log + os.read(fd, 65536))[-1000:]
                except OSError as error:
                    if error.errno == errno.EIO:
                        break
                    raise
            if (d/'state').exists():
                screen = json.loads((d/'state').read_text())
                if check(screen):
                    print('PASS', label)
                    return
        raise AssertionError((label, screen, log))

    try:
        wait('fullscreen startup', lambda s: s['id'] == origin and any(s['screen']))
        os.write(fd, b'/receipt\r')
        wait('job summary', lambda s: '294 passed, 0 failed. One PDF test skipped: Poppler was missing.' in ' '.join(s['screen']))
        os.write(fd, b'/step\r')
        def at_step(width):
            return lambda s: s['width'] == width and 'Step 3: Choose a folder' in s['screen'][0]

        wait('scrollback', at_step(112))
        resize(fd, 42)
        wait('resize', at_step(42))
        resize(fd, 112)
        wait('rewiden', at_step(112))
        os.write(fd, b'/agent --name=Code_review Check this\r')
        wait('launch', lambda s: (d/'endpoint').exists())
        with socket.socket(socket.AF_UNIX) as child:
            child.settimeout(4)
            child.connect((d/'endpoint').read_text().strip())
            assert json.loads(child.recv(4096))['turn'] == 1
            os.write(fd, b'/new\r')
            wait('new chat', lambda s: s['id'] != origin)
            os.write(fd, b'release notes draft')
            wait('typing', lambda s: s['draft'] == 'release notes draft')
            child.sendall(b'{"turn":1,"status":"finished","text":"private findings"}\n')
            wait('quiet notice', lambda s: s['reports'] == 0 and s['draft'] == 'release notes draft'
                 and 'Code review ready.' in s['screen'] and 'private findings' not in str(s))
            os.write(fd, b'\x15')
            wait('clear draft', lambda s: not s['draft'])
            os.write(fd, b'/back\r')
            wait('report only in origin', lambda s: s['id'] == origin and s['reports'] == 1
                 and 'Code review ready.' in s['screen'])
            os.write(fd, b'\x0f')
            wait('expand report', lambda s: 'private findings' in str(s['screen']))
    finally:
        if os.waitpid(pid, os.WNOHANG)[0] == 0:
            os.kill(pid, signal.SIGKILL)
            os.waitpid(pid, 0)
        os.close(fd)


if __name__ == '__main__':
    temp = Path.home()/'Temp'
    temp.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=temp) as folder:
        run(Path(folder))
