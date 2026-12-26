import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { stripVTControlCharacters as plain } from 'node:util';
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { AssistantMessageComponent, createCodemodeExtension, initTheme, ToolExecutionComponent } from '@earendil-works/pi-coding-agent';
import { indexedColor, visibleWidth } from '@earendil-works/pi-tui';
import compact from '../packages/src/ui/compact-ui.ts';
import { changeFor, changeLines } from '../packages/src/ui/polish.ts';

initTheme('dark');
const previous = process.env.PI_CODING_AGENT_DIR;
let profile: string;
beforeEach(() => {
  profile = mkdtempSync(join(homedir(), 'Temp/pi-ui-profile-'));
  process.env.PI_CODING_AGENT_DIR = profile;
});
afterEach(() => {
  if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previous;
  rmSync(profile, { recursive: true, force: true });
});
function fixture(cwd = process.cwd()) {
  const events = new Map<string, Function[]>();
  let renderer!: Function;
  let postmortem!: Function;
  let motion!: Function;
  let markdown!: (text: string) => string;
  compact({
    events: { on() {} },
    registerCommand(name: string, command: any) {
      if (name === 'postmortem') postmortem = command.handler;
      if (name === 'motion') motion = command.handler;
    },
    registerMarkdownTransformer(transform: typeof markdown, options: any) {
      assert.deepEqual(options.messageTypes, ['assistant']);
      markdown = transform;
    },
    registerToolRenderer(fn: Function) { renderer = fn; },
    on(key: string, fn: Function) { events.set(key, [...events.get(key) ?? [], fn]); },
  } as any);
  function emit(key: string, event: any, ctx = {}) {
    for (const fn of events.get(key) ?? []) fn(event, { hasUI: true, cwd, ...ctx });
  }
  function row(id: string, name = 'codemode', args = { code: id }, replay = false) {
    const c = new ToolExecutionComponent(name, id, args, {}, renderer(name, () => undefined), { requestRender() {} } as any, cwd);
    if (!replay) c.setArgsComplete();
    return c;
  }
  return { emit, row, renderer, postmortem, motion, markdown };
}
const output = (text = '', details?: any, isError = false) => ({ content: [{ type: 'text', text }], isError, details });
const view = (row: ToolExecutionComponent) => plain(row.render(100).join('\n'));
const read = (path: string) => ({ name: 'read', status: 'ok', args: JSON.stringify({ path }) });

function exampleFixture() {
  const { emit, markdown } = fixture();
  const ui = {
    theme: { fg: (color: string, text: string) => color === 'error' ? '\x1b[31m' + text + '\x1b[39m' : text },
    setHiddenThinkingLabel() {}, setWorkingMessage() {}, setEditorComponent() {}, setFooter() {},
  };
  emit('session_start', {}, { ui, sessionManager: { getBranch: () => [] } });
  const render = (text: string) => new AssistantMessageComponent({
    role: 'assistant', content: [{ type: 'text', text }],
  } as any, false, undefined, undefined, 1, [markdown]);
  return { render, markdown };
}

