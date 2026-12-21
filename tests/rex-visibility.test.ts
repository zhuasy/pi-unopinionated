import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { homedir } from 'node:os';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import register, { parseAgentCommand } from '../packages/tools/subagents/rex-agents.ts';

function fixture(t: TestContext, rejectResult = false) {
  const dir = mkdtempSync(join(homedir(), 'Temp/rex-'));
  const env = { ...process.env };
  process.env.HOME = dir;
  process.env.PATH = dir;
  process.env.XDG_RUNTIME_DIR = dir;
  delete process.env.PI_REX_CHILD;
  delete process.env.PI_REX_AGENT_SOCKET;
  t.after(() => {
    for (const key of ['HOME', 'PATH', 'XDG_RUNTIME_DIR', 'PI_REX_CHILD', 'PI_REX_AGENT_SOCKET']) {
      if (env[key] === undefined) delete process.env[key];
      else process.env[key] = env[key];
    }
    rmSync(dir, { recursive: true, force: true });
  });
  // Fake only the terminal launch. Parent and child use the real control socket.
  writeFileSync(join(dir, 'rex'), `#!/bin/sh
if [ "$1" = whoami ]; then echo '{"session_id":"session:s","block_id":"block:parent"}'; exit 0; fi
if [ "$1" = block ]; then echo "$*" > "$XDG_RUNTIME_DIR/focus"; exit 0; fi
printf '%s\n' "$@" > "$XDG_RUNTIME_DIR/args"
for arg do
  case "$arg" in PI_REX_AGENT_SOCKET=*) echo "\${arg#*=}" > "$XDG_RUNTIME_DIR/path";; esac
done
if [ -f "$XDG_RUNTIME_DIR/hold" ]; then exec /bin/sleep 10; fi
echo '{"block_ids":["block:b-'"$3"'"]}'
`, { mode: 0o700 });
  const parent: Record<string, Function> = {};
  const calls: Record<string, Function> = {};
  const results: any[] = [];
  const triggers: boolean[] = [];
  register({
    on: (event: string, fn: Function) => parent[event] = fn,
    registerTool: (tool: any) => calls[tool.name] = tool.execute,
    registerCommand() {},
    registerMessageRenderer() {},
    sendMessage(msg: unknown, options: { triggerTurn: boolean }) {
      triggers.push(options.triggerTurn);
      if (rejectResult) throw Error('parent unavailable');
      results.push(msg);
    },
  } as any);
  t.after(() => parent.session_shutdown());
  return { dir, calls, results, triggers };
}

test('delegated reports keep normal follow-up unless a draft is in progress', async t => {
  const { dir, calls, triggers } = fixture(t);
  let draft = '';
  const ui = { getEditorText: () => draft, setWidget() {} };
  await calls.subagents__spawn('', {
    name: 'Docs', task: 'review', model: 'test', thinking: 'high',
  }, undefined, undefined, { cwd: dir, hasUI: true, ui });
  const socket = createConnection(readFileSync(join(dir, 'path'), 'utf8').trim());
  t.after(() => socket.destroy());
  const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
  await lines.next();
  socket.write(JSON.stringify({ turn: 1, status: 'finished', text: 'ready' }) + '\n');
  await t.waitFor(() => assert.equal(triggers.length, 1));
  await calls.subagents__send('', { id: 'Docs', message: 'more' });
  await lines.next();
  draft = 'writing';
  socket.write(JSON.stringify({ turn: 2, status: 'finished', text: 'ready' }) + '\n');
  await t.waitFor(() => assert.equal(triggers.length, 2));
  assert.deepEqual(triggers, [true, false]);
});

