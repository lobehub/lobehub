/**
 * Gateway-mode Claude Code latency bench. See `budgets.ts` for what each
 * metric means, the recorded baseline, and how to read a run, and `README.md`
 * for a local setup with the Claude Code shim and the ingest proxy.
 *
 *   bun run bench:cc-gateway --agent <agentId> [--runs 3] [--scenarios hello,image,approve,reject,followUp,long]
 *                            [--device <deviceId> --scenarios prewarmHello,prewarmFollowUp] [--prewarm-lead 10]
 *                            [--image <path>] [--out <dir>] [--verbose]
 *                            [--cc-trace-dir <dir>] [--ingest-log <file>] [--trace-redis-prefix lobechat]
 *
 * `long` and the `prewarm*` scenarios are not run by default; `prewarm*` ask
 * the agent's device (`--device`) to prewarm Claude Code `--prewarm-lead`
 * seconds before sending, as the Web composer does while the user types. The CLI calls into its current workspace:
 * prefix `LOBEHUB_WORKSPACE_ID=<id>` (`personal` for a personal agent) when the
 * agent lives elsewhere.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { CC_GATEWAY_BUDGETS } from './budgets';
import { defaultCcTraceDir } from './ccTrace';
import {
  buildLongAnswerStats,
  checkLongAnswer,
  LONG_ANSWER_BUDGET,
  type LongAnswerStats,
  parseIngestLog,
  summarizeIngest,
  WebTextReplica,
} from './longAnswer';
import {
  checkBudgets,
  deriveTurnMetrics,
  type MetricName,
  type ScenarioName,
  type ScenarioSummary,
  summarizeScenario,
  type TurnMetrics,
  type TurnRecord,
} from './metrics';
import { BenchSession, type TurnInput } from './session';
import { startTraceLogProbe, type TraceLogPeak, type TraceLogProbe } from './traceLogProbe';
import { uploadBenchImage } from './upload';

const DEFAULT_SCENARIOS: ScenarioName[] = ['hello', 'followUp', 'image', 'approve', 'reject'];
/** `long` costs a minute or two of model output per run, so it is opt-in. */
const ALL_SCENARIOS: ScenarioName[] = [
  ...DEFAULT_SCENARIOS,
  'long',
  'prewarmHello',
  'prewarmFollowUp',
];

const { values } = parseArgs({
  options: {
    'agent': { type: 'string' },
    'cc-trace-dir': { default: defaultCcTraceDir(), type: 'string' },
    'device': { type: 'string' },
    'image': { type: 'string' },
    'ingest-log': { type: 'string' },
    'out': { type: 'string' },
    'prewarm-lead': { default: '10', type: 'string' },
    'runs': { default: '3', type: 'string' },
    'scenarios': { default: DEFAULT_SCENARIOS.join(','), type: 'string' },
    'timeout': { default: '180', type: 'string' },
    'trace-redis-prefix': { default: 'lobechat', type: 'string' },
    'verbose': { default: false, type: 'boolean' },
  },
});

if (!values.agent) {
  console.error('--agent <agentId> is required (a Claude Code agent targeting a connected device)');
  process.exit(1);
}

const agentId = values.agent;
const runs = Number(values.runs);
const timeoutMs = Number(values.timeout) * 1000;
if (!Number.isInteger(runs) || runs < 1) {
  console.error(`--runs must be a positive integer, got "${values.runs}"`);
  process.exit(1);
}
if (!(timeoutMs > 0)) {
  console.error(`--timeout must be a positive number of seconds, got "${values.timeout}"`);
  process.exit(1);
}
const prewarmLeadMs = Number(values['prewarm-lead']) * 1000;
const scenarios = values.scenarios!.split(',').map((s) => s.trim()) as ScenarioName[];
for (const scenario of scenarios) {
  if (!ALL_SCENARIOS.includes(scenario)) {
    console.error(`Unknown scenario "${scenario}". Known: ${ALL_SCENARIOS.join(', ')}`);
    process.exit(1);
  }
}

if (scenarios.some((s) => s.startsWith('prewarm')) && !values.device) {
  console.error(
    'The prewarm scenarios need --device <deviceId> (the device the agent is bound to)',
  );
  process.exit(1);
}
if (!(prewarmLeadMs >= 0)) {
  console.error(`--prewarm-lead must be a number of seconds, got "${values['prewarm-lead']}"`);
  process.exit(1);
}

/**
 * A tool call Claude Code asks about in `default` mode on any machine. Bash is
 * a poor probe: Claude Code runs read-only commands such as `echo` without
 * asking, and a user's PreToolUse hook may approve every Bash command it deems
 * safe. A Write outside the working directory always asks.
 */
const approvalPrompt = () =>
  `Use the Write tool to create the file /tmp/lobehub-bench/${Date.now()}.txt containing exactly "42", then reply with "done" only.`;
const HELLO_PROMPT = 'hello, reply with one short sentence';
/**
 * Long enough (~15 KB) that resending the whole text per request would show,
 * and tool-free so the answer is all text.
 */
