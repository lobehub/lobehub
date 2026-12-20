import {
  type ExecutionSnapshot,
  type FrozenCall,
  judgeReplay,
  listFrozenCalls,
  listReplayableSteps,
  type ModelTarget,
  parseModelTargets,
  type ReplayAttempt,
  type ReplayConnection,
  replayFrozenCall,
  replayTrajectory,
  selectFrozenCall,
} from '@lobechat/agent-tracing';
import type { Command } from 'commander';
import { InvalidArgumentError } from 'commander';
import pc from 'picocolors';

import { cliFetch } from '../../../api/fetch';
import { getAuthInfo } from '../../../api/http';
import { log } from '../../../utils/logger';
import { loadTraceSelection, resolveTraceTarget } from './selection';
import { resolveSnapshotOrExit } from './snapshot';
import { formatReplayUsage, printTrajectorySummary, TrajectoryStrip } from './trajectoryView';

type ReplaySource = Pick<ExecutionSnapshot, 'model' | 'operationId' | 'provider' | 'steps'>;

function recordedRoute(step: ExecutionSnapshot['steps'][number]) {
  // The model may have changed during the run. A selected call's own
  // route evidence wins over operation-level defaults.
  const { loop, context, contextEngine } = step;
  const field = (key: 'model' | 'provider') => {
    for (const record of [loop, context?.payload, contextEngine?.input]) {
      const value = (record as Record<string, unknown> | undefined)?.[key];
      if (typeof value === 'string' && value) return value;
    }
  };
  return { model: field('model'), provider: field('provider') };
}

async function replaySource(
  target: string | undefined,
  stepIndex: number | undefined,
): Promise<{ full?: ExecutionSnapshot; snapshot: ReplaySource }> {
  if (target && stepIndex !== undefined) {
    const steps = await loadTraceSelection(target, { stepIndex });
    if (steps) {
      return {
        snapshot: {
          operationId: target,
          steps,
          ...recordedRoute(steps[0]),
        },
      };
    }
  }
  const full = await resolveSnapshotOrExit(target);
  const selected =
    stepIndex === undefined
      ? full.steps.findLast((step) => step.stepType === 'call_llm')
      : full.steps.find((step) => step.stepIndex === stepIndex);
  return {
    full,
    snapshot:
      selected?.loop?.schema === 'loop.trace.v1' ? { ...full, ...recordedRoute(selected) } : full,
  };
}

const DEFAULT_JUDGE_MODEL = 'openai/gpt-4o-mini';

const parseIntOption = (name: string) => (value: string) => {
  const parsed = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(parsed) || parsed > 2_147_483_647)
    throw new InvalidArgumentError(`${name} must be a non-negative integer`);
  return parsed;
};

const parseFloatOption = (name: string) => (value: string) => {
  const parsed = Number.parseFloat(value);
  if (!Number.isFinite(parsed)) throw new InvalidArgumentError(`${name} must be a number`);
  return parsed;
};

export function registerOpReplayCommand(parent: Command) {
  parent
    .command('replay')
    .description('Re-issue a frozen LLM call from a recorded operation against one or more models')
    .argument(
      '[target]',
      'Operation id, message id, trace id, snapshot json path, URL, or "latest"',
    )
    .option('--operation <id>', 'Choose one operation when a message maps to multiple runs')
    .option(
      '-s, --step <n>',
      'Snapshot step index to replay (default: the last call_llm step)',
      parseIntOption('--step'),
    )
    .option(
      '-m, --model <list>',
      'Comma-separated provider/model targets (default: the model the operation ran on)',
    )
    .option(
      '--all-steps',
      'Replay every call of the operation, each against its own recorded payload',
    )
    .option(
      '--concurrency <n>',
      'How many calls to replay at once with --all-steps',
      parseIntOption('--concurrency'),
    )
    .option('--judge <criteria>', 'Score every replayed output with an llm-rubric criteria')
    .option('--judge-model <model>', 'Judge model as provider/model', DEFAULT_JUDGE_MODEL)
    .option('--no-tools', 'Drop tool definitions from the replayed payload')
    .option('--temperature <n>', 'Override temperature', parseFloatOption('--temperature'))
    .option('--max-tokens <n>', 'Override max output tokens', parseIntOption('--max-tokens'))
    .option('--json', 'Output JSON')
    .action(
      async (
        target: string | undefined,
        options: {
          allSteps?: boolean;
          concurrency?: number;
          json?: boolean;
          judge?: string;
          judgeModel: string;
          maxTokens?: number;
          model?: string;
          operation?: string;
          step?: number;
          temperature?: number;
          tools: boolean;
        },
      ) => {
        const allSteps = Boolean(options.allSteps);

        if (allSteps && options.step !== undefined) {
          log.error('--step replays a single call; drop it to replay every call.');
          process.exit(1);
          return;
        }

        const source = await resolveTraceTarget(target, options.operation);
        const { snapshot, full } = await replaySource(source, options.step);
        const call = allSteps ? undefined : selectFrozenCall(snapshot, options.step);

        if (!allSteps && !call) {
          const steps = listReplayableSteps(snapshot);
          log.error(
            options.step === undefined
              ? 'Snapshot has no call_llm step with a recorded payload — nothing to replay.'
              : `Step ${options.step} is not a replayable call_llm step. Available: ${steps.join(', ') || '(none)'}`,
          );
          process.exit(1);
          return;
        }

        let targets: ModelTarget[];
        let judgeModel: ModelTarget | undefined;
        try {
          targets = options.model
            ? parseModelTargets(options.model, snapshot.provider)
            : originalTarget(snapshot);
          // Replaying every call always ends in a pass / fail verdict, so it
          // needs a judge even when no explicit criteria was given.
          judgeModel =
            options.judge || allSteps ? parseModelTargets(options.judgeModel)[0] : undefined;
        } catch (error) {
          log.error(error instanceof Error ? error.message : String(error));
          process.exit(1);
          return;
        }

        const { serverUrl, headers } = await getAuthInfo();
        const connection: ReplayConnection = { fetch: cliFetch, headers, serverUrl };

        if (allSteps && full) {
          if (targets.length > 1) {
            log.error('Replaying every call runs one model at a time — pass a single --model.');
            process.exit(1);
            return;
          }

          const strip = options.json
            ? undefined
            : new TrajectoryStrip(listReplayableSteps(snapshot).length);

          if (!options.json) {
            printTrajectoryHeader(full, targets[0]);
            strip?.start();
          }

          const result = await replayTrajectory({
            concurrency: options.concurrency,
            connection,
            maxTokens: options.maxTokens,
            onNode: (node) => strip?.settle(node),
            verdictJudge: judgeModel ? { criteria: options.judge, judgeModel } : undefined,
            snapshot: full,
            target: targets[0],
            temperature: options.temperature,
            withTools: options.tools,
          });

          if (options.json) {
            console.log(JSON.stringify({ ...result, operationId: snapshot.operationId }, null, 2));
          } else {
            printTrajectorySummary(result);
          }
          return;
        }

        if (!call) return;

        if (!options.json) printHeader(snapshot, call, targets);

        const attempts: ReplayAttempt[] = [];
        for (const modelTarget of targets) {
          const attempt = await replayFrozenCall({
            call,
            connection,
            maxTokens: options.maxTokens,
            target: modelTarget,
            temperature: options.temperature,
            withTools: options.tools,
          });

          if (options.judge && judgeModel && !attempt.error) {
            attempt.judge = await judgeReplay({
              actual: attempt.content,
              connection,
              criteria: options.judge,
              judgeModel,
            });
          }

          attempts.push(attempt);
          if (!options.json) printAttempt(attempt);
        }

        if (options.json) {
          console.log(
            JSON.stringify(
              {
                attempts,
                operationId: snapshot.operationId,
                originalModel: snapshot.model,
                stepIndex: call.stepIndex,
              },
              null,
              2,
            ),
          );
        }
      },
    );
}

