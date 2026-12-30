import { type Command, InvalidArgumentError } from 'commander';

import { getTrpcClient } from '../../../api/client';
import { printTable } from '../../../utils/format';
import { operationsForMessage } from './selection';

function integer(value: string, lower = 0, upper = 2_147_483_647) {
  const result = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(result) || result < lower || result > upper)
    throw new InvalidArgumentError(`Expected an integer from ${lower} to ${upper}`);
  return result;
}

type Options = {
  compareTo?: number;
  json?: boolean;
  limit: number;
  offset: number;
  requests?: boolean;
  topic?: string;
  version?: number;
};

export function registerTraceQueries(op: Command) {
  op.command('find <message-id>')
    .description('Look up turns by a chat message ID, including branches and continuations')
    .option('--topic <id>', 'Restrict lookup to one topic')
    .option('--json', 'Print the operation mappings as JSON')
    .action(async (messageId: string, options: Options) => {
      const client = await getTrpcClient();
      const data = await operationsForMessage(client, messageId, options.topic);
      if (options.json) {
        console.log(JSON.stringify(data, null, 2));
        return;
      }
      printTable(
        data.map(
          (item: {
            operationId: string;
            engine: string;
            status: string;
            topicId?: string | null;
            parentOperationId?: string | null;
          }) => [
            item.operationId,
            item.engine,
            item.status,
            item.topicId ?? '-',
            item.parentOperationId ?? '-',
          ],
        ),
        ['OPERATION', 'ENGINE', 'STATUS', 'TOPIC', 'PARENT'],
      );
    });

  op.command('index <operation-id>')
    .description('Read one page of the trace index without downloading a snapshot')
    .option('--version <n>', 'Read a pinned version', (s) => integer(s, 1))
    .option('--offset <n>', 'Start at this zero-based step', (s) => integer(s), 0)
    .option('-L, --limit <n>', 'Return up to 100 steps', (s) => integer(s, 1, 100), 50)
    .option('--json', 'Print the page as JSON')
    .action(async (operationId: string, options: Options) => {
      const client = await getTrpcClient();
      const { data } = await client.agentTrace.getTraceIndex.query({
        limit: options.limit,
        offset: options.offset,
        operationId,
        version: options.version,
      });
      if (options.json) {
        console.log(JSON.stringify(data, null, 2));
        return;
      }
      console.log(`${operationId}   v${data.version}   ${data.state}   ${data.covered} steps`);
      if (data.unavailableSteps?.length)
        console.log(`Unavailable trace steps: ${data.unavailableSteps.join(', ')}`);
      printTable(
        data.items.map(
          (step: {
            stepIndex: number;
            iterationNo: number;
            stepType: string;
            completedAt: Date | string;
            startedAt: Date | string;
          }) => [
            String(step.stepIndex),
            String(step.iterationNo),
            step.stepType,
            String(new Date(step.completedAt).getTime() - new Date(step.startedAt).getTime()),
          ],
        ),
        ['STEP', 'ITERATION', 'TYPE', 'MS'],
      );
      if (data.nextOffset !== undefined)
        console.log(`Next page: --version ${data.version} --offset ${data.nextOffset}`);
    });

  op.command('step <operation-id> <index>')
    .description('Read one recorded step or compare two steps in the same version')
    .option('--version <n>', 'Read a pinned version', (s) => integer(s, 1))
    .option('--compare-to <n>', 'Read a second step alongside the first', (s) => integer(s))
    .option('--requests', 'Print the exact bodies sent to the model')
    .option('--json', 'Print the full recorded step fields')
    .action(async (operationId: string, index: string, options: Options) => {
      const stepIndex = integer(index);
      const client = await getTrpcClient();
      const { data } = await client.agentTrace.getTraceStep.query({
        compareTo: options.compareTo,
        operationId,
        ...(options.requests && { requests: true }),
        stepIndex,
        version: options.version,
      });
      if (options.json) {
        console.log(JSON.stringify(data, null, 2));
        return;
      }
      for (const step of [data.step, data.comparison]) {
        if (!step) continue;
        console.log(
          `#${step.stepIndex}  ${step.stepType}  ${step.executionTimeMs} ms  ${step.totalTokens} tokens`,
        );
        if (step.content) console.log(step.content);
      }
      for (const request of data.requests ?? []) {
        console.log(`\nRequest ${request.llmCallId}`);
        console.log(request.body ?? `Not available: ${request.unavailable}`);
      }
      if (options.requests && !data.requests?.length) console.log('No request in this step.');
    });
}