test('a switched chat gets a temporary notice only; the originating branch gets the report once', async t => {
  const { dir } = fixture(t);
  const tui = { requestRender() {} };
  const theme = { fg: (_: string, text: string) => text };
  function open(id: string, leaf = 'origin') {
    const events: Record<string, Function> = {}, tools: Record<string, Function> = {};
    const messages: any[] = [];
    let renderer!: Function;
    const widgets = new Map<string, any>();
    const ctx = {
      cwd: dir, mode: 'tui', hasUI: true,
      ui: {
        getEditorText: () => 'release notes draft',
        setWidget(key: string, factory?: Function) {
          widgets.get(key)?.dispose?.();
          widgets.set(key, factory?.(tui, theme));
        },
      },
      sessionManager: {
        getSessionId: () => id, getSessionFile: () => dir + '/' + id,
        getLeafId: () => leaf, getBranch: () => [{ id: leaf }],
      },
    };
    register({
      on: (event: string, fn: Function) => events[event] = fn,
      registerTool: (tool: any) => tools[tool.name] = tool.execute,
      registerMessageRenderer: (_: string, fn: Function) => renderer = fn,
      registerCommand() {},
      sendMessage: (msg: any, options: any) => messages.push({ msg, options }),
    } as any);
    events.session_start({}, ctx);
    return {
      messages, renderer, ctx, tools,
      notice: () => widgets.get('rex-notice').render(60).join('').trim(),
      close(reason = 'resume') {
        events.session_shutdown({ reason });
        for (const widget of widgets.values()) widget?.dispose?.();
      },
      navigate(newLeaf: string) { leaf = newLeaf; events.session_tree(); },
    };
  }
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const origin = open('review');
  await origin.tools.subagents__spawn('', {
    name: 'Code review', task: 'private', model: 'test', thinking: 'high',
  }, undefined, undefined, origin.ctx);
  const socket = createConnection(readFileSync(join(dir, 'path'), 'utf8').trim());
  t.after(() => socket.destroy());
  const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
  await lines.next();
  origin.close('new');
  const other = open('notes');
  socket.write(JSON.stringify({ turn: 1, status: 'finished', text: 'secret review', saved: 'abc' }) + '\n');
  assert.deepEqual(JSON.parse((await lines.next()).value!), { ack: 1, close: false });
  assert.equal(other.notice(), 'Code review ready.');
  assert.equal(other.ctx.ui.getEditorText(), 'release notes draft');
  assert.deepEqual((await other.tools.subagents__list()).structuredContent, []);
  assert.deepEqual([origin.messages, other.messages], [[], []]);
  t.mock.timers.tick(6000);
  assert.equal(other.notice(), '');
  other.close();
  const resumed = open('review', 'sibling');
  t.after(() => resumed.close('quit'));
  assert.equal(resumed.messages.length, 0);
  assert.deepEqual((await resumed.tools.subagents__list()).structuredContent, []);
  resumed.navigate('origin');
  resumed.navigate('origin');
  assert.equal(resumed.messages.length, 1);
  const { msg, options } = resumed.messages[0];
  assert.equal(options.triggerTurn, false);
  assert.match(msg.content, /secret review/);
  assert.equal(resumed.renderer(msg, { expanded: false }, theme).render(80)[0].trim(), 'Code review ready.');
  assert.equal(resumed.renderer(msg, { expanded: true }, theme), undefined);
  assert.equal(resumed.renderer({ details: { name: 'x\nprivate', status: 'finished' } }, {}, theme), undefined);
  assert.equal((await resumed.tools.subagents__list()).structuredContent[0].name, 'Code review');
});

