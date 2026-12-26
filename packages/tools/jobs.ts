import { describeTests, nodeReport, testReport } from './job-tests.ts';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { Type, type Static } from 'typebox';
import { Text } from '@earendil-works/pi-tui';
import { Value } from 'typebox/value';
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import type { JsonValue } from '@earendil-works/pi-ai';

const id = Type.String({ pattern: '^[a-f0-9]{8}-[a-f0-9]{3}$' });
const name = Type.Optional(Type.String({
  pattern: '^[A-Za-z0-9][A-Za-z0-9 ._/-]{0,39}$',
  description: 'Short public job label (up to 40 characters). Shown in receipts; never put secrets here.',
}));
const terminal = Type.Object({
  id, name,
  elapsed_s: Type.Optional(Type.Integer({ minimum: 0 })),
  state: Type.Enum(['done', 'failed', 'cancelled']),
  exit_code: Type.Union([Type.Integer(), Type.Null()]),
  tests: Type.Optional(testReport),
});
type Terminal = Static<typeof terminal>;
const fields = {
  ...terminal.properties,
  state: Type.Enum(['running', ...terminal.properties.state.enum]),
  progress: Type.Optional(Type.Integer({ minimum: 0, maximum: 100 })),
};
const strict = { additionalProperties: false };
const common = {
  exposure: 'codemode' as const,
  namespace: { name: 'jobs', description: 'Session-local background Bash jobs. Name jobs, track progress, wake on completion, failure or events.' },
};

type Job = {
  id: string;
  launch: string;
  bash?: string;
  session: string;
  anchor: string;
  controller: AbortController;
  finished: Promise<void>;
  status?: Terminal;
  started: number;
  name?: string;
  progress?: number;
  wakeOnCompletion: boolean | 'failure';
  wakeOnEvent: boolean;
  pendingWake?: 'event' | 'completion';
  eventTimer?: NodeJS.Timeout;
  nextEventAt?: number;
  output: string;
  truncated: boolean;
};
const timing = (j: Job) => ({
  ...(j.name && { name: j.name }), elapsed_s: Math.max(0, Math.floor((Date.now() - j.started) / 1000)),
});
const summary = (j: Job) => j.status ? { ...j.status } : {
  id: j.id, state: 'running' as const, exit_code: null, ...timing(j),
  ...(j.progress !== undefined && { progress: j.progress }),
};
const line = (s: ReturnType<typeof summary>) =>
  (s.name ? s.name + ' · ' : '') + s.id + ' ' + s.state + (s.exit_code === null ? '' : ' exit ' + s.exit_code)
  + ('progress' in s && s.progress !== undefined ? ' ' + s.progress + '%' : '')
  + (s.elapsed_s === undefined ? '' : ' · ' + s.elapsed_s + 's')
  + ('tests' in s && s.tests ? ' · ' + describeTests(s.tests) : '');
const result = (data: JsonValue) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(data) }],
  structuredContent: data,
  details: {},
});

async function wait(work: Promise<unknown>, ms: number, signal?: AbortSignal) {
  const timer = new AbortController();
  try {
    await Promise.race([
      work,
      delay(ms, undefined, { signal: signal ? AbortSignal.any([signal, timer.signal]) : timer.signal }),
    ]);
  } finally {
    timer.abort();
  }
}

