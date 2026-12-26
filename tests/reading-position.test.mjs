import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { Container, ScrollView, Text } from '@earendil-works/pi-tui';

test('interactive Pi: receipts, resize, typing, switch, return and expand on a PTY', t => {
  if (!['linux', 'darwin'].includes(process.platform)) return t.skip('Requires a Unix PTY');
  const replay = fileURLToPath(new URL('./terminal.py', import.meta.url));
  try {
    const log = execFileSync('python3', ['-u', replay], { encoding: 'utf8', stdio: 'pipe', timeout: 60000 });
    assert.match(log, /PASS expand report/);
  } catch (error) {
    if (error.code === 'ENOENT') return t.skip('python3 unavailable');
    throw error;
  }
});

test('native fullscreen scrollback does not drift on repeated resize', () => {
  const chat = new Container();
  const earlier = new Text('earlier message '.repeat(15), 0, 0);
  chat.addChild(earlier);
  chat.addChild(new Text(Array.from({ length: 500 }, (_, i) => 'word' + i).join(' '), 0, 0));
  const view = new ScrollView(chat, { follow: 'end' });
  const paint = width => {
    const lines = view.render(width);
    view.updateLayout(lines.length, 8, () => {});
    return lines[view.scrollTop];
  };
  paint(100);
  view.scrollTo(15);
  const top = paint(100);
  for (const width of [73, 42, 73]) {
    paint(width);
    assert.equal(paint(100), top);
    assert.equal(view.scrollTop, 15);
  }
  // Removing an earlier message can invalidate Pi's anchor. Stay in scrollback
  // rather than jumping to the end; exact passage retention is up to Pi.
  chat.removeChild(earlier);
  paint(73);
  assert.equal(view.isFollowingEnd, false);
  view.scrollToEnd();
  chat.addChild(new Text('new reply', 0, 0));
  paint(100);
  assert.equal(view.scrollTop, view.render(100).length - 8);
});