test('delegated tools update one active-only strip without extra turns', { timeout: 5000 }, async (t) => {
  const { dir, calls, results } = fixture(t);
  const child: Record<string, Function> = {};
  t.after(() => child.session_shutdown?.());
  let widget: any, renders = 0;
  const ui = {
    setWidget(_key: string, factory?: Function, options?: any) {
      widget?.dispose();
      if (factory) assert.equal(options.placement, 'aboveEditor');
      widget = factory?.({ requestRender: () => renders++ });
    },
  };
  const line = () => widget?.render(80)[0] ?? '';
  t.mock.timers.enable({ apis: ['Date', 'setInterval'] });
  await calls.subagents__spawn('', {
    task: 'private', name: 'review', model: 'test', thinking: 'high',
  }, undefined, undefined, { cwd: dir, hasUI: true, ui });
  assert.match(line(), /review +Starting +0:00/);
  process.env.PI_REX_AGENT_SOCKET = readFileSync(join(dir, 'path'), 'utf8').trim();
  const ready = Promise.withResolvers<void>();
  register({
    on: (event: string, fn: Function) => child[event] = fn,
    sendUserMessage: () => ready.resolve(),
  } as any);
  const stopped = Promise.withResolvers<void>();
  child.session_start({}, { abort() {}, shutdown: () => stopped.resolve() });
  await ready.promise;
  const start = (toolName: string) => child.tool_execution_start({
    toolCallId: toolName, toolName, args: { secret: 'private' },
  });
  start('codemode');
  child.ui_prompt_start();
  start('bash');
  await t.waitFor(() => assert.match(line(), /Needs input/));
  t.mock.timers.tick(2000);
  assert.match(line(), /! review +Needs input +0:02/);
  assert.equal(widget.render(12)[0].length, 12);
  child.ui_prompt_end();
  await t.waitFor(() => assert.match(line(), /review +Running shell +0:02/));
  assert.equal(results.length, 0);
  await child.agent_settled({ aborted: false }, { sessionManager: { getSessionFile: () => undefined } });
  await t.waitFor(() => assert.equal(widget, undefined));
  assert.equal(results.length, 1);
  const before = renders;
  t.mock.timers.tick(2000);
  assert.equal(renders, before);
  await calls.subagents__send('', { id: 'review', message: 'continue' });
  assert.match(line(), /review +Working +0:00/);
  await calls.subagents__stop('', { id: 'review' });
  assert.equal(typeof widget, 'undefined');
  await stopped.promise;

  const spawn = async (name: string) => (await calls.subagents__spawn('', {
    task: 'private', name, model: 'test', thinking: 'high',
  }, undefined, undefined, { cwd: dir, hasUI: true, ui })).structuredContent;
  await spawn('first');
  const second = await spawn('second');
  const click = (x: number, y = 2) => widget.handleMouse({ type: 'click', button: 'left', x, y });
  assert.equal(widget.render(80).length, 1);
  assert.match(line(), /▸ 2 subagents/);
  assert.ok(click(1, 0).handled);
  const x = widget.render(80)[2].indexOf('second');
  assert.ok(x > 0);
  assert.match(line(), /▾ 2 subagents/);
  assert.equal(click(70), undefined);
  assert.ok(click(x).handled);
  await t.waitFor(() => assert.equal(readFileSync(join(dir, 'focus'), 'utf8').trim(), 'block focus -s s ' + second.block));
  widget.render(x);
  assert.equal(click(x), undefined);
  assert.ok(click(1, 0).handled);
  assert.equal(widget.render(80).length, 1);
});

test('model agents use distinct task titles in this session; prompts stay off the command line', async t => {
  const { calls, dir } = fixture(t);
  const spawn = (name?: string, placement?: string) => calls.subagents__spawn('', {
    task: 'private prompt', name, placement, model: 'test', thinking: 'high',
  }, undefined, undefined, { cwd: dir });
  const args = () => readFileSync(join(dir, 'args'), 'utf8').trim().split('\n');
  await assert.rejects(spawn(), /task title/);
  await assert.rejects(spawn('Context recovery', 'background'), /tab or split/);
  const job = (await spawn('Context recovery')).structuredContent;
  assert.equal(job.name, 'Context recovery');
  assert.equal(job.session, 's');
  assert.deepEqual(args().slice(0, 6), ['window', 'new', job.name, '-s', 's', '--focus=false']);
  assert.doesNotMatch(args().join(' '), /private/);
  await assert.rejects(spawn('context recovery'), /unique/);
  await spawn('PDF citations', 'split');
  assert.deepEqual(args().slice(0, 10),
    ['run', '-s', 's', '-b', 'parent', '--split', 'right', '--label', 'PDF citations', '--focus=false']);
});

test('keep-open combines with placement and respects --', () => {
  assert.deepEqual(parseAgentCommand('--split=below --keep-open task'), {
    task: 'task', placement: 'split', direction: 'below', keepOpen: true,
  });
  assert.deepEqual(parseAgentCommand('--name=PDF_citations investigate'), { name: 'PDF citations', task: 'investigate' });
  assert.deepEqual(parseAgentCommand('-- --keep-open'), { task: '--keep-open' });
});