const LONG_PROMPT =
  'Write an essay of about 2,500 words on the history of the printing press, in Markdown with section headings. Reply directly in this chat: do not use any tools and do not write files.';
/** The long answer streams for a minute or two. */
const LONG_TIMEOUT_MS = 600_000;

const buildTurns = async (scenario: ScenarioName, topicId?: string): Promise<TurnInput[]> => {
  const base = { agentId, scenario, timeoutMs };
  switch (scenario) {
    case 'hello':
    case 'prewarmHello': {
      return [{ ...base, prompt: HELLO_PROMPT }];
    }
    case 'followUp':
    case 'prewarmFollowUp': {
      return [{ ...base, prompt: 'and one more short sentence, please', topicId }];
    }
    case 'image': {
      const fileId = await uploadBenchImage(values.image);
      return [{ ...base, fileIds: [fileId], prompt: 'What is in this image? One short sentence.' }];
    }
    case 'long': {
      return [
        {
          ...base,
          permissionMode: 'bypassPermissions',
          prompt: LONG_PROMPT,
          textReplica: new WebTextReplica(),
          timeoutMs: Math.max(timeoutMs, LONG_TIMEOUT_MS),
        },
      ];
    }
    case 'approve':
    case 'reject': {
      return [
        {
          ...base,
          approval: scenario,
          permissionMode: 'default',
          prompt: approvalPrompt(),
        },
      ];
    }
  }
};

const formatMs = (value: number | undefined) =>
  value === undefined ? '—' : value >= 1000 ? `${(value / 1000).toFixed(2)}s` : `${value}ms`;

const printTurn = (turn: TurnRecord, metrics: TurnMetrics) => {
  const parts = (Object.entries(metrics) as [MetricName, number | undefined][])
    .filter(([, value]) => value !== undefined)
    .map(([name, value]) => `${name}=${formatMs(value)}`);
  console.log(
    `  ${turn.scenario.padEnd(8)} ${parts.join('  ')}  op=${turn.operationId}${turn.cc ? '' : '  (cc trace unavailable)'}`,
  );
  if (values.verbose) {
    for (const event of turn.events)
      console.log(`      +${String(event.at).padStart(6)}ms  ${event.type} ${event.detail ?? ''}`);
  }
};

const kb = (bytes: number) => `${(bytes / 1024).toFixed(1)} KB`;

const printLong = (stats: LongAnswerStats, problems: string[]) => {
  const { ingest, traceLog, web } = stats;
  console.log(
    `      answer ${kb(stats.answerBytes)}  stored=${stats.dbMatchesCc ?? 'unverified'}  streamed=${web.matchesCc ?? 'unverified'}  web replace/splice ${web.replace}/${web.splice}  seq gaps ${web.seqGaps}`,
  );
  if (ingest)
    console.log(
      `      ingest ${ingest.requests} req  ${kb(ingest.requestBytes)}  max ${kb(ingest.maxRequestBytes)}  replace ${ingest.replace} (${kb(ingest.replaceBytes)})  splice ${ingest.splice} (${kb(ingest.spliceBytes)})  resyncs ${ingest.resyncs}  rejected ${ingest.rejected}`,
    );
  if (traceLog)
    console.log(`      trace log peak ${traceLog.peakEntries} entries  ${kb(traceLog.peakBytes)}`);
  for (const problem of problems) console.log(`      ✗ ${problem}`);
};

/**
 * Stops a turn's trace log probe, if one started. A probe that could not reach
 * Redis reports nothing rather than failing the run.
 */
const stopTraceProbe = async (probe: Promise<TraceLogProbe> | undefined) => {
  if (!probe) return undefined;
  try {
    return await (await probe).stop();
  } catch (error) {
    console.warn(`trace log probe failed: ${(error as Error).message}`);
    return undefined;
  }
};

/** Readings for one `long` turn: the ingest log, the trace log, the stored rows. */
const measureLong = async (
  session: BenchSession,
  turn: TurnRecord,
  input: TurnInput,
  traceLog: TraceLogPeak | undefined,
) => {
  // The proxy appends a request's line after answering it.
  await new Promise((resolve) => setTimeout(resolve, 300));
  const ingestLog = values['ingest-log'];
  const ingest =
    ingestLog && existsSync(ingestLog)
      ? summarizeIngest(parseIngestLog(readFileSync(ingestLog, 'utf8')), turn.operationId!)
      : undefined;
  const stats = buildLongAnswerStats({
    ccTexts: turn.ccTexts,
    dbTexts: await session.storedAssistantTexts(input.agentId, turn.topicId!),
    ingest,
    traceLog,
    web: input.textReplica!,
  });
  return { problems: checkLongAnswer(stats, LONG_ANSWER_BUDGET), stats };
};

/**
 * Prewarm the device for the next send and give it `--prewarm-lead` to start.
 * Right after a turn its wrapper may still be exiting, and the device skips a
 * topic that is running, so a skip for that reason is retried.
 */
