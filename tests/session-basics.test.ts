import assert from 'node:assert/strict';
import { test } from 'node:test';
import sessionBasics, { bashTimeout } from '../packages/src/core/session-basics.ts';

test('/clear starts a fresh session without carrying over context', async () => {
  let clear!: Function;
  sessionBasics({
    on() {},
    registerCommand(name: string, command: { handler: Function }) {
      if (name === 'clear') clear = command.handler;
    },
  } as any);
  const calls: unknown[][] = [];
  await clear('', {
    async newSession(...args: unknown[]) {
      calls.push(args);
    },
  });
  assert.deepEqual(calls, [[]]);
});

test('/rename sets the Pi session name directly or prompts without clearing it on cancel', async () => {
  let rename!: Function;
  const names: string[] = [];
  const notifications: string[] = [];
  sessionBasics({
    on() {},
    registerCommand(name: string, command: { handler: Function }) {
      if (name === 'rename') rename = command.handler;
    },
    getSessionName: () => names.at(-1),
    setSessionName: (name: string) => names.push(name),
  } as any);

  const notify = (message: string) => notifications.push(message);
  await rename('  Login bug  ', { ui: { notify } });
  assert.deepEqual(names, ['Login bug']);

  for (const answer of [undefined, '  ', '  Login fix  ']) {
    const input = async (_title: string, placeholder: string) => {
      assert.equal(placeholder, 'Login bug');
      return answer;
    };
    await rename('', { ui: { input, notify } });
  }
  assert.deepEqual(names, ['Login bug', 'Login fix']);
  assert.deepEqual(notifications, ['Session name set: Login bug', 'Session name set: Login fix']);
});

test('Bash defaults apply only to omitted timeouts, including nested calls', () => {
  let handle!: Function;
  sessionBasics({
    on: (_: string, fn: Function) => {
      handle = fn;
    },
    registerCommand() {},
  } as any);
  const event = { toolName: 'bash', input: { command: 'true' }, parentToolCallId: 'codemode-1' };
  handle(event);
  assert.deepEqual(event.input, { command: 'true', timeout: bashTimeout() });
  const custom = { toolName: 'bash', input: { timeout: 600 } };
  handle(custom);
  assert.equal(custom.input.timeout, 600);
  const other = { toolName: 'read', input: {} };
  handle(other);
  assert.deepEqual(other.input, {});
  assert.equal(bashTimeout('invalid'), 120);
  assert.equal(bashTimeout('15'), 15);
  assert.equal(handle({ toolName: 'bash', input: { command: 'x\0y' } }).block, true);
  assert.equal(handle({ toolName: 'bash', input: { command: String.raw`printf 'x\0y'` } }), undefined);
});