async function lifecycle(t: TestContext, keepOpen = false, rejectResult = false) {
  const { dir, calls, results } = fixture(t, rejectResult);
  const args = () => readFileSync(join(dir, 'args'), 'utf8').trim().split('\n');
  const send = (message: string, signal?: AbortSignal) =>
    calls.subagents__send('', { id: 'review', message }, signal);
  const stop = () => calls.subagents__stop('', { id: 'review' });
  const info = async () => (await calls.subagents__list()).structuredContent[0];
  const path = () => readFileSync(join(dir, 'path'), 'utf8').trim();
  await calls.subagents__spawn('', {
    task: 'private', name: 'review', model: 'test', thinking: 'high', keepOpen,
  }, undefined, undefined, { cwd: dir });
  assert.deepEqual(args().slice(0, 6), ['window', 'new', 'review', '-s', 's', '--focus=false']);
  assert.ok(args().includes('--session-id'));
  const id = args()[args().indexOf('--session-id') + 1];
  const file = join(dir, id + '.jsonl');
  writeFileSync(file, JSON.stringify({ type: 'session', id }));
  async function connect() {
    const events: Record<string, Function> = {};
    const tasks: string[] = [];
    const state = { closed: false, editor: '', busy: false, pending: false, id };
    const ctx = {
      sessionManager: { getSessionId: () => state.id, getSessionFile: () => file },
      ui: { getEditorText: () => state.editor },
      isIdle: () => !state.busy, hasPendingMessages: () => state.pending,
      abort() {},
      shutdown() {
        assert.ok(results.length, 'result delivered before shutdown');
        state.closed = true;
        events.session_shutdown();
      },
    };
    process.env.PI_REX_AGENT_SOCKET = path();
    register({
      on: (event: string, fn: Function) => events[event] = fn,
      sendUserMessage: (task: string) => tasks.push(task),
    } as any);
    assert.equal(process.env.PI_REX_AGENT_SOCKET, undefined);
    t.after(() => events.session_shutdown());
    events.session_start({}, ctx);
    await t.waitFor(() => assert.ok(tasks.length));
    events.input({ source: 'extension' });
    async function settle(stopReason = 'stop', text = 'done') {
      events.message_end({ message: { role: 'assistant', stopReason, content: [{ type: 'text', text }] } });
      await events.agent_settled({ aborted: stopReason === 'aborted' }, ctx);
    }
    return { state, events, tasks, settle };
  }
  return { args, connect, id, send, stop, info, path, results, file };
}

test('successful child exits after acknowledgement; send resumes its UUID on a fresh socket', { timeout: 5000 }, async (t) => {
  const { args, connect, id, results, send } = await lifecycle(t);
  const first = await connect();
  const original = args();
  assert.deepEqual(first.tasks, ['private']);
  await first.settle();
  await t.waitFor(() => assert.ok(first.state.closed));
  assert.equal(results[0].content, '[Subagent review: finished]\ndone');
  const next = await send('private followup');
  assert.equal(next.structuredContent.id, 'a1');
  assert.deepEqual(args().slice(0, 6), original.slice(0, 6));
  assert.ok(args().includes('--session'));
  assert.equal(args()[args().indexOf('--session') + 1], id);
  assert.ok(!args().includes('--session-id'));
  assert.ok(!args().join(' ').includes('private'));
  assert.notEqual(args().find(a => a.startsWith('PI_REX_AGENT_SOCKET=')), original.find(a => a.startsWith('PI_REX_AGENT_SOCKET=')));
  const second = await connect();
  assert.deepEqual(second.tasks, ['private followup']);
  await second.settle();
  await t.waitFor(() => assert.ok(second.state.closed));
  assert.equal(results.length, 2);
});

test('unacknowledged success does not close the pane', { timeout: 5000 }, async (t) => {
  const { connect, results, info } = await lifecycle(t, false, true);
  const { state, settle } = await connect();
  await settle();
  await t.waitFor(async () => assert.equal((await info()).status, 'closed'));
  assert.equal(state.closed, false);
  assert.equal(results.length, 0);
});