const prewarmBeforeSend = async (session: BenchSession, topicId: string | undefined) => {
  let result: { reason?: string; status: string } | undefined;
  for (let attempt = 0; attempt < 10; attempt++) {
    result = await session.prewarm({ agentId, deviceId: values.device!, topicId });
    if (result.reason !== 'the topic is running') break;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  console.log(`  prewarm  ${result?.status}${result?.reason ? ` (${result.reason})` : ''}`);
  // A skipped prewarm (no run on the device yet, an old device) would time a cold start.
  if (result?.status !== 'started' && result?.status !== 'kept') {
    throw new Error(
      `prewarm did not start a spare (${result?.reason ?? result?.status}); a prewarm scenario would measure a cold start`,
    );
  }
  await new Promise((resolve) => setTimeout(resolve, prewarmLeadMs));
};

const main = async () => {
  const session = await BenchSession.open({ ccTraceDir: values['cc-trace-dir'] });
  const records: TurnRecord[] = [];
  const metricsByScenario: Partial<Record<ScenarioName, TurnMetrics[]>> = {};
  const longRuns: (LongAnswerStats & { operationId?: string; problems: string[] })[] = [];
  const traceRedisUrl = process.env.LOBEHUB_BENCH_TRACE_REDIS_URL;

  try {
    for (let run = 1; run <= runs; run++) {
      console.log(`run ${run}/${runs}`);
      let helloTopicId: string | undefined;
      for (const scenario of scenarios) {
        // A follow-up continues the hello turn's topic so Claude Code resumes.
        const followsUp = scenario === 'followUp' || scenario === 'prewarmFollowUp';
        if (followsUp && !helloTopicId) {
          const [hello] = await buildTurns('hello');
          helloTopicId = (await session.runTurn({ ...hello, scenario: 'hello' })).topicId;
        }
        if (scenario.startsWith('prewarm'))
          await prewarmBeforeSend(session, followsUp ? helloTopicId : undefined);
        for (const input of await buildTurns(scenario, helloTopicId)) {
          let traceProbe: Promise<TraceLogProbe> | undefined;
          let traceLog: TraceLogPeak | undefined;
          let turn: TurnRecord;
          try {
            turn = await session.runTurn(input, {
              onOperation: (operationId) => {
                if (scenario !== 'long' || !traceRedisUrl) return;
                traceProbe = startTraceLogProbe(traceRedisUrl, operationId, {
                  prefix: values['trace-redis-prefix'],
                });
                // stopTraceProbe reports a failed connect; until then it must not crash the run.
                traceProbe.catch(() => {});
              },
            });
          } finally {
            // Also when the turn failed or timed out: a probe left polling keeps the bench alive.
            traceLog = await stopTraceProbe(traceProbe);
          }
          if (scenario === 'hello' || scenario === 'prewarmHello') helloTopicId = turn.topicId;
          const metrics = deriveTurnMetrics(turn);
          records.push(turn);
          (metricsByScenario[scenario] ??= []).push(metrics);
          printTurn(turn, metrics);
          if (scenario === 'long') {
            const { problems, stats } = await measureLong(session, turn, input, traceLog);
            longRuns.push({ ...stats, operationId: turn.operationId, problems });
            printLong(stats, problems);
          }
        }
      }
    }
  } finally {
    session.close();
  }

  const summaries: Partial<Record<ScenarioName, ScenarioSummary>> = {};
  console.log('\np50 / p90 per scenario');
  for (const [scenario, turns] of Object.entries(metricsByScenario) as [
    ScenarioName,
    TurnMetrics[],
  ][]) {
    const summary = summarizeScenario(turns);
    summaries[scenario] = summary;
    const parts = (Object.entries(summary) as [MetricName, { p50: number; p90: number }][]).map(
      ([name, stats]) => `${name} ${formatMs(stats.p50)}/${formatMs(stats.p90)}`,
    );
    console.log(`  ${scenario.padEnd(8)} ${parts.join('  ')}`);
  }

  const violations = checkBudgets(summaries, CC_GATEWAY_BUDGETS, runs);
  const outDir =
    values.out ?? path.resolve(import.meta.dirname, '../../../reports/cc-gateway-latency');
  mkdirSync(outDir, { recursive: true });
  const receipt = path.join(outDir, `${new Date().toISOString().replaceAll(':', '-')}.json`);
  writeFileSync(
    receipt,
    JSON.stringify({ agentId, longRuns, records, runs, scenarios, summaries, violations }, null, 2),
  );
  console.log(`\nreceipt: ${receipt}`);

  if (violations.length > 0) {
    console.log('\nover budget (p50):');
    for (const v of violations)
      console.log(
        v.samples < runs
          ? `  ${v.scenario}.${v.metric}: produced by ${v.samples}/${runs} turns`
          : `  ${v.scenario}.${v.metric}: ${formatMs(v.actual)} > ${formatMs(v.budget)}`,
      );
    process.exitCode = 1;
  }
  const longProblems = longRuns.flatMap((run) => run.problems);
  if (longProblems.length > 0) {
    console.log('\nlong answer over budget:');
    for (const problem of longProblems) console.log(`  ${problem}`);
    process.exitCode = 1;
  }
};

await main();