test('assistant subheadings render without raw hashes, keeping numbers, inline code and wrap', () => {
  const { render, markdown } = exampleFixture();
  const source = '### 1. Discovery\n\nWe need a catalog.\n\n### 2. Accessibility and experimentation\n\n#### 3. `C#` & **composability**';
  const message = render(source);
  const lines = message.render(70).map(l => plain(l).trim()).filter(Boolean);
  assert.deepEqual(lines, [
    '1. Discovery', 'We need a catalog.', '2. Accessibility and experimentation', '3. C# & composability',
  ]);
  for (const width of [23, 38, 80]) {
    const frame = message.render(width);
    assert.ok(frame.every(l => visibleWidth(l) <= width));
    assert.doesNotMatch(plain(frame.join('')), /###/);
  }
  assert.equal(markdown('# Title\n\n## Section\n\n  ###### Detail ###'), '# Title\n\n## Section\n\n## Detail ###');
  assert.equal(markdown('### Partial'), '## Partial');
  assert.equal(markdown('###'), '##');
});

test('assistant heading polish preserves literal hashes and existing text example rails', () => {
  const { render, markdown } = exampleFixture();
  const literal = [
    '####### Not a heading', '###not-a-heading', 'prefix ### 1.', '`### literal`',
    '    ### indented code', '> ### quoted', '- ### list', '~~~md\n### code\n~~~',
  ].join('\n\n');
  assert.equal(markdown(literal), literal);
  const rows = render('### Output\n\n```text\n### code\n```').render(42);
  assert.deepEqual(rows.map(l => plain(l).trim()).filter(Boolean), ['Output', '│ ### code']);
});

test('assistant text examples use a wrapping rail instead of visible fences', () => {
  const { render, markdown } = exampleFixture();
  const message = render('Example:\n\n```text\n✗ Check dependencies\n  Could not find pi-demo-missing-package.\n```\nNext.');
  const wide = message.render(70).join('\n');
  assert.match(wide, /\x1b\[31m✗/);
  assert.deepEqual(plain(wide).split('\n').map(l => l.trim()).filter(Boolean), [
    'Example:', '│ ✗ Check dependencies', '│   Could not find pi-demo-missing-package.', 'Next.',
  ]);
  const narrow = message.render(32);
  assert.ok(narrow.every(line => visibleWidth(line) <= 32));
  assert.ok(narrow.filter(line => plain(line).trimStart().startsWith('│')).length > 2);
  const code = '````md\n```text\nexample\n```\n````\n\n```ts\nlet a = 1;\n```';
  assert.equal(markdown(code), code);
});

test('plain examples preserve indentation, blank lines, links and backticks literally', () => {
  const { render } = exampleFixture();
  const rows = ['✓ Check', '    [link](https://example.com)', '', '`code` **bold**', 'a `` b', '  two  '];
  const message = render(['~~~plaintext', ...rows, '~~~'].join('\n'));
  assert.deepEqual(message.render(60).map(l => plain(l).trim()).filter(Boolean), rows.map(l => ('│ ' + l).trim()));
});

test('the custom footer leaves messages and non-codemode renderers to Pi', () => {
  const { renderer, emit } = fixture();
  const registered: string[] = [];
  let hiddenLabel: string | undefined;
  let workingLabel: string | undefined;
  const ui = {
    setHiddenThinkingLabel(label: string) { hiddenLabel = label; },
    setWorkingMessage(label: string) { workingLabel = label; },
    setFooter() { registered.push('footer'); },
    setEditorComponent() { registered.push('editor'); },
  };
  emit('session_start', {}, { ui, sessionManager: { getBranch: () => [] } });
  assert.deepEqual(registered.sort(), ['editor', 'footer']);
  assert.equal(hiddenLabel, '');
  assert.equal(workingLabel, '');
  const message = new AssistantMessageComponent({
    role: 'assistant', content: [{ type: 'thinking', thinking: 'Provider summary' }],
  } as any, true, undefined, hiddenLabel);
  assert.deepEqual(message.render(66), []);
  message.setHideThinkingBlock(false);
  assert.match(plain(message.render(66).join('')), /Provider summary/);
  message.setHideThinkingBlock(true);
  assert.deepEqual(message.render(66), []);
  const native = { renderShell: 'default' };
  for (const name of ['read', 'write', 'edit', 'bash', 'third_party']) {
    assert.equal(renderer(name, () => native), native);
    assert.equal(renderer(name, () => undefined), undefined);
  }
});

test('expansion delegates to Pi for the full codemode script and output', () => {
  const { renderer } = fixture();
  let native: any;
  createCodemodeExtension()({ registerTool(tool: any) { native = tool; }, on() {} } as any);
  const script = { code: 'return 12345' };
  const row = new ToolExecutionComponent('codemode', 'x', script, {}, renderer('codemode', () => native),
    { requestRender() {} } as any, process.cwd());
  row.setArgsComplete();
  row.updateResult(output('full result', { calls: [read('alpha'), read('beta')] }));
  assert.match(view(row), /✓ read$/);
  assert.doesNotMatch(view(row), /12345|full result/);
  row.setExpanded(true);
  assert.match(view(row), /return 12345/);
  assert.match(view(row), /full result/);
  assert.match(view(row), /beta/);
  row.setExpanded(false);
  assert.match(view(row), /✓ read$/);
});

test('collapsing a live expanded row still lets Pi dispose its timer on completion', (t) => {
  const { renderer } = fixture();
  let native: any;
  createCodemodeExtension()({ registerTool(tool: any) { native = tool; }, on() {} } as any);
  t.mock.timers.enable({ apis: ['setInterval'] });
  let draws = 0;
  const row = new ToolExecutionComponent('codemode', 'timer', { code: 'return 1' }, {},
    renderer('codemode', () => native), { requestRender() { draws++; } } as any, process.cwd());
  row.setArgsComplete();
  row.markExecutionStarted();
  row.setExpanded(true);
  row.updateResult(output('', { calls: [] }), true);
  const live = draws;
  t.mock.timers.tick(1000);
  assert.ok(draws > live);
  row.setExpanded(false);
  row.updateResult(output('done'));
  const stopped = draws;
  t.mock.timers.tick(3000);
  assert.equal(draws, stopped);
});

test('the amber dot pulses with the shimmer, then settles at the same column', (t) => {
  let time = 0;
  t.mock.method(performance, 'now', () => time);
  const label = 'Check 界 and cafe\u0301';
  const c = fixture().row('shimmer', 'codemode', { code: '// ' + label + '\nreturn 1' });
  const frame = () => c.render(80).join('');
  const start = frame();
  time = 800;
  const middle = frame();
  assert.equal(plain(start), '  · ' + label);
  assert.equal(plain(middle), '  • ' + label);
  assert.equal(visibleWidth(middle), visibleWidth(start));
  assert.notEqual(middle.slice(middle.indexOf('C')), start.slice(start.indexOf('C')));
  assert.ok(middle.includes('e\u0301'));
  time = 1600;
  assert.equal(frame(), start);
  c.updateResult(output('done'));
  const done = frame();
  assert.equal(plain(done), '  ✓ ' + label);
  time = 2400;
  assert.equal(frame(), done);
});

test('motion previews stay local and stop when the action finishes', async () => {
  const { motion, row } = fixture();
  const c = row('motion', 'codemode', { code: '// Check 界\nreturn 1' });
  const theme = {
    fg: (_: string, s: string) => s,
    style: (s: string) => s,
    colors: { muted: indexedColor(7), text: indexedColor(15) },
  };
  const choose = (key: string) => motion('', { hasUI: true, ui: {
    custom(factory: Function) {
      let result;
      const keys = { matches: (data: string, name: string) => name === 'tui.select.' + data };
      const picker = factory({ requestRender() {} }, theme, keys, (value: string) => { result = value; });
      try {
        assert.ok(picker.render(32).every((line: string) => visibleWidth(line) <= 32));
        picker.handleInput('down');
        picker.handleInput(key);
        return result;
      } finally { picker.dispose(); }
    },
  } });
  await choose('cancel');
  assert.match(view(c).trim(), /^[·•] Check 界$/);
  for (const glyphs of ['⠖⠲⠴⠦', '✶✷✸✹✺', '›']) {
    await choose('confirm');
    assert.match(view(c).trim(), new RegExp('^[' + glyphs + '] Check 界$'));
  }
  c.updateResult(output('done'));
  assert.equal(view(c).trim(), '✓ Check 界');
});

test('streaming shows the complete label before execution, without a placeholder or fragments', () => {
  for (const prefix of ['', '// @options: {"timeout_ms":3000}\r\n']) {
    const c = fixture().row('x', 'codemode', { code: '' }, true);
    const label = 'Trace how /fast is saved';
    const code = prefix + '// ' + label;
    for (let i = 0; i <= code.length; i++) {
      c.updateArgs({ code: code.slice(0, i) });
      assert.deepEqual(c.render(80), []);
    }
    c.updateArgs({ code: code + '\n' });
    const pending = c.render(80);
    const active = () => assert.equal(view(c).trim().replace(/^[·•] /, ''), label);
    assert.match(plain(pending.join('')), /^  [·•] /);
    c.updateArgs({ code: code + '\nreturn 1' });
    active();
    c.setArgsComplete();
    c.markExecutionStarted();
    active();
    c.updateResult(output('done'));
    assert.equal(c.render(80).length, pending.length);
    assert.equal(plain(c.render(80).join('')), '  ✓ ' + label);
  }
});

test('one-line and unlabeled scripts still get a running row when arguments finish', () => {
  for (const [code, expected] of [['// Check settings', 'Check settings'], ['return 1', 'codemode']]) {
    const c = fixture().row('x', 'codemode', { code }, true);
    assert.deepEqual(c.render(80), []);
    c.setArgsComplete();
    assert.equal(view(c).trim().replace(/^[·•] /, ''), expected);
  }
});

test('a leading comment labels one script from streaming through expansion and replay', () => {
  const { renderer, row } = fixture();
  let native: any;
  createCodemodeExtension()({ registerTool(tool: any) { native = tool; }, on() {} } as any);
  const script = { code: '// @options: {"timeout_ms":3000}\r\n// Check the browser configuration\r\nreturn 12345' };
  const calls = [{ name: 'bash', args: '{"command":"cd ~/workplace && git status"}', status: 'ok' }];
  const c = new ToolExecutionComponent('codemode', 'x', script, {}, renderer('codemode', () => native),
    { requestRender() {} } as any, process.cwd());
  c.setArgsComplete();
  assert.match(view(c).trim(), /^[·•] Check the browser configuration$/);
  c.updateResult(output('', { calls }), true);
  assert.equal(view(c).match(/Check the browser configuration/g)?.length, 1);
  c.updateResult(output('full result', { calls }));
  assert.match(view(c), /✓ Check the browser configuration$/);
  assert.doesNotMatch(view(c), /@options|workplace|12345|full result/);
  c.setExpanded(true);
  assert.match(view(c), /return 12345/);
  assert.match(view(c), /git status/);
  assert.match(view(c), /full result/);
  c.setExpanded(false);
  const replay = row('old', 'codemode', script, true);
  replay.updateResult(output('full result', { calls }));
  assert.equal(view(replay), view(c));
});

test('a script gets one row without timings, tools, commands or output at any width', () => {
  const r = fixture().row('x', 'codemode', { code: '// Check 界 and run tests\nreturn 1' });
  const bash = { name: 'bash', status: 'ok', durationMs: 1700, args: '{"command":"npm test"}' };
  const calls = [read('a'), bash, read('b'), { ...bash, name: 'web__open', args: '{}' }];
  r.updateResult(output('', { calls }), true);
  assert.match(view(r).trim(), /^[·•] Check 界 and run tests$/);
  r.updateResult({ ...output('full output', { calls }), durationMs: 2400 });
  assert.equal(view(r).trim(), '✓ Check 界 and run tests');
  for (let width = 1; width <= 120; width++) {
    const lines = r.render(width);
    assert.ok(lines.every(line => visibleWidth(line) <= width), 'width ' + width);
    if (width >= 32) assert.match(plain(lines.join('')), /Check 界 and run tests/);
  }
  r.updateResult(output('no calls'));
  assert.equal(view(r).trim(), '✓ Check 界 and run tests');
});

test('history reads report counts without exposing the source payload', () => {
  const { emit, row } = fixture();
  const c = row('request', 'codemode', { code: '// Check the original decision' });
  const call = { name: 'context__history', status: 'ok' };
  for (const count of [2, 1]) {
    emit('tool_execution_end', {
      parentToolCallId: 'request', toolName: call.name, toolCallId: 'request/' + count,
      result: { structuredContent: { items: Array(count).fill({ content: 'private excerpt' }) } },
    });
  }
  c.updateResult(output('', { calls: [call, call] }));
  assert.match(view(c), /Check the original decision · 3 history items read/);
  emit('turn_start', {});
  c.setExpanded(true);
  assert.match(view(c), /3 history items read/);
  assert.doesNotMatch(view(c), /private excerpt/);
});

test('unlabeled scripts use tool names without raw arguments or output', () => {
  const r = fixture().row('x');
  r.updateResult(output('hidden', { calls: [read('a'), read('b'), { name: 'web__open', status: 'ok' }] }));
  assert.equal(view(r).trim(), '✓ read, web.open');
  r.updateResult(output('hidden'));
  assert.equal(view(r).trim(), '✓ codemode');
});

test('only complete numbered diffs report line totals', () => {
  const diff = '  1 context\n- 2 old\n+ 2 new\n+ 3 extra';
  assert.equal(changeFor('edit', {}, { diff })?.totals, '+2 −1');
  assert.equal(changeFor('edit', {}, { diff: diff.repeat(80) })?.totals, undefined);
  assert.equal(changeFor('write', { content: 'fresh' })?.totals, undefined);
  assert.equal(changeFor('edit', { oldText: 'a', newText: 'b' })?.totals, undefined);
  const { row, emit } = fixture();
  emit('tool_result', { parentToolCallId: 'x', toolCallId: 'x/1', toolName: 'edit', details: { diff } });
  const r = row('x', 'codemode', { code: '// Update limits\nreturn 1' });
  r.updateResult(output('', { calls: [{ id: 'x/1', name: 'edit', status: 'ok', args: '{"path":"config.ts"}' }] }));
  assert.equal(view(r).trim(), '✓ Update limits');
  r.setExpanded(true);
  assert.match(view(r), /edit config\.ts \+2 −1/);
});

test('failures and cancellations stay visible; charges and diffs are available on expansion', () => {
  const { row } = fixture();
  const r = row('x', 'codemode', { code: '// Update config\nreturn 1' });
  const calls = [
    { name: 'bash', status: 'error', error: 'exit code 1' },
    { name: 'edit', status: 'ok', args: JSON.stringify({ path: 'f', oldText: 'before', newText: 'after' }) },
    { name: 'write', status: 'ok', args: JSON.stringify({ path: 'g', content: 'created' }) },
    { name: 'model', status: 'ok', cost: 0.25 },
  ];
  r.updateResult(output('', { calls }));
  assert.equal(view(r).trim(), '! Update config');
  assert.doesNotMatch(view(r), /before|created|0\.25/);
  r.setExpanded(true);
  assert.match(view(r), /exit code 1/);
  assert.match(view(r), /- before\s+\+ after/);
  assert.match(view(r), /created/);
  assert.match(view(r), /\$0\.25/);
  r.setExpanded(false);
  r.updateResult(output('', { calls: [{ name: 'bash', status: 'cancelled', error: 'stopped' }] }));
  assert.match(view(r), /⊘ Update config/);
  r.updateResult(output('syntax error', undefined, true));
  assert.equal(view(r).trim(), '✗ Update config');
});

test('raw failures appear only in the expanded view', () => {
  const error = '✖ Tests failed\n  AssertionError: expected false\n  at test.ts:3';
  const calls = [{ name: 'bash', status: 'error', args: '{"command":"npm test"}', error },
    { name: 'bash', status: 'error', error: 'lint failed' }];
  for (const code of ['// Test provider switching\nreturn 1', 'return 1']) {
    const r = fixture().row('x', 'codemode', { code });
    r.updateResult(output(error, { calls }, true));
    assert.match(view(r).trim(), /^✗ (Test provider switching|bash)$/);
    for (let width = 1; width <= 75; width++) {
      assert.ok(r.render(width).every(line => visibleWidth(line) <= width), 'width ' + width);
    }
    r.setExpanded(true);
    assert.match(view(r), /npm test/);
    assert.match(view(r), /AssertionError/);
    assert.match(view(r), /lint failed/);
  }
});

test('postmortems run automatically after reload, branch changes and new sessions until toggled off', async () => {
  const sent: string[] = [];
  const ctx = {
    hasUI: true,
    ui: { notify() {}, setEditorComponent() {}, setHiddenThinkingLabel() {}, setWorkingMessage() {}, setFooter() {} },
    sessionManager: { getBranch: () => [] },
    modelRegistry: {
      find: () => ({}), hasConfiguredAuth: () => true,
      streamSimple(_: unknown, context: any) {
        sent.push(context.messages[0].content);
        return { result: async () => ({ stopReason: 'stop', content: [] }) };
      },
    },
  };
  const start = () => {
    const session = fixture();
    session.emit('session_start', {}, ctx);
    return session;
  };
  const fail = (session: ReturnType<typeof fixture>, id: string) => session.emit('tool_result', {
    toolName: 'codemode', toolCallId: id, ...output('Script error:\n' + id, {}, true),
  }, ctx);
  const first = start();
  fail(first, 'default off');
  await first.postmortem('', ctx);
  first.emit('session_shutdown', {}, ctx);
  const second = start();
  fail(second, 'missing module');
  fail(second, 'test failed');
  second.emit('session_tree', {}, ctx);
  fail(second, 'invalid syntax');
  const concurrent = start();
  await second.postmortem('', ctx);
  fail(concurrent, 'revoked in another session');
  fail(start(), 'disabled');
  assert.deepEqual(sent, ['missing module', 'test failed', 'invalid syntax']);
});

test('postmortem explains a live failure once without changing the error or sending the conversation', async () => {
  const { emit, row, postmortem } = fixture();
  const reply = Promise.withResolvers<any>();
  const requests: any[] = [];
  const ctx = {
    hasUI: true, ui: { notify() {} },
    modelRegistry: {
      find: (provider: string, id: string) => ({ provider, id }), hasConfiguredAuth: () => true,
      streamSimple(...args: any[]) { requests.push(args); return { result: () => reply.promise }; },
    },
  };
  const raw = 'Test failed\n' + 'x'.repeat(600) + '\nCannot find module parse5\nAuthorization: Bearer secret123';
  const nested = { toolName: 'bash', toolCallId: 'x/1', parentToolCallId: 'x', ...output(raw, {}, true) };
  const calls = [{ id: 'x/1', name: 'bash', status: 'error', error: raw.slice(0, 500) }];
  const result = output('unrelated output\nScript error:\n' + raw, { calls }, true);
  const event = { toolName: 'codemode', toolCallId: 'x', ...result };
  emit('tool_result', nested, ctx);
  emit('tool_result', event, ctx);
  assert.equal(requests.length, 0);
  await postmortem('', ctx);
  emit('tool_result', nested, ctx);
  emit('tool_result', { ...event, isError: false }, ctx); // A handled command failure is not a failed script.
  emit('tool_result', { ...event, details: { calls: [{ status: 'cancelled', error: 'interrupted' }] } }, ctx);
  const replay = row('old', 'codemode', { code: 'return 1' }, true);
  replay.updateResult(result);
  assert.equal(view(replay).trim(), '✗ bash');
  assert.equal(requests.length, 0);
  emit('tool_result', nested, ctx);
  emit('tool_result', event, ctx);
  const r = row('x', 'codemode', { code: '// Check tests\nreturn 1' });
  r.updateResult(result);
  assert.equal(view(r).trim(), '✗ Check tests');
  assert.equal(requests.length, 1);
  const [model, context, opts] = requests[0];
  assert.deepEqual(model, { provider: 'devin', id: 'swe-2-1-low-lightning' });
  assert.equal(context.messages.length, 1);
  assert.match(context.messages[0].content, /Cannot find module parse5/);
  assert.doesNotMatch(JSON.stringify(context), /secret123|unrelated output|Check tests/);
  assert.equal(context.tools, undefined);
  assert.equal(opts.maxRetries, 0);
  reply.resolve({ stopReason: 'stop', content: [{ type: 'text', text: 'The parse5 dependency is missing.' }] });
  await new Promise(resolve => setImmediate(resolve));
  assert.match(view(r).trim(), /^✗ Check tests\s+The parse5 dependency is missing\.$/);
  assert.match(plain(r.render(24).join('')), /…/);
  r.setExpanded(true);
  assert.match(view(r), /Test failed/);
  r.setExpanded(false);
  assert.match(view(r), /parse5 dependency/);
  assert.equal(requests.length, 1);
  assert.equal(calls[0].error, raw.slice(0, 500));
});

test('script errors exclude previous output and stay hidden when the provider fails', async () => {
  const { emit, postmortem, row } = fixture();
  const sent: string[] = [];
  const ctx = {
    hasUI: true, ui: { notify() {} },
    modelRegistry: {
      find: () => ({}), hasConfiguredAuth: () => true,
      streamSimple(_: any, context: any) {
        sent.push(context.messages[0].content);
        throw Error('offline');
      },
    },
  };
  await postmortem('', ctx);
  for (const [id, details, prefix] of [
    ['spill', { fullOutputPath: '/private/spill' }, ''],
    ['write failed', {}, 'Warning: truncated output (original token count: 5000)\n'],
  ]) {
    emit('tool_result', { toolName: 'codemode', toolCallId: id,
      ...output(prefix + 'Script error:\nprivate output…tokens truncated…tail', details, true) }, ctx);
  }
  assert.deepEqual(sent, []);
  const result = output('private output\nScript error:\nSyntaxError: invalid token', {}, true);
  const event = { toolName: 'codemode', toolCallId: 'failed', ...result };
  emit('tool_result', event, ctx);
  const r = row('failed');
  r.updateResult(result);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sent, ['SyntaxError: invalid token']);
  assert.equal(view(r).trim(), '✗ codemode');
  r.setExpanded(true);
  assert.match(view(r), /SyntaxError/);
  await postmortem('', ctx);
  emit('tool_result', { ...event, toolCallId: 'later' }, ctx);
  assert.equal(sent.length, 1);
});

test('long script errors stay hidden until expansion', () => {
  const r = fixture().row('x', 'codemode', { code: '// Verify config\nreturn 1' });
  const error = 'long detail 界 '.repeat(100) + 'final message';
  r.updateResult(output(error, {}, true));
  assert.equal(plain(r.render(24).join('')).trim(), '✗ Verify config');
  r.setExpanded(true);
  assert.match(view(r), /final\s*message/);
});

test('only leading, printable comments override tool names and distinct labels stay separate', () => {
  const { row } = fixture();
  const result = output('', { calls: [read('first'), read('second')] });
  for (const code of ['// @options: {}\nreturn 1', '//  \nreturn 1', 'return 1 // note',
    '//\t\x1b[31mhidden', '// \u202ereverse', '/// reference', '//# sourceURL=test']) {
    const r = row('x', 'codemode', { code });
    r.updateResult(result);
    assert.match(view(r), /✓ read$/);
  }
  const a = row('a', 'codemode', { code: '// Inspect defaults\nreturn 1' });
  const b = row('b', 'codemode', { code: '// Compare user settings\nreturn 2' });
  a.updateResult(result);
  b.updateResult(result);
  assert.match(view(a), /Inspect defaults/);
  assert.match(view(b), /Compare user settings/);
  assert.ok(b.render(12).every(line => visibleWidth(line) <= 12));
});

test('replay uses persisted nested arguments without showing pending placeholders', () => {
  const { emit, row } = fixture();
  const call = { id: 'x/1', name: 'write', status: 'ok', arguments: { content: 'saved' } };
  const branch = [{ type: 'message', message: { role: 'toolResult', nestedCalls: { calls: [call] } } }];
  emit('session_tree', {}, { sessionManager: { getBranch: () => branch } });
  const r = row('x', 'codemode', { code: 'return 1' }, true);
  r.updateResult(output('', { calls: [{ ...call, args: '{' }] }));
  assert.equal(view(r).trim(), '✓ write');
  r.setExpanded(true);
  assert.match(view(r), /saved/);
  assert.doesNotMatch(view(r), /preparing|running/);
});

test('nested edit uses result ID, not truncated preview; failures suppress changes', () => {
  const { emit, row } = fixture();
  emit('tool_result', { parentToolCallId: 'x', toolCallId: 'x/1', toolName: 'edit', details: { diff: '-2 old\n+2 new' } });
  const r = row('x', 'codemode');
  r.updateResult(output('', { calls: [{ id: 'x/1', name: 'edit', status: 'ok', args: '{"path":"f",' }] }));
  assert.equal(view(r).trim(), '✓ edit');
  r.setExpanded(true);
  assert.match(view(r), /-2 old\s+\+2 new/);
  assert.match(view(r), /\+2 new/);
  const edit = row('e');
  edit.updateResult(output('', { calls: [{ name: 'edit', status: 'error', error: 'rejected',
    args: JSON.stringify({ path: 'f', oldText: 'old', newText: 'secret' }) }] }));
  assert.equal(view(edit).trim(), '! edit');
  edit.setExpanded(true);
  assert.match(view(edit), /rejected/);
});

test('small local write previews diffs on Linux and labeled content without a snapshot', t => {
  const cwd = mkdtempSync(join(homedir(), 'Temp/polish-write-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const { emit, row } = fixture(cwd);
  const input = { path: 'f', content: 'new\n' };
  const event = { parentToolCallId: 'script', toolCallId: 'w', toolName: 'write', input };
  writeFileSync(join(cwd, 'f'), 'old\n');
  emit('tool_call', event);
  writeFileSync(join(cwd, 'f'), input.content);
  emit('tool_result', event);
  const w = row('script');
  const call = { id: 'w', name: 'write', status: 'ok', args: JSON.stringify(input) };
  w.updateResult(output('', { calls: [call] }));
  assert.equal(view(w).trim(), '✓ write');
  w.setExpanded(true);
  if (process.platform === 'linux') assert.match(view(w), /-1 old\s+\+1 new/);
  else assert.match(view(w), /written content\s+│ new/);
  const replay = row('other');
  replay.updateResult(output('', { calls: [{ ...call, id: 'other/1' }] }));
  replay.setExpanded(true);
  assert.match(view(replay), /written content/);
  assert.doesNotMatch(view(replay), /old/);
});

test('diff palette, controls, preview budget and narrow widths', () => {
  const change = changeFor('edit', { edits: [{ oldText: 'a', newText: 'b\x1b[0m' }] });
  const lines = changeLines(change, { fg: (color: string, s: string) => color + s } as any);
  assert.match(lines[0], /toolDiffRemoved- a/);
  assert.match(lines[1], /toolDiffAdded\+ b/);
  assert.doesNotMatch(lines[1], /\x1b/);
  const { row, emit } = fixture();
  emit('tool_result', { parentToolCallId: 'e', toolCallId: 'e/1', toolName: 'edit',
    details: { diff: '+1 界'.repeat(20).concat('\n').repeat(1000) } });
  const edit = row('e');
  edit.updateResult(output('', { calls: [{ id: 'e/1', name: 'edit', status: 'ok', args: '{}' }] }));
  const rendered = edit.render(12);
  assert.ok(rendered.length < 15);
  assert.ok(rendered.every(line => visibleWidth(line) <= 12));
});