for (const reason of [
  'error', 'aborted', 'interactive', 'prompt', 'editor', 'keepOpen', 'unsaved',
  'busy', 'pending', 'wrong session', 'blank reply', 'lost file during ack', 'user bash during ack',
  'session changed during ack',
]) {
  test(reason + ' leaves the child connected', { timeout: 5000 }, async (t) => {
    const { connect, results, send, file } = await lifecycle(t, reason === 'keepOpen');
    const { events, state, settle, tasks } = await connect();
    if (reason === 'interactive') events.input({ source: 'interactive' });
    if (reason === 'prompt') events.ui_prompt_start();
    if (reason === 'editor') state.editor = 'draft';
    if (reason === 'unsaved') rmSync(file);
    if (reason === 'wrong session') state.id = 'other';
    if (reason === 'busy') state.busy = true;
    if (reason === 'pending') state.pending = true;
    const settling = settle(
      ['error', 'aborted'].includes(reason) ? reason : 'stop',
      reason === 'blank reply' ? '  ' : 'done',
    );
    if (reason === 'lost file during ack') rmSync(file);
    if (reason === 'session changed during ack') state.id = 'other';
    if (reason === 'user bash during ack') events.user_bash();
    await settling;
    await t.waitFor(() => assert.equal(results.length, 1));
    assert.equal(state.closed, false);
    await send('more');
    await t.waitFor(() => assert.deepEqual(tasks, ['private', 'more']));
  });
}

test('reply wording cannot veto closing, but an unsaved full reply does', { timeout: 5000 }, async (t) => {
  const { connect, send, results } = await lifecycle(t);
  const { state, tasks, settle } = await connect();
  writeFileSync(join(homedir(), 'Temp'), 'not a directory');
  await settle('stop', 'x'.repeat(7000));
  await t.waitFor(() => assert.equal(results.length, 1));
  assert.match(results[0].content, /Truncated; could not save/);
  assert.equal(state.closed, false);
  await send('more');
  await t.waitFor(() => assert.equal(tasks.length, 2));
  await settle('stop', 'An ordinary answer: Open the Rex terminal.]');
  await t.waitFor(() => assert.ok(state.closed));
});

test('a new task overtaking a result invalidates the old close request', { timeout: 5000 }, async (t) => {
  const { connect, send, results } = await lifecycle(t);
  const { state, tasks, settle } = await connect();
  const first = settle('stop', 'stale');
  await send('next'); // before the parent reads the result
  await first;
  await t.waitFor(() => assert.deepEqual(tasks, ['private', 'next']));
  assert.equal(state.closed, false);
  await settle();
  await t.waitFor(() => assert.ok(state.closed));
  assert.deepEqual(results.map(r => r.content), ['[Subagent review: finished]\ndone']);
});

test('a delayed acknowledgement still retires an idle saved child', { timeout: 5000 }, async (t) => {
  const { connect, results, info } = await lifecycle(t);
  const { state, settle } = await connect();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const settling = settle();
  t.mock.timers.tick(10_000); // Parent has not read the result yet.
  assert.equal(state.closed, false);
  t.mock.timers.reset();
  await settling;
  await t.waitFor(() => assert.equal(results.length, 1));
  await t.waitFor(() => assert.ok(state.closed, 'child ignored the delayed acknowledgement'), { timeout: 1000 });
  await t.waitFor(async () => assert.equal((await info()).block, undefined));
});

test('a draft entered during a delayed acknowledgement keeps the same child connected', { timeout: 5000 }, async (t) => {
  const { connect, send, results } = await lifecycle(t);
  const { state, tasks, settle } = await connect();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const first = settle();
  t.mock.timers.tick(10_000);
  state.editor = 'draft';
  t.mock.timers.reset();
  await first;
  await t.waitFor(() => assert.equal(results.length, 1));
  await send('next');
  await t.waitFor(() => assert.deepEqual(tasks, ['private', 'next']));
  assert.equal(state.closed, false);
  state.editor = '';
  await settle();
  await t.waitFor(() => assert.ok(state.closed));
});

