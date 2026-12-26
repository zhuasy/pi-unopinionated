import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync,
  rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

const root = resolve(import.meta.dirname, '..');
const read = (path) => readFileSync(path, 'utf8');

function fixture(t) {
  const parent = join(homedir(), 'Temp');
  mkdirSync(parent, { recursive: true });
  const home = mkdtempSync(join(parent, 'pi setup-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const bin = join(home, 'bin');
  const profile = join(home, 'test profile');
  const settings = join(profile, 'settings.json');
  const log = join(home, 'calls');
  mkdirSync(bin);
  writeFileSync(log, '');
  symlinkSync(process.execPath, join(bin, 'node'));
  function stub(name, script) {
    writeFileSync(join(bin, name), '#!/bin/bash\n' + script + '\n', { mode: 0o755 });
  }
  stub('npm', `if [[ $1 == prefix ]]; then echo "$HOME"; exit; fi
    echo "npm $*" >> "$HOME/calls"`);
  stub('pi', 'echo 1.12.0');
  stub('rex', `echo "rex $*" >> "$HOME/calls"; echo 'pi (built in)'`);
  const runFrom = (checkout, ...args) => {
    const result = spawnSync('/bin/bash', [join(checkout, 'install.sh'), ...args], {
      cwd: home,
      env: {
        HOME: home, PATH: bin + ':/usr/bin:/bin', PI_CODING_AGENT_DIR: profile,
      },
      encoding: 'utf8',
    });
    return { status: result.status, output: result.stdout + result.stderr };
  };
  const run = (...args) => runFrom(root, ...args);
  return { home, profile, settings, stub, run, runFrom, calls: () => read(log) };
}

test('preview and usage do not install anything or create a profile', (t) => {
  const { run, profile, calls, stub } = fixture(t);
  for (const command of ['pi', 'agent-browser', 'rex']) stub(command, 'echo invoked >> "$HOME/calls"; exit 42');
  assert.match(run('--help').output, /--dry-run/);
  assert.equal(run('--typo').status, 2);
  const preview = run('--dry-run');
  assert.equal(preview.status, 0, preview.output);
  assert.doesNotMatch(preview.output, /\x1b/);
  assert.match(preview.output, /Would create settings.json/);
  assert.match(preview.output, /Would link SYSTEM.md/);
  assert.match(preview.output, /Would install locked dependencies/);
  assert.doesNotMatch(preview.output, /Would link (extensions|themes)/);
  assert.equal(existsSync(profile), false);
  assert.match(preview.output, /Would use Pi at /);
  assert.doesNotMatch(preview.output, /browser|chrome/i);
  assert.equal(calls(), '');
});

test('terminal setup animates real phases, respects plain mode and propagates errors', t => {
  if (!['darwin', 'linux'].includes(process.platform)) return t.skip('Unix PTY');
  const { home, profile, stub } = fixture(t);
  function tty(env = {}, flags = '--dry-run') {
    return spawnSync('python3', ['-c', `import os, pty, sys
def run():
    os.environ["PATH"] = os.environ["HOME"] + "/bin:/usr/bin:/bin"
    return pty.spawn(["/bin/bash", "-c", 'stty rows 24 cols 80; exec /bin/bash "$@"', "sh", *sys.argv[1:]])
sys.exit(os.WEXITSTATUS(run()))
`, join(root, 'install.sh'), ...(flags ? [flags] : [])], {
      cwd: home, encoding: 'utf8', timeout: 10000,
      env: { HOME: home, PATH: process.env.PATH, TERM: 'xterm-256color', PI_CODING_AGENT_DIR: profile, ...env },
    });
  }
  const preview = tty();
  if (preview.error?.code === 'ENOENT') return t.skip('python3 unavailable');
  assert.equal(preview.status, 0, preview.stderr);
  assert.match(preview.stdout, /\x1b\[38;5;.*▀/);
  assert.match(preview.stdout, /No changes made\./);
  assert.match(preview.stdout, /link SYSTEM\.md/);
  for (const env of [{ NO_COLOR: '1' }, { CI: '1' }, { TERM: 'dumb' }]) {
    const plain = tty(env);
    assert.equal(plain.status, 0);
    assert.doesNotMatch(plain.stdout, /\x1b/);
    assert.match(plain.stdout, /Preview complete/);
  }
  assert.equal(existsSync(profile), false);
  stub('npm', 'if [[ $1 == prefix ]]; then echo "$HOME"; else echo offline >&2; exit 17; fi');
  const failed = tty({}, '');
  assert.equal(failed.status, 17, failed.stdout);
  assert.match(failed.stdout, /offline/);
  assert.match(failed.stdout, /stopped at: 2\/3/);
  assert.doesNotMatch(failed.stdout, /Pi is ready/);
  assert.equal(existsSync(profile), false);
});

test('minimal installs preserve local choices, back up once and handle paths with spaces', (t) => {
  const { run, profile, settings, calls } = fixture(t);
  mkdirSync(profile);
  const original = JSON.stringify({ defaultProvider: 'custom', defaultModel: 'mine', packages: ['npm:extra'] });
  writeFileSync(settings, original);
  writeFileSync(join(profile, 'SYSTEM.md'), 'mine');
  const first = run('--minimal');
  assert.equal(first.status, 0, first.output);
  assert.match(first.output, /custom\/mine/);
  assert.match(first.output, /PI_CODING_AGENT_DIR=/);
  assert.equal(read(join(profile, 'SYSTEM.md')), 'mine');
  assert.deepEqual(JSON.parse(read(settings)).packages, ['npm:extra', relative(profile, root)]);
  for (const path of ['extensions', 'themes']) assert.ok(!existsSync(join(profile, path)));
  assert.equal(calls().trim().split('\n').length, 1);
  assert.ok(calls().startsWith('npm ci --prefix ' + root + ' '));
  const second = run('--minimal');
  assert.equal(second.status, 0, second.output);
  assert.match(second.output, /Settings already up to date/);
  const backups = join(profile, 'backups');
  const names = readdirSync(backups);
  assert.equal(names.length, 1);
  assert.equal(read(join(backups, names[0])), original);
  assert.doesNotMatch(calls(), /browser|rex |npm install/);
});

test('upgrade repairs links from the old layout, but never takes over a custom prompt', (t) => {
  const { run, profile, home } = fixture(t);
  const links = {
    'SYSTEM.md': 'profile/SYSTEM.md',
    'extensions/compact-ui.ts': 'packages/src/ui/compact-ui.ts',
    'themes/clean-dark.json': 'profile/themes/clean-dark.json',
  };
  mkdirSync(join(profile, 'extensions'), { recursive: true });
  mkdirSync(join(profile, 'themes'));
  for (const dest of Object.keys(links)) symlinkSync(join(root, dest), join(profile, dest));
  const preview = run('--minimal', '--dry-run');
  assert.equal(preview.status, 0, preview.output);
  assert.match(preview.output, /Would link SYSTEM.md/);
  assert.match(preview.output, /Would remove obsolete link extensions\/compact-ui.ts/);
  for (const dest of Object.keys(links)) {
    assert.equal(readlinkSync(join(profile, dest)), join(root, dest));
  }
  const upgrade = run('--minimal');
  assert.equal(upgrade.status, 0, upgrade.output);
  for (const dest of Object.keys(links).slice(1))
    assert.throws(() => readlinkSync(join(profile, dest)), { code: 'ENOENT' });
  assert.equal(realpathSync(join(profile, 'SYSTEM.md')), join(root, 'profile/SYSTEM.md'));

  const prompt = join(profile, 'SYSTEM.md');
  rmSync(prompt);
  const custom = join(home, 'custom.md');
  symlinkSync(custom, prompt);
  const again = run('--minimal');
  assert.equal(again.status, 0, again.output);
  assert.equal(readlinkSync(prompt), custom);
});

test('legacy web installs still load their local provider when npm left the old folder behind', (t) => {
  const { home, runFrom, profile } = fixture(t);
  const checkout = join(home, 'checkout');
  for (const file of [
    'install.sh', 'scripts/install-profile.mjs', 'scripts/install-packages.mjs',
    'profile/defaults.json', 'profile/mcp.json',
    'packages/tools/web/internal/index.ts',
  ]) {
    mkdirSync(dirname(join(checkout, file)), { recursive: true });
    copyFileSync(join(root, file), join(checkout, file));
  }
  const old = join(checkout, 'packages/pi-web');
  const local = join(profile, 'extensions/codex-web');
  mkdirSync(join(old, 'node_modules'), { recursive: true });
  mkdirSync(local, { recursive: true });
  writeFileSync(join(local, 'index.ts'), 'my local provider');
  symlinkSync(old, join(local, 'shared'));
  const upgraded = runFrom(checkout, '--minimal');
  assert.equal(upgraded.status, 0, upgraded.output);
  assert.equal(read(join(local, 'index.ts')), 'my local provider');
  assert.equal(realpathSync(join(local, 'shared/index.ts')), join(checkout, 'packages/tools/web/internal/index.ts'));
  assert.ok(existsSync(join(old, 'node_modules')));
  assert.deepEqual(JSON.parse(read(join(profile, 'settings.json'))).packages, [{
    source: relative(profile, checkout), extensions: ['!packages/tools/web/internal/register.ts'],
  }]);
  assert.match(runFrom(checkout, '--minimal').output, /Settings already up to date/);
});

test('local reinstall fills only absent defaults and reports the values it persists', (t) => {
  const { profile, settings, run } = fixture(t);
  assert.equal(run('--minimal').status, 0);
  const changed = JSON.parse(read(settings));
  delete changed.defaultModel;
  delete changed.defaultThinkingLevel;
  changed.defaultProvider = 'custom';
  changed.quietStartup = false;
  changed.compaction = { enabled: false };
  const original = JSON.stringify(changed);
  writeFileSync(settings, original);
  const preview = run('--minimal', '--dry-run');
  assert.match(preview.output, /Would back up and update settings/);
  assert.equal(read(settings), original);
  assert.equal(existsSync(join(profile, 'backups')), false);

  const result = run('--minimal');
  assert.equal(result.status, 0, result.output);
  const persisted = JSON.parse(read(settings));
  assert.deepEqual(persisted, { ...JSON.parse(read(join(root, 'profile/defaults.json'))), ...changed });
  assert.ok(result.output.includes('Default model: custom/' + persisted.defaultModel));
  assert.match(run('--minimal').output, /Settings already up to date/);
  assert.equal(readdirSync(join(profile, 'backups')).length, 1);

  writeFileSync(settings, JSON.stringify({ ...persisted, defaultModel: null }));
  assert.match(run('--minimal').output, /Default model: custom\/\(unset\)/);
  assert.equal(JSON.parse(read(settings)).defaultModel, null);
});

const legacy = ['+context__stats', '+context__inspect', '+context__read', '+context__edit'];

test('a tool selection and unrelated packages alone are not an old profile', (t) => {
  const { profile, settings, run } = fixture(t);
  mkdirSync(profile);
  const packages = ['../other/packages', 'git:github.com/other/pi-morph', 'git:github.com/zhuasy/pi-unopinionated-fork@main'];
  const defaultTools = ['+codemode', ...legacy];
  writeFileSync(settings, JSON.stringify({ packages, defaultTools }));
  const result = run('--minimal');
  assert.equal(result.status, 0, result.output);
  const installed = JSON.parse(read(settings));
  assert.deepEqual(installed.defaultTools, defaultTools);
  assert.deepEqual(installed.packages.slice(0, -1), packages);
});

test('pre-marker local registration migrates stock unpinned providers without requiring old tool defaults', (t) => {
  const { profile, settings, run } = fixture(t);
  mkdirSync(profile);
  const local = relative(profile, join(root, 'packages'));
  const packages = ['git:github.com/abhi-reducto/pi-morph.git', local, { source: 'git:github.com/zhuasy/pi-better-devin-auth' }];
  writeFileSync(settings, JSON.stringify({ packages, defaultTools: ['-codemode'] }));
  const result = run('--minimal');
  assert.equal(result.status, 0, result.output);
  const installed = JSON.parse(read(settings));
  assert.deepEqual(installed.packages, [relative(profile, root)]);
  assert.deepEqual(installed.defaultTools, ['-codemode']);
});

test('legacy defaults migrate once; reinstalling does not undo later selections', (t) => {
  const { profile, settings, run } = fixture(t);
  mkdirSync(profile);
  const provider = 'git:github.com/zhuasy/pi-better-devin-auth';
  const independent = 'npm:pi-ask-user';
  writeFileSync(settings, JSON.stringify({
    packages: [provider, independent], defaultTools: ['+codemode', ...legacy, '-write'],
  }));
  const first = run('--minimal');
  assert.equal(first.status, 0, first.output);
  const installed = JSON.parse(read(settings));
  assert.deepEqual(installed.defaultTools, ['+codemode', '-write']);
  assert.ok(!installed.packages.includes(provider));
  assert.ok(installed.packages.includes(independent));

  installed.packages.push(provider);
  installed.defaultTools.push(...legacy);
  writeFileSync(settings, JSON.stringify(installed));
  const again = run('--minimal');
  assert.equal(again.status, 0, again.output);
  assert.deepEqual(JSON.parse(read(settings)), installed);
});

test('relocation requires a stale checkout and preserves source options and user overrides', (t) => {
  const { home, profile, settings, run, runFrom } = fixture(t);
  const old = join(home, 'original checkout');
  const marker = join(profile, '.pi-unopinionated.json');
  const prompt = join(profile, 'SYSTEM.md');
  for (const file of [
    'install.sh', 'scripts/install-profile.mjs', 'scripts/install-packages.mjs',
    'profile/defaults.json', 'profile/mcp.json', 'profile/SYSTEM.md', 'package.json',
  ]) {
    mkdirSync(dirname(join(old, file)), { recursive: true });
    copyFileSync(join(root, file), join(old, file));
  }
  const first = runFrom(old, '--minimal');
  assert.equal(first.status, 0, first.output);
  const before = read(marker);
  const original = JSON.parse(read(settings));
  const options = { extensions: ['!./disabled.ts'], skills: [] };
  const unrelated = { source: '../other/packages', extensions: [] };
  const current = relative(profile, root);
  original.packages = [unrelated, { source: original.packages[0], ...options }, current, 'npm:extra'];
  original.defaultTools = ['+context__stats', '-codemode'];
  const customized = JSON.stringify(original);
  writeFileSync(settings, customized);
  writeFileSync(join(profile, 'mcp.json'), '{}');
  rmSync(prompt);
  symlinkSync('custom.md', prompt);
  const conflict = run('--minimal');
  assert.notEqual(conflict.status, 0);
  assert.equal(read(settings), customized);
  assert.equal(read(marker), before);
  assert.ok(!existsSync(join(profile, 'themes')));

  rmSync(old, { recursive: true });
  const preview = run('--minimal', '--dry-run');
  assert.equal(preview.status, 0, preview.output);
  assert.match(preview.output, /Would back up and update settings/);
  assert.equal(read(settings), customized);
  assert.equal(read(marker), before);
  assert.equal(readlinkSync(prompt), 'custom.md');
  const moved = run('--minimal');
  assert.equal(moved.status, 0, moved.output);
  assert.equal(JSON.parse(read(marker)).checkout, root);
  assert.equal(readlinkSync(prompt), 'custom.md');
  assert.equal(read(join(profile, 'mcp.json')), '{}');
  for (const path of ['extensions', 'themes']) assert.ok(!existsSync(join(profile, path)));
  const updated = JSON.parse(read(settings));
  assert.deepEqual(updated.packages, [unrelated, { source: current, ...options }, 'npm:extra']);
  assert.deepEqual(updated.defaultTools, original.defaultTools);
  assert.match(run('--minimal').output, /Settings already up to date/);
  assert.equal(readdirSync(join(profile, 'backups')).length, 1);
});

test('pre-marker relocation requires corroborating links, not just file contents or package names', (t) => {
  const { home, profile, settings, run } = fixture(t);
  mkdirSync(join(profile, 'themes'), { recursive: true });
  const custom = join(home, 'custom.json');
  const theme = join(profile, 'themes/clean-dark.json');
  copyFileSync(join(root, 'profile/themes/clean-dark.json'), custom);
  symlinkSync(custom, theme);
  symlinkSync('../gone/SYSTEM.md', join(profile, 'SYSTEM.md'));
  writeFileSync(settings, JSON.stringify({ packages: ['../gone/packages', '../unrelated/packages'] }));
  const result = run('--minimal');
  assert.equal(result.status, 0, result.output);
  assert.equal(readlinkSync(theme), custom);
  assert.equal(realpathSync(join(profile, 'SYSTEM.md')), join(root, 'profile/SYSTEM.md'));
  assert.deepEqual(JSON.parse(read(settings)).packages, [
    relative(profile, root), '../unrelated/packages',
  ]);
});

test('preflight stops before installing dependencies or touching conflicting files', (t) => {
  const { run, profile, settings, calls } = fixture(t);
  mkdirSync(profile);
  writeFileSync(settings, '{ invalid');
  const invalid = run();
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.output, /Invalid JSON/);
  assert.equal(read(settings), '{ invalid');
  rmSync(settings);
  symlinkSync('missing', settings);
  assert.notEqual(run().status, 0);
  rmSync(settings);
  mkdirSync(join(profile, 'extensions'));
  const web = join(profile, 'extensions/pi-web.ts');
  writeFileSync(web, 'mine');
  const conflict = run();
  assert.notEqual(conflict.status, 0);
  assert.match(conflict.output, /Not replacing existing file/);
  assert.equal(read(web), 'mine');
  assert.equal(existsSync(settings), false);
  assert.equal(calls(), '');
});

test('setup never installs or configures browsers or Rex, including with old flags', (t) => {
  const { run, home, calls, stub } = fixture(t);
  for (const tool of ['rex', 'agent-browser']) stub(tool, 'echo invoked >> "$HOME/calls"; exit 42');
  const fresh = run();
  assert.equal(fresh.status, 0, fresh.output);
  assert.doesNotMatch(calls(), /npm install|invoked/);
  for (const path of ['.agent-browser/config.json', '.config/rex/init.lua']) {
    const dest = join(home, path);
    assert.ok(!existsSync(dest));
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, 'custom');
    const result = run('--minimal', '--skip-browser', '--skip-rex');
    assert.equal(result.status, 0, result.output);
    assert.equal(read(dest), 'custom');
  }
  assert.doesNotMatch(calls(), /npm install|invoked/);
});

test('an existing native local install gets the profile, not a second package', t => {
  const { profile, run, settings } = fixture(t);
  mkdirSync(profile);
  const local = relative(profile, root);
  writeFileSync(settings, JSON.stringify({ packages: [local] }));
  const result = run();
  assert.equal(result.status, 0, result.output);
  assert.deepEqual(JSON.parse(read(settings)).packages, [local]);
  assert.equal(realpathSync(join(profile, 'SYSTEM.md')), join(root, 'profile/SYSTEM.md'));
});

test('a native package alone does not authorize removing an independent provider', t => {
  const { profile, run, settings, calls } = fixture(t);
  mkdirSync(profile);
  const original = JSON.stringify({ packages: [relative(profile, root), 'git:github.com/zhuasy/pi-morph'] });
  writeFileSync(settings, original);
  assert.match(run().output, /Independent provider/);
  assert.equal(read(settings), original);
  assert.equal(calls(), '');
});

test('migration stops before unlinking anything through a shared extensions directory', t => {
  const { home, profile, run, settings, calls } = fixture(t);
  const shared = join(home, 'shared');
  mkdirSync(shared);
  mkdirSync(profile);
  symlinkSync(shared, join(profile, 'extensions'));
  const entry = join(root, 'packages/tools/web/internal/register.ts');
  symlinkSync(entry, join(shared, 'pi-web.ts'));
  const result = run();
  assert.notEqual(result.status, 0);
  assert.match(result.output, /linked profile directory/);
  assert.equal(readlinkSync(join(shared, 'pi-web.ts')), entry);
  assert.equal(existsSync(settings), false);
  assert.equal(calls(), '');
});

test('unrecognized custom web directories are never rewritten', t => {
  const { profile, run, settings, calls } = fixture(t);
  const local = join(profile, 'extensions/codex-web');
  mkdirSync(local, { recursive: true });
  symlinkSync('unrelated', join(local, 'shared'));
  const result = run();
  assert.notEqual(result.status, 0);
  assert.match(result.output, /codex-web is unmanaged/);
  assert.equal(readlinkSync(join(local, 'shared')), 'unrelated');
  assert.equal(existsSync(settings), false);
  assert.equal(calls(), '');
});

test('filtered legacy registrations require manual review before rebasing paths', t => {
  const { profile, run, settings, calls } = fixture(t);
  mkdirSync(profile);
  const original = JSON.stringify({ packages: [{
    source: relative(profile, join(root, 'packages')), extensions: ['!src/core/fast.ts'],
  }] });
  writeFileSync(settings, original);
  const result = run();
  assert.notEqual(result.status, 0);
  assert.match(result.output, /filtered legacy/);
  assert.equal(read(settings), original);
  assert.equal(calls(), '');
});

test('a required dependency failure names the phase and never reports success', (t) => {
  const { run, settings, stub } = fixture(t);
  stub('npm', 'if [[ $1 == prefix ]]; then echo "$HOME"; else exit 1; fi');
  const result = run();
  assert.notEqual(result.status, 0);
  assert.match(result.output, /stopped at: 2\/3/);
  assert.doesNotMatch(result.output, /Pi is ready/);
  assert.equal(existsSync(settings), false);
});

const gitPackage = 'git:github.com/zhuasy/pi-unopinionated';

function bootstrap({ home, profile }, ...args) {
  const result = spawnSync('/bin/sh', ['-s', '--', ...args], {
    input: read(join(root, 'bootstrap.sh')), cwd: home, encoding: 'utf8',
    env: { HOME: home, PATH: join(home, 'bin') + ':/usr/bin:/bin', PI_CODING_AGENT_DIR: profile },
  });
  return { status: result.status, output: result.stdout + result.stderr };
}

test('Git aliases, pins, filters and independent providers stop before any profile changes', (t) => {
  const f = fixture(t);
  mkdirSync(f.profile);
  f.stub('pi', 'echo pi >> "$HOME/calls"; exit 42');
  const morph = 'git:github.com/abhi-reducto/pi-morph';
  for (const entry of [
    gitPackage + '@v1',
    { source: gitPackage + '.git@refs/heads/stable' },
    gitPackage + '.git',
    'https://github.com/Zhuasy/Pi-Unopinionated.git/',
    'git:git@github.com:zhuasy/pi-unopinionated.git@stable',
    'ssh://git@github.com/zhuasy/pi-unopinionated#v1',
    'git:zhuasy/pi-unopinionated',
    { source: gitPackage, extensions: [] },
    morph,
    { source: morph + '.git@v1', extensions: ['!disabled.ts'] },
    'git:github.com/zhuasy/pi-morph@branch/name',
    { source: 'git:github.com/zhuasy/pi-better-devin-auth', skills: [] },
  ]) {
    const original = JSON.stringify({ packages: [entry] });
    writeFileSync(f.settings, original);
    for (const run of [() => f.run('--dry-run'), () => f.run(), () => bootstrap(f)]) {
      const result = run();
      assert.notEqual(result.status, 0, original);
      assert.match(result.output, /installed|registration|provider/i, result.output);
      assert.equal(read(f.settings), original);
      assert.deepEqual(readdirSync(f.profile), ['settings.json']);
      assert.equal(f.calls(), '');
    }
  }
});

test('setup refuses filtered native registrations and bootstrap rejects local checkouts', (t) => {
  const f = fixture(t);
  mkdirSync(f.profile);
  f.stub('pi', 'echo invoked >> "$HOME/calls"; exit 42');
  symlinkSync(root, join(f.home, 'my checkout'));
  for (const source of [relative(f.profile, root), '~/my checkout', pathToFileURL(root).href]) {
    const original = JSON.stringify({ packages: [{ source, extensions: [] }] });
    writeFileSync(f.settings, original);
    for (const result of [f.run('--dry-run'), f.run('--minimal'), bootstrap(f)]) {
      assert.notEqual(result.status, 0);
      assert.match(result.output, /Local pi-unopinionated package already registered/);
      assert.equal(read(f.settings), original);
      assert.deepEqual(readdirSync(f.profile), ['settings.json']);
      assert.equal(f.calls(), '');
    }
  }
});

test('even a legacy profile cannot authorize discarding a provider pin or filters', (t) => {
  const { profile, settings, run, calls } = fixture(t);
  mkdirSync(profile);
  const provider = 'git:github.com/zhuasy/pi-morph';
  for (const entry of [provider + '@v1', { source: provider, extensions: [] }]) {
    const original = JSON.stringify({ packages: [entry], defaultTools: legacy });
    writeFileSync(settings, original);
    assert.notEqual(run('--minimal').status, 0);
    assert.equal(read(settings), original);
    assert.deepEqual(readdirSync(profile), ['settings.json']);
  }
  assert.equal(calls(), '');
});

test('canonical registration does not mask a second pinned registration', (t) => {
  const f = fixture(t);
  mkdirSync(f.profile);
  f.stub('pi', 'echo pi >> "$HOME/calls"');
  const original = JSON.stringify({ packages: [gitPackage, 'git:https://github.com/zhuasy/pi-unopinionated.git@v2'] });
  writeFileSync(f.settings, original);
  for (const result of [bootstrap(f), f.run('--managed', '--dry-run'), f.run('--managed')]) {
    assert.notEqual(result.status, 0);
    assert.match(result.output, /pinned/);
    assert.equal(read(f.settings), original);
    assert.deepEqual(readdirSync(f.profile), ['settings.json']);
  }
  assert.equal(f.calls(), '');
});

test('piped setup registers one Pi package, backs up original settings and avoids duplicate extensions', (t) => {
  const f = fixture(t);
  const { profile, settings, stub, calls } = f;
  mkdirSync(profile);
  const original = JSON.stringify({ theme: 'light', packages: ['npm:extra'], defaultModel: 'mine' });
  writeFileSync(settings, original);
  writeFileSync(join(profile, 'SYSTEM.md'), 'my prompt');
  stub('curl', 'echo curl >> "$HOME/calls"; exit 1');
  stub('git', `if [[ $3 == config ]]; then echo https://github.com/zhuasy/pi-unopinionated; fi`);
  stub('pi', `if [[ $1 == --version ]]; then echo 1.12.0; exit; fi
    echo "pi $*" >> "$HOME/calls"
    set -e
    dir="$PI_CODING_AGENT_DIR/git/github.com/zhuasy/pi-unopinionated"
    mkdir -p "$dir/.git"
    cp -R "${root}/scripts" "${root}/profile" "${root}/install.sh" "$dir/"
    node -e '
      const fs = require("node:fs"), path = process.env.PI_CODING_AGENT_DIR + "/settings.json";
      const settings = JSON.parse(fs.readFileSync(path));
      if (!settings.packages.includes(process.argv[1])) settings.packages.push(process.argv[1]);
      fs.writeFileSync(path, JSON.stringify(settings));
    ' "$2"`);
  const first = bootstrap(f, '--minimal');
  assert.equal(first.status, 0, first.output);
  assert.equal(calls(), 'pi install ' + gitPackage + ' --no-approve\n');
  const installed = JSON.parse(read(settings));
  assert.deepEqual(installed.packages, ['npm:extra', gitPackage]);
  assert.equal(installed.defaultModel, 'mine');
  assert.equal(installed.theme, 'light');
  assert.equal(installed.codemode.mode, 'only');
  assert.equal(read(join(profile, 'SYSTEM.md')), 'my prompt');
  assert.ok(existsSync(join(profile, 'mcp.json')));
  for (const path of ['themes', 'extensions']) assert.equal(existsSync(join(profile, path)), false);
  const backups = join(profile, 'backups');
  const files = readdirSync(backups);
  assert.ok(files.some(file => read(join(backups, file)) === original));
  const second = bootstrap(f, '--minimal');
  assert.equal(second.status, 0, second.output);
  assert.deepEqual(readdirSync(backups), files);
  assert.deepEqual(JSON.parse(read(settings)), installed);
  assert.notEqual(f.run('--minimal').status, 0);
});

test('bootstrap refuses unknown flags, invalid settings, pinned revisions and local profiles before registration', (t) => {
  const f = fixture(t);
  f.stub('pi', 'echo pi >> "$HOME/calls"');
  assert.notEqual(bootstrap(f, '--oops').status, 0);
  assert.equal(existsSync(f.profile), false);
  mkdirSync(f.profile);
  for (const value of ['{', JSON.stringify({ packages: [gitPackage + '@v1'] })]) {
    writeFileSync(f.settings, value);
    assert.notEqual(bootstrap(f).status, 0);
    assert.equal(read(f.settings), value);
  }
  writeFileSync(f.settings, '{}');
  mkdirSync(join(f.profile, 'extensions'));
  symlinkSync('old-checkout', join(f.profile, 'extensions/pi-web.ts'));
  assert.notEqual(bootstrap(f).status, 0);
  assert.equal(f.calls(), '');
});

test('failed native install never starts profile setup', (t) => {
  const f = fixture(t);
  f.stub('pi', 'exit 42');
  assert.equal(bootstrap(f, '--minimal').status, 42);
  assert.equal(existsSync(f.profile), false);
});