const originalTarget = (snapshot: ReplaySource): ModelTarget[] => {
  if (!snapshot.model || !snapshot.provider) {
    throw new Error(
      'Snapshot does not record a model/provider — pass targets explicitly with --model provider/model',
    );
  }
  return [
    {
      label: `${snapshot.provider}/${snapshot.model}`,
      model: snapshot.model,
      provider: snapshot.provider,
    },
  ];
};

/**
 * Older recordings omit sampling parameters. Tell the caller when the
 * replay will use the target's defaults.
 */
const printParamsCaveat = (call?: FrozenCall) => {
  if (call?.params && Object.keys(call.params).length > 0) return;
  console.log(pc.dim('  note       sampling params are not recorded; replay uses server defaults'));
};

const printTrajectoryHeader = (snapshot: ExecutionSnapshot, target: ModelTarget) => {
  console.log(pc.bold('Per-node replay'));
  console.log(`  operation  ${snapshot.operationId}`);
  console.log(`  recorded   ${snapshot.provider ?? '?'}/${snapshot.model ?? '?'}`);
  console.log(`  target     ${target.label}`);
  printParamsCaveat(listFrozenCalls(snapshot)[0]);
  console.log('');
};

const printHeader = (snapshot: ReplaySource, call: FrozenCall, targets: ModelTarget[]) => {
  console.log(pc.bold('Replaying frozen call'));
  console.log(`  operation  ${snapshot.operationId}`);
  console.log(`  recorded   ${snapshot.provider ?? '?'}/${snapshot.model ?? '?'}`);
  console.log(
    `  step       ${call.stepIndex} — ${call.messages.length} messages, ${call.tools?.length ?? 0} tools`,
  );
  console.log(`  targets    ${targets.map((t) => t.label).join(', ')}`);
  printParamsCaveat(call);
  console.log('');
};

const printAttempt = (attempt: ReplayAttempt) => {
  console.log(pc.bold(pc.cyan(`── ${attempt.model}`)));

  if (attempt.error) {
    console.log(pc.red(`  error: ${attempt.error}`));
    console.log('');
    return;
  }

  const meta = [`${attempt.durationMs}ms`, formatReplayUsage(attempt.usage)]
    .filter(Boolean)
    .join('  ');
  console.log(pc.dim(`  ${meta}`));

  if (attempt.judge) {
    const verdict = attempt.judge.passed ? pc.green('PASS') : pc.red('FAIL');
    if (attempt.judge.usage)
      console.log(pc.dim('  Judge tokens  ' + formatReplayUsage(attempt.judge.usage)));
    console.log(
      `  ${verdict} ${attempt.judge.score.toFixed(2)} ${pc.dim(attempt.judge.reason ?? '')}`,
    );
  }

  for (const toolCall of attempt.toolCalls) {
    console.log(pc.yellow(`  → ${toolCall.name}(${toolCall.arguments ?? ''})`));
  }

  console.log('');
  console.log(attempt.content || pc.dim('(empty response)'));
  console.log('');
};