test('failed resume leaves the same saved session available for retry', { timeout: 5000 }, async (t) => {
  const { connect, send, args, id } = await lifecycle(t);
  const first = await connect();
  await first.settle();
  await t.waitFor(() => assert.ok(first.state.closed));
  const path = process.env.PATH;
  process.env.PATH = join(homedir(), 'missing');
  await assert.rejects(send('retry'), /ENOENT/);
  process.env.PATH = path;
  await send('retry');
  assert.equal(args()[args().indexOf('--session') + 1], id);
  assert.deepEqual((await connect()).tasks, ['retry']);
});

test('a saved full reply can close after delivery', { timeout: 5000 }, async (t) => {
  const { connect, results } = await lifecycle(t);
  const { state, settle } = await connect();
  await settle('stop', 'x'.repeat(7000));
  await t.waitFor(() => assert.ok(state.closed));
  assert.match(results[0].content, /Full response:/);
});

// Hold the child's close confirmation so sends can deterministically race it.
async function pendingClose(t: TestContext) {
  const job = await lifecycle(t);
  const socket = createConnection(job.path());
  t.after(() => socket.destroy());
  const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
  const read = async () => {
    const line = await lines.next();
    assert.ok(!line.done, 'unexpected socket close');
    return JSON.parse(line.value);
  };
  const write = (msg: object) => socket.write(JSON.stringify(msg) + '\n');
  assert.deepEqual(await read(), { task: 'private', turn: 1 });
  write({ status: 'finished', text: 'done', turn: 1, saved: job.id });
  assert.deepEqual(await read(), { ack: 1, close: true });
  assert.equal((await job.info()).status, 'finished');
  return { ...job, socket, read, write };
}

for (const closing of [true, false]) {
  test('cancelled send does not act on closing=' + closing, { timeout: 5000 }, async (t) => {
    const { write, send, read, connect, args } = await pendingClose(t);
    const controller = new AbortController();
    const rejected = assert.rejects(send('cancelled', controller.signal), { name: 'AbortError' });
    controller.abort();
    await rejected; // No need to wait for the child to decide.
    assert.ok(args().includes('--session-id'));
    write({ closing, turn: 1 });
    await send('wanted');
    if (closing) assert.deepEqual((await connect()).tasks, ['wanted']);
    else assert.deepEqual(await read(), { task: 'wanted', turn: 2 });
  });
}

test('aborting a relaunch before Rex returns withholds the task and permits retry', { timeout: 5000 }, async (t) => {
  const { write, send, path, info, results, connect } = await pendingClose(t);
  const hold = join(homedir(), 'hold');
  writeFileSync(hold, '');
  const original = path();
  write({ closing: true, turn: 1 });
  const controller = new AbortController();
  const rejected = assert.rejects(send('cancelled', controller.signal), { name: 'AbortError' });
  await t.waitFor(() => assert.ok(path() && path() !== original));
  const socket = createConnection(path());
  t.after(() => socket.destroy());
  let data = '';
  socket.on('data', chunk => data += chunk);
  const closed = once(socket, 'close');
  await t.waitFor(() => assert.ok(!existsSync(path()))); // parent accepted the early connection
  const other = new AbortController();
  const waiting = assert.rejects(send('also cancelled', other.signal), { name: 'AbortError' });
  other.abort();
  await waiting;
  controller.abort();
  await rejected;
  await closed;
  assert.equal(data, '');
  assert.equal((await info()).status, 'finished');
  assert.equal(results.length, 1);
  rmSync(hold);
  await send('retry');
  assert.deepEqual((await connect()).tasks, ['retry']);
});

test('sends racing a confirmed close share one resumed session', { timeout: 5000 }, async (t) => {
  const { write, send, connect, args, id } = await pendingClose(t);
  const sends = [send('next'), send('steer')];
  write({ closing: false, turn: 0 });
  write({ closing: true, turn: 1 });
  await Promise.all(sends);
  assert.equal(args()[args().indexOf('--session') + 1], id);
  const resumed = await connect();
  await t.waitFor(() => assert.deepEqual(resumed.tasks, ['next', 'steer']));
});

test('a declined close releases the send on the same socket', { timeout: 5000 }, async (t) => {
  const { write, send, read, info, results } = await pendingClose(t);
  const next = send('more');
  write({ closing: true, turn: 0 });
  write({ closing: false, turn: 1 });
  await next;
  assert.deepEqual(await read(), { task: 'more', turn: 2 });
  write({ status: 'finished', text: 'stale', turn: 1 });
  write({ status: 'failed', text: 'current', turn: 2 });
  await t.waitFor(async () => assert.equal((await info()).status, 'failed'));
  assert.equal(results.length, 2);
  assert.match(results[1].content, /current/);
});

