import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import * as ai from '@earendil-works/pi-ai';
import * as sdk from '@earendil-works/pi-coding-agent';
import sessionBasics from '../packages/src/core/session-basics.ts';
import jobs from '../packages/tools/jobs.ts';
import { describeTests, nodeReport } from '../packages/tools/job-tests.ts';
import choose from '../packages/tools/choose.ts';
import devin from '../packages/tools/devin.ts';

test('no inferred totals or free-form skip text from partial, duplicate or unknown summaries', () => {
  const totals = 'ℹ tests 295\nℹ suites 3\nℹ pass 294\nℹ fail 0\nℹ cancelled 0\nℹ skipped 1\nℹ todo 0\n';
  assert.equal(nodeReport(totals.slice(0, -10)), undefined);
  assert.equal(nodeReport(totals + totals), undefined);
  assert.equal(nodeReport(totals.replace('294', '2')), undefined);
  const reason = '﹣ PDF check (1ms) # Poppler unavailable\n';
  assert.equal(describeTests(nodeReport(reason + totals)), '294 passed, 0 failed. One PDF test skipped: Poppler was missing.');
  assert.equal(describeTests(nodeReport('﹣ private (1ms) # secret\n' + totals)), '294 passed, 0 failed. 1 skipped.');
});

async function until(check) {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await delay(10);
  }
  assert.fail('Timed out waiting for ' + check);
}

test('monitor coalesces bursts, ignores repeated snapshots and drops stale signals', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  let start, update, settled, pendingInput = false, branch = 'home';
  const messages = [];
  const command = Promise.withResolvers();
  const ctx = {
    hasUI: false, isIdle: () => true, hasPendingMessages: () => pendingInput,
    sessionManager: {
      getSessionId: () => 'chat', getLeafId: () => 'home', getBranch: () => [{ id: branch }],
    },
    executeTool: (_name, _args, opts) => {
      update = text => opts.onUpdate({ content: [{ type: 'text', text }] });
      return command.promise;
    },
  };
  jobs({
    registerTool(tool) { if (tool.name === 'jobs__start') start = tool.execute; },
    registerCommand() {}, registerEntryRenderer() {}, appendEntry() {},
    on(name, fn) { if (name === 'agent_settled') settled = fn; },
    sendMessage(message) { messages.push(message); },
  });
  await start('launch', { command: 'monitor', wakeOnEvent: true }, undefined, undefined, ctx);
  const signal = i => 'PI_JOB_EVENT ' + i + '\n';
  update('PI_JOB_EVENT 1');
  update('bad ' + signal(1) + signal(0) + signal('1 private'));
  assert.equal(messages.length, 0);
  update(signal(1));
  assert.equal(messages.length, 1);
  update(signal(1) + signal(2));
  update(signal(3));
  t.mock.timers.tick(29999);
  assert.equal(messages.length, 1);
  t.mock.timers.tick(1);
  assert.equal(messages.length, 2);
  update(signal(3) + signal(1));
  t.mock.timers.tick(30000);
  assert.equal(messages.length, 2);
  update(signal(4));
  update(signal(5));
  settled({ aborted: true }, ctx);
  t.mock.timers.tick(30000);
  assert.equal(messages.length, 3);
  pendingInput = true;
  update(signal(6));
  pendingInput = false;
  ctx.isIdle = () => false;
  update(signal(7));
  settled({ aborted: true }, ctx);
  update(signal(8));
  branch = 'away';
  settled({ aborted: false }, ctx);
  branch = 'home';
  settled({ aborted: false }, ctx);
  assert.equal(messages.length, 3);
  command.resolve({ result: { content: [] }, toolCall: { id: 'bash' } });
});