export default function jobs(pi: ExtensionAPI) {
  // Unset enables jobs. Keep existing explicit opt-ins and fail closed on other values.
  if ((process.env.PI_JOBS ?? '1') !== '1') return;

  // Receipts are display-only, including during replay. Wakes are separate, live messages.
  pi.registerEntryRenderer('job-receipt', ({ data }, _options, theme) => {
    if (!Value.Check(terminal, data)) return;
    const color = data.state === 'failed' ? 'error' : data.state === 'done' ? 'success' : 'muted';
    return new Text(theme.fg(color, 'Job ' + line(data)), 1, 0);
  });

  const records = new Map<string, Job>();
  let closed = false;
  // Pi can move the leaf before our session_tree handler runs.
  function list({ sessionManager: sm }: ExtensionContext) {
    if (!records.size) return [];
    const session = sm.getSessionId();
    const branch = new Set(sm.getBranch().map(e => e.id));
    return [...records.values()].filter(j => j.session === session && branch.has(j.anchor));
  }
  const get = (id: string, ctx: ExtensionContext) => {
    const j = list(ctx).find(j => j.id === id);
    if (!j) throw Error('Unknown job');
    return j;
  };
  const badge = (ctx: ExtensionContext) => {
    if (!ctx.hasUI) return;
    const live = list(ctx).filter(j => !j.status);
    const only = live.length === 1 && live[0];
    const label = only ? (only.name || '1 job') + (only.progress === undefined ? '' : ' ' + only.progress + '%')
      : live.length ? live.length + ' jobs' : undefined;
    ctx.ui.setStatus('jobs', label);
  };

  const hasInput = (ctx: ExtensionContext) => ctx.hasPendingMessages() || (ctx.hasUI && !!ctx.ui.getEditorText());

  function clearEvent(j: Job) {
    clearTimeout(j.eventTimer);
    j.eventTimer = undefined;
  }

  // Wait for settlement rather than steering a running turn. Recheck ownership and
  // drafts at delivery, and combine jobs that became ready in the same turn.
  function flushWakes(ctx: ExtensionContext, aborted = false) {
    const pending = [];
    for (const j of records.values()) {
      if (aborted) clearEvent(j);
      if (j.pendingWake && !j.controller.signal.aborted) pending.push({ j, kind: j.pendingWake });
      j.pendingWake = undefined;
    }
    if (!pending.length || aborted || closed || hasInput(ctx)) return;
    const visible = list(ctx);
    const lines = [];
    let display = false;
    for (const { j, kind } of pending) {
      if (!visible.includes(j)) continue;
      if (kind === 'event') {
        display = true;
        j.nextEventAt = Date.now() + 30_000;
        lines.push('Job ' + (j.name ? j.name + ' · ' : '') + j.id + ' signaled a change.');
      }
      if (j.status) lines.push('Job ' + line(j.status) + '. Use tools.jobs.read for output.');
    }
    if (lines.length) pi.sendMessage({ customType: 'job-wake', content: lines.join('\n'), display },
      { triggerTurn: true, deliverAs: 'followUp' });
  }
  pi.on('agent_settled', ({ aborted }, ctx) => flushWakes(ctx, aborted));

  function wake(j: Job, ctx: ExtensionContext) {
    if (closed || j.controller.signal.aborted || hasInput(ctx)) return;
    j.pendingWake ??= j.status ? 'completion' : 'event';
    if (ctx.isIdle()) flushWakes(ctx);
  }

  // Bash updates are overlapping tail snapshots, before result hooks. Recognize
  // only opted-in numeric markers. Never forward raw output or the sequence number.
  function monitor(j: Job, ctx: ExtensionContext, trackProgress: boolean) {
    let seen = 0;
    const notify = () => {
      j.eventTimer = undefined;
      if (j.status || j.controller.signal.aborted) return;
      wake(j, ctx);
    };
    return (snapshot: string) => {
      if (j.status || j.controller.signal.aborted) return;
      if (trackProgress) {
        let progress = j.progress ?? -1;
        for (const m of snapshot.matchAll(/(?:^|\n)PI_JOB_PROGRESS (100|[1-9]?\d)(?=\r?\n)/g)) {
          progress = Math.max(progress, Number(m[1]));
        }
        if (progress > (j.progress ?? -1)) {
          j.progress = progress;
          badge(ctx);
        }
      }
      if (!j.wakeOnEvent) return;
      let latest = seen;
      for (const match of snapshot.matchAll(/(?:^|\n)PI_JOB_EVENT ([1-9]\d{0,8})(?=\r?\n)/g)) {
        latest = Math.max(latest, Number(match[1]));
      }
      if (latest === seen) return;
      seen = latest;
      if (j.pendingWake || j.eventTimer || hasInput(ctx)) return;
      const wait = (j.nextEventAt ?? 0) - Date.now();
      if (wait > 0) j.eventTimer = setTimeout(notify, wait).unref();
      else notify();
    };
  }

  // Capture Pi's actual child ID even when shutdown interrupts a permission prompt.
  pi.on('tool_execution_start', ({ toolName, toolCallId, parentToolCallId }) => {
    if (toolName !== 'bash' || !parentToolCallId) return;
    const j = [...records.values()].find(j => !j.status && j.launch === parentToolCallId);
    if (j) j.bash = toolCallId;
  });
  function finish(j: Job, ctx: ExtensionContext, outcome: Terminal) {
    if (j.status || records.get(j.id) !== j || !list(ctx).includes(j)) return;
    clearEvent(j);
    const status = { ...outcome, ...timing(j) };
    j.status = status;
    // The native nested-call snapshot may say "unfinished". Never rewrite it.
    try {
      pi.appendEntry('job-receipt', { ...status, launch: j.launch, bash: j.bash });
    } catch {
      if (ctx.hasUI) ctx.ui.notify('Job ' + line(status) + ' (receipt not saved)', 'warning');
    }
    if (!closed) badge(ctx);
    if (status.state !== 'cancelled' && (j.wakeOnCompletion === true ||
      (j.wakeOnCompletion === 'failure' && status.state === 'failed'))) wake(j, ctx);
  }
  const cancelled = (j: Job): Terminal => ({ id: j.id, state: 'cancelled', exit_code: null });

  async function reset(ctx: ExtensionContext, shutdown: boolean) {
    if (shutdown) closed = true;
    const live = [...records.values()].filter(j => !j.status);
    // Shutdown still owns the outgoing branch; navigation has already left it.
    for (const j of live) {
      clearEvent(j);
      j.controller.abort();
    }
    if (shutdown) {
      for (const j of live) finish(j, ctx, cancelled(j));
    }
    records.clear();
    badge(ctx);
    // Do not let a stuck permission or result hook hold Pi open. No late writes.
    if (live.length) await wait(Promise.allSettled(live.map(j => j.finished)), 1000);
  }
  pi.on('session_shutdown', (_, ctx) => reset(ctx, true));
  pi.on('session_tree', (_, ctx) => reset(ctx, false));
  pi.on('session_start', (_, ctx) => {
    closed = false;
    return reset(ctx, false);
  });

  pi.registerTool({
    ...common,
    name: 'jobs__start',
    label: 'Start job',
    description: 'Start background Bash (max 4). Name jobs and opt into progress or wake-ups instead of polling. Navigation or shutdown cancels jobs.',
    parameters: Type.Object({
      command: Type.String({ minLength: 1, pattern: '\\S' }),
      name,
      trackProgress: Type.Optional(Type.Boolean({
        description: 'Read PI_JOB_PROGRESS N lines (0–100) from trusted monitors. Never wakes the model.',
      })),
      wakeOnCompletion: Type.Optional(Type.Union([Type.Boolean(), Type.Literal('failure')], {
        description: 'True: follow up on success or failure. "failure": only failure or timeout. Default false.',
      })),
      wakeOnEvent: Type.Optional(Type.Boolean({
        description: 'Trusted monitors only: print PI_JOB_EVENT N on its own line (increasing 1–9 digit integer) to signal a change. At most once per 30s. Default false.',
      })),
      timeout: Type.Optional(Type.Number({
        minimum: 1, maximum: 3600,
        description: 'Seconds. Omit for the profile default (120s or PI_BASH_TIMEOUT_SECONDS).',
      })),
    }, strict),
    outputSchema: Type.Object(fields),
    async execute(launch, input, signal, _update, ctx) {
      const { name, trackProgress = false, wakeOnCompletion = false, wakeOnEvent = false, ...args } = input;
      signal?.throwIfAborted();
      if (closed) throw Error('Jobs are shutting down');
      const anchor = ctx.sessionManager.getLeafId();
      if (!anchor) throw Error('No launch branch');
      const all = [...records.values()];
      if (all.filter(j => !j.status).length >= 4) throw Error('Four jobs are already running');
      if (all.length >= 16) records.delete(all.find(j => j.status)!.id);
      const j: Job = {
        id: randomUUID().slice(0, 12),
        launch, name, started: Date.now(),
        wakeOnCompletion, wakeOnEvent,
        session: ctx.sessionManager.getSessionId(),
        anchor,
        controller: new AbortController(),
        output: '',
        truncated: false,
        finished: Promise.resolve(),
      };
      records.set(j.id, j);
      const cancel = () => j.controller.abort();
      signal?.addEventListener('abort', cancel, { once: true });
      j.finished = (async () => {
        let status: Terminal = { id: j.id, state: 'failed', exit_code: null };
        try {
          const event = wakeOnEvent || trackProgress ? monitor(j, ctx, trackProgress) : undefined;
          const { result: r, isError, toolCall } = await ctx.executeTool('bash', args, {
            signal: j.controller.signal,
            onUpdate: event && (update => {
              for (const part of update.content) if (part.type === 'text') event(part.text);
            }),
          });
          // Only the final, post-hook outcome supplies output and test summaries.
          j.bash = toolCall.id;
          if (j.controller.signal.aborted) return;
          const raw = r.structuredContent;
          const obj = raw && typeof raw === 'object' && ('output' in raw || 'exit_code' in raw)
            ? raw : undefined;
          // Content-only replacements drop structuredContent. Conversely a structured
          // replacement that omits output must not fall back to the original text.
          const text = raw === undefined
            ? r.content.map(p => p.type === 'text' ? p.text : '').join('\n')
            : typeof obj?.output === 'string' ? obj.output : '';
          const code = typeof obj?.exit_code === 'number' && Number.isSafeInteger(obj.exit_code)
            ? obj.exit_code : null;
          j.output = text.slice(-8192).replace(/^[\uDC00-\uDFFF]/, '').toWellFormed();
          j.truncated = obj?.truncated === true || text.length > j.output.length;
          const failed = isError || (code !== null && code !== 0);
          const tests = nodeReport(text);
          status = { id: j.id, state: failed ? 'failed' : 'done', exit_code: code, ...(tests && { tests }) };
        } catch {
          j.output = 'Bash execution failed';
        } finally {
          signal?.removeEventListener('abort', cancel);
          finish(j, ctx, j.controller.signal.aborted ? cancelled(j) : status);
        }
      })().catch(() => {}); // The UI or extension context may already be disposed.
      badge(ctx);
      return result(summary(j));
    },
  });
  pi.registerTool({
    ...common,
    name: 'jobs__read',
    label: 'Read job',
    description: 'Get state, recognized Node test totals and last 8192 characters of completed Bash output. Optionally wait up to 10 seconds.',
    parameters: Type.Object({
      id,
      waitMs: Type.Optional(Type.Integer({ minimum: 0, maximum: 10000 })),
    }, strict),
    outputSchema: Type.Object({ ...fields, output: Type.String(), truncated: Type.Boolean() }),
    async execute(_, { id, waitMs }, signal, _update, ctx) {
      const j = get(id, ctx);
      if (waitMs && !j.status) {
        await wait(j.finished, waitMs, signal);
        signal?.throwIfAborted();
        get(id, ctx); // The handle may have been invalidated while waiting.
      }
      // A turn that already retrieved the terminal result needs no follow-up.
      if (j.status) j.pendingWake = undefined;
      return result({ ...summary(j), output: j.output, truncated: j.truncated });
    },
  });
  pi.registerTool({
    ...common,
    name: 'jobs__list',
    label: 'List jobs',
    description: 'List job names, IDs, states, elapsed seconds and progress (16 most recent, retaining running jobs).',
    parameters: Type.Object({}, strict),
    outputSchema: Type.Array(Type.Object(fields)),
    async execute(_, _args, _signal, _update, ctx) {
      return result(list(ctx).map(summary));
    },
  });
  pi.registerTool({
    ...common,
    name: 'jobs__stop',
    label: 'Stop job',
    description: 'Cancel a running job. If still running after one second, poll jobs.read.',
    parameters: Type.Object({ id }, strict),
    outputSchema: Type.Object(fields),
    async execute(_, { id }, signal, _update, ctx) {
      const j = get(id, ctx);
      if (!j.status) {
        j.controller.abort();
        await wait(j.finished, 1000, signal);
      }
      return result(summary(get(id, ctx)));
    },
  });
  pi.registerCommand('jobs', {
    description: 'List jobs, /jobs wake|mute|stop ID, or /jobs history. Unique ID prefixes work.',
    handler: async (args, ctx) => {
      if (args.trim() === 'history') {
        const rows = ctx.sessionManager.getBranch().flatMap(e =>
          e.type === 'custom' && e.customType === 'job-receipt' && Value.Check(terminal, e.data)
            ? [line(e.data)] : []);
        ctx.ui.notify(rows.slice(-16).join('\n') || 'No receipts on this branch', 'info');
        return;
      }
      const jobs = list(ctx).reverse();
      if (args.trim()) {
        const m = /^(wake|mute|stop)\s+([a-f0-9-]+)$/.exec(args.trim());
        if (!m) return ctx.ui.notify('Usage: /jobs [history | wake ID | mute ID | stop ID]', 'warning');
        const matches = jobs.filter(j => j.id.startsWith(m[2]));
        if (matches.length > 1) return ctx.ui.notify('Ambiguous job ID. Use a longer prefix.', 'warning');
        const [j] = matches;
        if (!j || j.status) return ctx.ui.notify('No running job with that ID', 'warning');
        if (m[1] === 'stop') return j.controller.abort();
        j.wakeOnCompletion = m[1] === 'wake';
        if (!j.wakeOnCompletion) {
          j.wakeOnEvent = false;
          j.pendingWake = undefined;
          clearEvent(j);
        }
        return ctx.ui.notify(j.id + (j.wakeOnCompletion ? ' · wake on completion' : ' · muted'), 'info');
      }
      const rows = jobs.sort((a, b) => Number(!!a.status) - Number(!!b.status)).map(j => {
        const mode = j.wakeOnCompletion === 'failure' ? 'failure' : j.wakeOnCompletion ? 'exit' : '';
        const wakes = [mode, j.wakeOnEvent && 'event'].filter(Boolean).join(' + ');
        return line(summary(j)) + (!j.status && wakes ? ' · wake: ' + wakes : '');
      });
      ctx.ui.notify(rows.join('\n') || 'No jobs', 'info');
    },
  });
}