for (const reason of ['disconnect', 'timeout']) {
  test(reason + ' during close releases waiters without resuming', { timeout: 5000 }, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { socket, send, info, results } = await pendingClose(t);
    const rejected = assert.rejects(send('more'), /no longer connected/);
    if (reason === 'disconnect') socket.destroy();
    else t.mock.timers.tick(5000);
    await rejected;
    assert.equal((await info()).status, 'closed');
    assert.equal(results.length, 1);
  });
}

test('disconnect before a result reports once without resuming', { timeout: 5000 }, async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { connect, info, send, results } = await lifecycle(t);
  (await connect()).events.session_shutdown();
  await t.waitFor(async () => assert.equal((await info()).status, 'disconnected'));
  t.mock.timers.tick(120000);
  assert.equal(results.length, 1);
  assert.match(results[0].content, /closed before returning/);
  await assert.rejects(send('more'), /no longer connected/);
});

test('connection timeout reports once and rejects later sends', { timeout: 5000 }, async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { send, info, results } = await lifecycle(t);
  t.mock.timers.tick(60000);
  assert.equal((await info()).status, 'disconnected');
  assert.equal(results.length, 1);
  assert.match(results[0].content, /did not connect/);
  await assert.rejects(send('more'), /no longer connected/);
});

test('a result or stop before start cancels the deadline', { timeout: 5000 }, async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { connect, results, send, stop, info } = await lifecycle(t);
  const { settle, state } = await connect();
  await settle('error', 'preflight failed');
  await t.waitFor(() => assert.equal(results.length, 1));
  t.mock.timers.tick(120000);
  assert.equal(results.length, 1);
  await send('retry');
  await stop();
  t.mock.timers.tick(120000);
  assert.equal((await info()).status, 'stopped');
  await t.waitFor(() => assert.ok(state.closed));
  assert.equal(results.length, 1);
});

test('connected child without a prompt start fails once and ignores late settlement', { timeout: 5000 }, async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { connect, results, info, send } = await lifecycle(t, true);
  const { events, settle, tasks } = await connect();
  t.mock.timers.tick(60000);
  assert.equal((await info()).status, 'failed');
  assert.match(results[0].content, /did not start/);
  events.agent_start();
  await settle('error', 'late');
  await setImmediate();
  assert.equal(results.length, 1);
  await send('retry');
  await t.waitFor(() => assert.equal(tasks.length, 2));
  t.mock.timers.tick(60000);
  assert.equal((await info()).status, 'failed');
  assert.equal(results.length, 2);
  assert.match(results[1].content, /did not start/);
});

test('start deadline does not limit running or steered work', { timeout: 5000 }, async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { connect, send, info, results } = await lifecycle(t, true);
  const { events, tasks, settle } = await connect();
  events.agent_start();
  await setImmediate(); // Allow the parent to read the start acknowledgement.
  t.mock.timers.tick(120000);
  assert.equal((await info()).status, 'running');
  await send('steer');
  await t.waitFor(() => assert.equal(tasks.length, 2));
  t.mock.timers.tick(120000);
  assert.equal((await info()).status, 'running');
  assert.equal(results.length, 0);
  await settle();
  await t.waitFor(() => assert.equal(results.length, 1));
  await send('idle followup');
  await t.waitFor(() => assert.equal(tasks.length, 3));
  t.mock.timers.tick(60000);
  assert.equal((await info()).status, 'failed');
  assert.equal(results.length, 2);
});

test('stop racing a confirmed close cannot launch a new pane', { timeout: 5000 }, async (t) => {
  const { write, stop, info } = await pendingClose(t);
  const rejected = assert.rejects(stop(), /no longer connected/);
  write({ closing: true, turn: 1 });
  await rejected;
  assert.deepEqual(await info(), { id: 'a1', name: 'review', placement: 'tab', status: 'finished' });
});
