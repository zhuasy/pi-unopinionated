// Interactive view only. Bash still owns setup, preflight, plain output and exit status.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { stripVTControlCharacters } from 'node:util';

const [script, ...args] = process.argv.slice(2);
const preview = args.includes('--dry-run');
const out = process.stdout;
const start = Date.now();
const esc = '\x1b[';
const reset = esc + '0m';
const ink = (color, text) => esc + '38;5;' + color + 'm' + text + reset;
const mint = 121, sky = 81, gold = 222, gray = 246, red = 210;
const bright = s => esc + '1m' + s + reset;

// Two pixels per cell. The river flows while the installer is doing real work.
const island = `         gggg
       ggllgggg
      gllyllllggg
 *   ggllglllgggg    *
     Gggggggddddd         *
     Gdggggdddddd
     GGGdddGdGGG
          tt      yy   oWo
          tt ggllllyggooaogg
      gg lttllgggcccwwggalgllg
    glllyltggggllbcwcclggggglllg
  ggMMMMMMMMMMgggbccwwllyygllggggg
  lMSSSSSSSSSSMllgbccclgggggggggdd
  gMSNNNNNNNNSMglggbwcgggggggddddd
  gMSNNxNNNNNSMlggwwccclggddddddPP
  dMSNNNxNNNNSMggwccwwccgdddPPPPPP
  dMSNNxNxxxNSMglwwcwbccdgPPPPPppP
  PMSNNNNNNNNSMggbcwwcccdPPPppppPP
  pMSSSSSSSSSSMddbcwwbccpPPppPpp
    MMMMMMMMMMpppbcwwbccppPPpp
      pPPpppppppPbcwwbccpPPp
        ppPppppppbcwwbccpp
          ppppppPbcwwbcc
                pbcwwbcc
                  bwwbc
                   wb`.split('\n');
const palette = { g: 35, l: 77, y: 155, d: 29, G: 23, t: 130, o: 214, W: 230, a: 94,
  M: 103, S: 60, N: 17, x: mint, p: 236, P: 60, b: 26, c: 39, w: 45 };
function pixel(x, y, tick) {
  const k = island[y]?.[x];
  if (k === '*') return (x + tick) % 9 < 3 ? gold : 60;
  if (k === 'w' && (y - tick + x * 2) % 7 === 0) return 159;
  return palette[k];
}
function scene(y, tick) {
  let row = '';
  for (let x = 0; x < 34; x++) {
    const top = pixel(x, y, tick), bottom = pixel(x, y + 1, tick);
    if (!top && !bottom) row += ' ';
    else if (!top || !bottom) row += ink(top || bottom, top ? '▀' : '▄');
    else row += top === bottom ? ink(top, '█') : ink(top, esc + '48;5;' + bottom + 'm▀');
  }
  return row;
}

const steps = ['Preflight', 'Pi CLI', 'Root package', 'Pi profile'];
const hints = ['settings.json', 'runtime', args.includes('--managed') ? 'Pi managed' : 'npm ci', 'preferences'];
let phase = 0, frame = 0, previous = [];
function draw(code) {
  const done = code !== undefined;
  const color = code ? red : preview ? gold : mint;
  const wide = out.columns >= 75;
  const tick = frame++;
  const spin = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'[tick % 10];
  const title = bright('pi-unopinionated') + ink(mint, '_') + '   ' + ink(color, preview ? 'PREVIEW' : 'SETUP');
  const status = code ? 'Failed: ' + steps[phase] : !done ? steps[phase] : preview ? 'No changes made' : 'Pi is ready';
  const n = done && !code ? steps.length : phase;
  const track = ink(color, '━'.repeat(n * 5)) + ink(239, '─'.repeat((steps.length - n) * 5));
  const rows = [
    '', title, ink(gray, (process.platform === 'darwin' ? 'macOS' : 'Linux') + ' / ' + process.arch + '  ·  Node ' + process.version), '',
    ...steps.map((label, i) => {
      const active = i === phase && !done;
      const mark = i < n ? ink(color, preview ? '◇' : '✓') : active ? ink(sky, spin)
        : code && i === phase ? ink(red, '×') : ink(240, '·');
      return mark + '  ' + (active ? bright(label) : ink(i < n ? 252 : gray, label)) +
        ' '.repeat(15 - label.length) + ink(gray, hints[i]);
    }),
    '', track + ink(gray, '  ' + ((Date.now() - start) / 1000).toFixed(1) + 's'), '',
    ink(color, status + (done ? '.' : '…')), '',
  ];
  const lines = Array.from({ length: rows.length }, (_, i) =>
    '  ' + (wide ? scene(i * 2, tick) + '    ' : '') + (rows[i] || ''));
  const back = previous.length ? esc + previous.length + 'A' : '';
  out.write(back + lines.map((s, i) => s === previous[i] ? '\n' : '\r' + esc + '2K' + s + '\n').join(''));
  previous = lines;
}

// A pipe on stdout selects the plain path in install.sh, never this view again.
const child = spawn('/bin/bash', [script, ...args], { stdio: ['inherit', 'pipe', 'pipe'] });
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => child.kill(signal));
let animated = out.columns >= 38 && out.rows >= 15;
const details = [];
const timer = setInterval(() => {
  if (animated && !out.writableNeedDrain) draw();
}, 160);
if (animated) draw();
function plain() {
  if (!animated) return;
  animated = false;
  clearInterval(timer);
  for (const line of details) out.write(line + '\n');
}
// Never erase diagnostics or wrap a live frame across a resized terminal.
out.on('resize', plain);
child.stderr.on('data', chunk => { plain(); process.stderr.write(chunk); });
child.on('error', error => { plain(); console.error(error.message); });
createInterface({ input: child.stdout }).on('line', raw => {
  const line = stripVTControlCharacters(raw);
  if (!animated) return out.write(line + '\n');
  const step = /^([1-3])\/3  /.exec(line);
  if (step) phase = Number(step[1]);
  else if (line.startsWith('  Would install locked dependencies in ')) {
    hints[2] = line.endsWith('(--include=dev).') ? 'npm ci + dev' : 'npm ci · prod';
  }
  else if (line && !/^(pi-unopinionated|  Node |Pi is ready\.|Preview complete\.)/.test(line)) details.push(line);
});
child.on('close', (code, signal) => {
  clearInterval(timer);
  const status = code ?? (signal === 'SIGINT' ? 130 : 1);
  process.exitCode = status;
  if (!animated) return;
  draw(status);
  if (out.rows > 24) out.write('\n');
  for (let line of details) {
    if (line.startsWith('  Start: ')) {
      out.write('\n  ' + ink(mint, '❯ ') + bright(line.slice(9)) + '\n');
      continue;
    }
    if (!line.includes('export PATH=')) line = line.replaceAll(process.env.HOME + '/', '~/');
    const field = /^  (Profile |Checkout|Default model:|Settings backup:) +(.+)$/.exec(line);
    if (field) out.write('  ' + ink(gray, field[1].trim().replace(/:$/, '').padEnd(16)) + field[2] + '\n');
    else if (line.startsWith('  Would ')) out.write('  ' + ink(gold, '+ ') + line.slice(8) + '\n');
    else out.write(ink(250, line) + '\n');
  }
  if (!status && preview) out.write('\n  ' + ink(mint, '❯ ') + bright('./install.sh') + '  to apply\n');
  if (out.rows > 24) out.write('\n');
});