test('default background Bash through Pi and Codemode', async t => {
  for (const key of ['PI_JOBS', 'PI_BASH_TIMEOUT_SECONDS', 'PI_CHOOSER', 'PI_DEVIN_QUOTA']) {
    const previous = process.env[key];
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  delete process.env.PI_BASH_TIMEOUT_SECONDS;
  const temp = join(homedir(), 'Temp');
  mkdirSync(temp, { recursive: true });
  const agentDir = mkdtempSync(join(temp, 'pi-jobs-'));
  t.after(() => rmSync(agentDir, { recursive: true, force: true }));
  const cwd = join(agentDir, 'work');
  mkdirSync(cwd);
  const settingsManager = sdk.SettingsManager.inMemory({
    defaultTools: ['+codemode'], codemode: { mode: 'only', inlineBudget: 0 },
    retry: { enabled: false }, compaction: { enabled: false },
  });
  const modelRuntime = await sdk.ModelRuntime.create({
    credentials: new ai.InMemoryCredentialStore(), modelsPath: null,
    allowModelNetwork: false, refreshOnCreate: false,
  });
  const mock = ai.fauxProvider({ tokensPerSecond: 1000000 });
  modelRuntime.registerNativeProvider(mock.provider);
  const errors = [], calls = [];
  const permission = Promise.withResolvers();
  const branchResult = Promise.withResolvers();
  const policy = pi => {
    pi.on('tool_call', async e => {
      if (e.toolName !== 'bash') return;
      calls.push(e.input);
      if (e.input.command === 'touch denied') return { block: true, reason: 'Denied by fixture' };
      if (e.input.command === 'touch pending') await permission.promise;
    });
    pi.on('session_tree', async () => {
      // Pi has installed the new leaf, but jobs hasn't handled session_tree yet.
      branchResult.resolve();
      await new Promise(resolve => setImmediate(resolve));
    });
    pi.on('tool_result', async e => {
      if (e.toolName !== 'bash') return;
      if (e.input.command === 'printf secret') return { content: [{ type: 'text', text: 'MASKED' }] };
      if (e.input.command === 'printf hidden') return { structuredContent: { exit_code: 0 } };
      if (e.input.command === 'printf race') await branchResult.promise;
    });
  };
  const resourceLoader = new sdk.DefaultResourceLoader({
    cwd, agentDir, settingsManager, noExtensions: true, noContextFiles: true,
    noSkills: true, noThemes: true, noPromptTemplates: true, systemPrompt: 'Offline test',
    extensionFactories: [sdk.createCodemodeExtension(), sessionBasics, policy, choose, devin, jobs],
  });
  for (const value of ['0', 'true']) {
    process.env.PI_JOBS = value;
    await resourceLoader.reload();
    assert.deepEqual(resourceLoader.getExtensions().errors, []);
    const disabled = resourceLoader.getExtensions().extensions.at(-1);
    assert.equal(disabled.tools.size + disabled.handlers.size + disabled.commands.size, 0);
    assert.equal(disabled.entryRenderers?.size ?? 0, 0);
  }
  delete process.env.PI_JOBS;
  process.env.PI_CHOOSER = '1';
  process.env.PI_DEVIN_QUOTA = '1';
  await resourceLoader.reload();
  const manager = sdk.SessionManager.create(cwd, agentDir);
  const { session } = await sdk.createAgentSession({
    cwd, agentDir, settingsManager, resourceLoader, modelRuntime,
    model: mock.getModel(), sessionManager: manager,
  });
  t.after(async () => {
    permission.resolve();
    branchResult.resolve();
    await session.extensionRunner.emit({ type: 'session_shutdown', reason: 'quit' });
    session.dispose();
  });
  await session.bindExtensions({ onError: e => errors.push(e.error) });
  let sent;
  assert.deepEqual(session.getCallableToolNames().filter(n => n.startsWith('jobs__')).sort(),
    ['jobs__list', 'jobs__read', 'jobs__start', 'jobs__stop']);

  async function run(code) {
    mock.setResponses([
      ai.fauxAssistantMessage(ai.fauxToolCall('codemode', { code }), { stopReason: 'toolUse' }),
      ctx => {
        sent = ai.getCurrentTools(ctx.messages).map(t => t.name);
        return ai.fauxAssistantMessage('done');
      },
    ]);
    const before = mock.state.callCount;
    await session.prompt('test');
    assert.equal(mock.state.callCount, before + 2);
    assert.deepEqual(sent, ['codemode']);
    const row = manager.getBranch().findLast(e => e.message?.role === 'toolResult').message;
    const text = row.content.map(p => p.text).join('');
    assert.equal(row.isError, false, text);
    return JSON.parse(text.split('Output:\n').at(-1));
  }
  const one = (command, timeout) => run(`
    const {id} = await tools.jobs.start(${JSON.stringify({ command, timeout })});
    return await tools.jobs.read({id, waitMs: 4000})`);
  const receipts = sm => sm.getBranch().filter(e => e.customType === 'job-receipt').map(e => e.data);
  const command = async args => {
    let message;
    await session.extensionRunner.getCommand('jobs').handler(args, {
      sessionManager: manager, ui: { notify: text => { message = text; } },
    });
    return message;
  };

  await t.test('the opt-in pilots are callable but cannot prompt or use credentials headlessly', async () => {
    const r = await run(`
      const choice = await tools.choose({ prompt: 'View?', options: ['List', 'Grid'] });
      const quota = await tools.devin.quota({});
      return [choice.status, quota.status]`);
    assert.deepEqual(r, ['unavailable', 'unavailable']);
  });

  await t.test('session-basics controls omitted timeouts; invalid starts never reach Bash', async () => {
    assert.equal((await one('true')).state, 'done');
    assert.equal(calls.at(-1).timeout, 120);
    process.env.PI_BASH_TIMEOUT_SECONDS = '17';
    await one('true');
    await one('true', 3);
    delete process.env.PI_BASH_TIMEOUT_SECONDS;
    assert.deepEqual(calls.slice(-2).map(c => c.timeout), [17, 3]);
    const before = calls.length;
    const rejected = await run(`
      let rejected = 0;
      for (const args of [{command:' '}, {command:'true', timeout:3601}, {command:'true', extra:1},
        {command:'true', wakeOnCompletion:'yes'}, {command:'true', wakeOnEvent:2},
        {command:'true', name:'bad\\nlabel'}, {command:'true', name:'x'.repeat(41)}]) {
        try { await tools.jobs.start(args) } catch { rejected++ }
      }
      return rejected`);
    assert.equal(rejected, 7);
    assert.equal(calls.length, before);
  });

  await t.test('native guards and post-hook results, including redaction and typed errors', async () => {
    const denied = await one('touch denied');
    assert.deepEqual([denied.state, denied.exit_code, denied.output], ['failed', null, 'Denied by fixture']);
    assert.ok(!existsSync(join(cwd, 'denied')));
    assert.equal((await one('printf secret')).output, 'MASKED');
    const hidden = await one('printf hidden');
    assert.deepEqual([hidden.output, hidden.exit_code], ['', 0]);
    const spoof = await one("printf 'Command exited with code 7'");
    assert.deepEqual([spoof.state, spoof.exit_code], ['done', 0]);
    const r = await one("printf '🙂%.0s' {1..5000}; printf ok");
    assert.ok(r.truncated && r.output.isWellFormed() && r.output.length <= 8192 && r.output.endsWith('ok'));
    const timeout = await one('sleep 10', 1);
    assert.deepEqual([timeout.state, timeout.exit_code], ['failed', null]);
    assert.match(timeout.output, /timed out/i);
    assert.equal(calls.at(-1).timeout, 1);
  });

  await t.test('spans turns, does not wake the provider or rewrite native nested calls', async () => {
    const { id } = await run(`return await tools.jobs.start({
      command: 'while [ ! -f release ]; do sleep .02; done; printf finished; exit 7', timeout: 10 })`);
    const snapshot = manager.getBranch().findLast(e => e.message?.nestedCalls).message.nestedCalls;
    const bash = snapshot.calls.find(c => c.name === 'bash');
    assert.equal(bash.status, 'unfinished');
    assert.match(await command(''), new RegExp(id + ' running'));
    const foreground = await run(`
      const p = await tools.jobs.read({id:'${id}', waitMs:5});
      const b = await tools.bash({command:'printf nope; exit 3'});
      return [p.state, p.output, b.output, b.exit_code]`);
    assert.deepEqual(foreground, ['running', '', 'nope', 3]);
    const before = mock.state.callCount;
    writeFileSync(join(cwd, 'release'), '');
    await until(() => receipts(manager).some(r => r.id === id));
    assert.equal(mock.state.callCount, before);
    assert.equal(bash.status, 'unfinished');
    const disk = sdk.SessionManager.open(manager.getSessionFile());
    const receipt = receipts(disk).find(r => r.id === id);
    assert.ok(Number.isInteger(receipt.elapsed_s) && receipt.elapsed_s >= 0);
    assert.deepEqual(receipt, { id, state: 'failed', exit_code: 7, elapsed_s: receipt.elapsed_s, bash: bash.id,
      launch: snapshot.calls.find(c => c.name === 'jobs__start').id });
    assert.ok(!JSON.stringify(disk.buildSessionProjection().messages).includes('job-receipt'));
    assert.match(await command('history'), new RegExp(id + ' failed exit 7'));
    const render = session.extensionRunner.getEntryRenderer('job-receipt');
    const theme = { fg: (_color, text) => text };
    const entry = disk.getBranch().find(e => e.customType === 'job-receipt' && e.data.id === id);
    const row = render(entry, {}, theme);
    assert.equal(row.render(80).join('').trim(), 'Job ' + id + ' failed exit 7 · ' + receipt.elapsed_s + 's');
    assert.equal(render({ ...entry, data: { ...receipt, state: 'invented' } }, {}, theme), undefined);
    const r = await run(`return await tools.jobs.read({id:'${id}'})`);
    assert.deepEqual([r.output, r.exit_code, r.state], ['finished', 7, 'failed']);
  });

  const wakes = () => manager.getBranch().filter(e => e.customType === 'job-wake');
  const launch = (command, opts) => run('return await tools.jobs.start(' + JSON.stringify({ command, ...opts }) + ')');
  const gate = name => 'while [ ! -f ' + name + ' ]; do sleep .02; done; ';
  const release = name => writeFileSync(join(cwd, name), '');
  async function expectWake(name) {
    const before = mock.state.callCount;
    let messages;
    mock.setResponses([ctx => {
      messages = ctx.messages;
      return ai.fauxAssistantMessage('acknowledged');
    }]);
    release(name);
    await until(() => messages !== undefined);
    await session.waitForIdle();
    assert.equal(mock.state.callCount, before + 1);
    const wake = wakes().at(-1);
    assert.ok(JSON.stringify(messages).includes(wake.content));
    return wake;
  }

  await t.test('opt-in wakes a real follow-up exactly once on success or failure, with metadata only', async () => {
    for (const code of [0, 7]) {
      const name = 'finish-' + code;
      const { id } = await launch(gate(name) + 'printf private; exit ' + code, { wakeOnCompletion: true });
      assert.ok(!('wakeOnCompletion' in calls.at(-1)));
      const wake = await expectWake(name);
      assert.match(wake.content, new RegExp(id + (code ? ' failed' : ' done') + ' exit ' + code));
      assert.doesNotMatch(JSON.stringify(wake), /private|printf|finish-/);
      assert.equal(wake.display, false);
      assert.equal(receipts(manager).filter(r => r.id === id).length, 1);
    }
  });

  await t.test('named monitors show progress without exposing output or waking on success', async () => {
    const count = wakes().length;
    const { id } = await launch('echo secret; echo PI_JOB_PROGRESS 150; echo PI_JOB_PROGRESS 64; '
      + 'echo PI_JOB_PROGRESS 2; echo "PI_JOB_PROGRESS 99 secret"; ' + gate('progress') + 'exit 0',
      { name: 'Coverage', trackProgress: true, wakeOnCompletion: 'failure' });
    assert.deepEqual(Object.keys(calls.at(-1)).sort(), ['command', 'timeout']);
    const live = await run(`return await tools.jobs.read({id:'${id}',waitMs:250})`);
    assert.deepEqual([live.name, live.progress, live.output], ['Coverage', 64, '']);
    assert.ok(live.elapsed_s >= 0);
    assert.match(await command(''), /Coverage .* running 64% · \d+s · wake: failure/);
    release('progress');
    await until(() => receipts(manager).some(r => r.id === id));
    assert.match(await command('history'), /Coverage .* done exit 0/);
    assert.equal(wakes().length, count);
    await launch(gate('broken') + 'exit 2', { name: 'Build', wakeOnCompletion: 'failure' });
    assert.match((await expectWake('broken')).content, /Build .* failed exit 2/);
  });

  await t.test('change wake policy by short ID without stopping a job', async () => {
    const count = wakes().length;
    const { id } = await launch(gate('mute') + 'echo PI_JOB_EVENT 1; exit 3',
      { wakeOnCompletion: true, wakeOnEvent: true });
    assert.match(await command('mute ' + id.slice(0, 8)), /muted/);
    release('mute');
    await until(() => receipts(manager).some(r => r.id === id));
    assert.equal(wakes().length, count);
    const quiet = await launch(gate('arm') + 'exit 0', {});
    assert.match(await command('wake ' + quiet.id), /wake on completion/);
    assert.match((await expectWake('arm')).content, new RegExp(quiet.id + ' done'));
  });

  await t.test('jobs finishing during a turn share one follow-up unless read by that turn', async () => {
    const count = wakes().length;
    const opts = { wakeOnCompletion: true };
    const a = await launch(gate('batch') + 'exit 0', opts);
    const b = await launch(gate('batch') + 'exit 2', opts);
    const c = await launch(gate('batch') + 'exit 3', opts);
    const before = mock.state.callCount;
    const code = `
      await tools.bash({command:'touch batch'});
      await tools.jobs.read({id:'${c.id}', waitMs:3000});
      for (let i = 0; i < 30; i++) {
        if (!(await tools.jobs.list()).some(j => j.state === 'running')) return true;
        await tools.bash({command:'sleep .05'});
      }`;
    mock.setResponses([
      ai.fauxAssistantMessage(ai.fauxToolCall('codemode', { code }), { stopReason: 'toolUse' }),
      ai.fauxAssistantMessage('original turn'),
      ai.fauxAssistantMessage('follow-up'),
    ]);
    await session.prompt('release jobs');
    await session.waitForIdle();
    assert.equal(mock.state.callCount, before + 3);
    assert.equal(wakes().length, count + 1);
    const wake = wakes().at(-1);
    assert.match(wake.content, new RegExp(a.id + ' done'));
    assert.match(wake.content, new RegExp(b.id + ' failed'));
    assert.ok(!wake.content.includes(c.id));
  });

  await t.test('a draft or cancellation keeps the receipt without waking or replaying', async () => {
    const count = wakes().length;
    const draft = await launch(gate('draft') + 'exit 0', { wakeOnCompletion: true });
    const runner = session.extensionRunner;
    const before = mock.state.callCount;
    runner.setUIContext({ getEditorText: () => 'typing', setStatus() {} }, 'tui');
    try {
      release('draft');
      await until(() => receipts(manager).some(r => r.id === draft.id));
      assert.equal(mock.state.callCount, before);
    } finally {
      runner.setUIContext(undefined);
    }
    const stopped = await launch('sleep 10', { wakeOnCompletion: true });
    await command('stop ' + stopped.id);
    await until(() => receipts(manager).some(r => r.id === stopped.id));
    assert.equal(wakes().length, count);
  });

  await t.test('event signals wake before exit without streaming raw output or replaying a snapshot', async () => {
    const count = wakes().length;
    const { id } = await launch('echo private; echo "PI_JOB_EVENT 1 extra"; printf "PI_JOB_EVENT 1"; '
      + gate('event') + 'echo; ' + gate('repeat') + 'echo "PI_JOB_EVENT 1"; echo other; '
      + gate('end-event') + 'exit 0', { wakeOnEvent: true });
    assert.ok(!('wakeOnEvent' in calls.at(-1)));
    const wake = await expectWake('event');
    assert.match(wake.content, new RegExp(id + ' signaled'));
    assert.doesNotMatch(JSON.stringify(wake), /private|PI_JOB_EVENT/);
    assert.match(await command(''), new RegExp(id + ' running'));
    release('repeat');
    const r = await run(`return await tools.jobs.read({id:'${id}', waitMs:100})`);
    assert.deepEqual([r.state, r.output], ['running', '']);
    release('end-event');
    await until(() => receipts(manager).some(r => r.id === id));
    assert.equal(wakes().length, count + 1);
  });

  await t.test('completed test jobs render outcome and reason in history and replay, never raw logs', async () => {
    writeFileSync(join(cwd, 'checks.mjs'), [
      "import test from 'node:test'",
      "test('passes', () => {})",
      "test('private PDF check', t => t.skip('Poppler unavailable'))",
    ].join('\n'));
    for (const reporter of ['spec', 'tap']) {
      const r = await one('unset NODE_TEST_CONTEXT; node --test --test-reporter=' + reporter + ' checks.mjs');
      assert.equal(r.state, 'done');
      assert.equal(r.tests?.skip, 'poppler', r.output);
      const summary = '1 passed, 0 failed. One PDF test skipped: Poppler was missing.';
      assert.ok((await command('history')).includes(summary));
      const entry = manager.getBranch().find(e => e.customType === 'job-receipt' && e.data.id === r.id);
      assert.doesNotMatch(JSON.stringify(entry.data), /private|checks.mjs/);
      const render = session.extensionRunner.getEntryRenderer('job-receipt');
      const theme = { fg: (_, text) => text };
      assert.ok(render(entry, {}, theme).render(120).join('').includes(summary));
      const bad = { ...entry.data, tests: { ...entry.data.tests, skip: '\x1b[2Jprivate' } };
      assert.equal(render({ ...entry, data: bad }, {}, theme), undefined);
    }
    writeFileSync(join(cwd, 'checks.mjs'), [
      "import test from 'node:test'",
      "import assert from 'node:assert/strict'",
      "test('private', () => assert.fail('private'))",
    ].join('\n'));
    const r = await one('unset NODE_TEST_CONTEXT; node --test --test-reporter=spec checks.mjs');
    assert.equal(r.state, 'failed');
    assert.equal(r.tests?.failure, 'assertion', r.output);
    assert.match(await command('history'), /0 passed, 1 failed: assertion failed/);
  });

  await t.test('bounded concurrency, idempotent stop and retention', async () => {
    const r = await run(`
      for (let i=0; i<4; i++) await tools.jobs.start({command:'sleep 10'});
      let error;
      try { await tools.jobs.start({command:'true'}) } catch(e) { error = e.message }
      const live = (await tools.jobs.list()).filter(j => j.state === 'running');
      const states = [];
      for (const {id} of [...live, live[0]]) states.push((await tools.jobs.stop({id})).state);
      const oldest = (await tools.jobs.list())[0].id;
      for (let i=0; i<8; i++) {
        const {id} = await tools.jobs.start({command:'true'});
        await tools.jobs.read({id, waitMs:2000});
      }
      const all = await tools.jobs.list();
      return [error, states, all.length, all.some(j => j.id === oldest)]`);
    assert.match(r[0], /Four jobs/);
    assert.deepEqual(r.slice(1), [Array(5).fill('cancelled'), 16, false]);
    const { id } = await run("return await tools.jobs.start({command:'sleep 10'})");
    await command('stop ' + id);
    await until(() => receipts(manager).some(r => r.id === id && r.state === 'cancelled'));
    const history = await command('history');
    assert.equal(history.split('\n').length, 16);
    manager.appendCustomEntry('job-receipt', { id, state: 'not a status', exit_code: 0 });
    assert.equal(await command('history'), history);
  });

  await t.test('tree detaches handles, cancels the process and suppresses sibling receipts', async () => {
    const base = manager.getLeafId();
    const { id } = await one('printf private');
    const racing = await launch('printf race', { wakeOnCompletion: true });
    const running = await run(`return await tools.jobs.start({command:'echo $$ > pid; exec sleep 10'})`);
    const pidFile = join(cwd, 'pid');
    await until(() => existsSync(pidFile) && Number(readFileSync(pidFile)) > 1);
    const pid = Number(readFileSync(pidFile));
    process.kill(pid, 0);
    assert.equal((await session.navigateTree(base, { summarize: false })).cancelled, false);
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
    const r = await run(`try { return await tools.jobs.read({id:'${id}'}) }
      catch { return await tools.jobs.list() }`);
    assert.deepEqual(r, []);
    assert.doesNotMatch(await command('history'), new RegExp([id, running.id, racing.id].join('|')));
  });

  await t.test('reload bounds blocked permission checks, cancels once and recovers metadata only', { timeout: 8000 }, async () => {
    const { id } = await launch('touch pending', { wakeOnCompletion: true });
    assert.equal(calls.at(-1).command, 'touch pending');
    const oldRunner = session.extensionRunner;
    const reload = session.reload();
    await until(() => receipts(manager).some(r => r.id === id));
    const late = await oldRunner.createToolContext('late').executeTool('jobs__start', { command: 'touch late' });
    assert.equal(late.isError, true);
    assert.match(late.result.content[0].text, /shutting down/);
    await reload;
    permission.resolve();
    assert.deepEqual(await run('return await tools.jobs.list()'), []);
    assert.ok(!existsSync(join(cwd, 'pending')));
    const disk = sdk.SessionManager.open(manager.getSessionFile());
    const rows = receipts(disk).filter(r => r.id === id);
    assert.equal(rows.length, 1);
    assert.ok(rows[0].bash && rows[0].launch);
    assert.match(await command('history'), new RegExp(id + ' cancelled'));
    assert.doesNotMatch(JSON.stringify(receipts(disk)), /command|output|secret|private|pending/);
  });
  assert.deepEqual(errors, []);
});
