import type { LoopAttemptTiming, LoopBrowserTiming, LoopOperationTiming } from '@lobechat/types';
import type { Command } from 'commander';

import { getTrpcClient } from '../../../api/client';
import { printTable } from '../../../utils/format';

type Client = Awaited<ReturnType<typeof getTrpcClient>>;
type Options = { json?: boolean; operation?: string };

const clockNote =
  'Browser offsets start at submit. Server and adapter timestamps are UTC. Do not subtract values across clocks. History can render before a socket replay.';

const singleLine = (value: string) => value.replaceAll(/[\p{Cc}\p{Cf}]/gu, '');

async function selectOperation(client: Client, target: string, selected?: string) {
  if (!target.startsWith('msg_')) {
    if (selected && selected !== target)
      throw new Error('--operation must match the supplied operation ID.');
    return target;
  }
  const { data } = await client.agentTrace.operationsByMessage.query({ messageId: target });
  const operations = new Set<string>(data.map((row: { operationId: string }) => row.operationId));
  if (!operations.size) throw new Error(`No visible operations for message ${target}.`);
  if (selected && operations.has(selected)) return selected;
  if (!selected && operations.size === 1) return [...operations][0]!;
  const reason = selected ? 'The selected operation does not match' : 'Multiple operations match';
  throw new Error(
    `${reason} ${target}. Choose --operation <id> from: ${[...operations].join(', ')}`,
  );
}

// Fetch only timing metadata. Reject a repeated cursor or changed operation
// instead of silently duplicating rows in a long-running report.
async function readTiming(client: Client, operationId: string) {
  const attempts: LoopOperationTiming['attempts'] = [];
  const ids = new Set<string>();
  let offset = 0;
  while (true) {
    const { data }: { data: LoopOperationTiming } =
      await client.agentTrace.getOperationTiming.query({
        operationId,
        limit: 100,
        offset,
      });
    if (data.operationId !== operationId)
      throw new Error('Unexpected operation in timing response.');
    for (const row of data.attempts) {
      if (ids.has(row.attemptId)) throw new Error('Repeated model attempt in timing response.');
      ids.add(row.attemptId);
      attempts.push(row);
    }
    if (data.nextOffset === undefined) return { ...data, attempts };
    if (!data.attempts.length || data.nextOffset !== attempts.length) {
      throw new Error('Unexpected timing page offset.');
    }
    offset = data.nextOffset;
  }
}

const browserFields: [keyof LoopBrowserTiming, string][] = [
  ['requestMs', 'Request started'],
  ['responseMs', 'Start response received'],
  ['readyMs', 'Gateway ready'],
  ['frameMs', 'First agent event'],
  ['textMs', 'First socket text'],
  ['paintMs', 'First text paint opportunity'],
  ['terminalMs', 'Terminal event received'],
  ['appliedMs', 'Terminal state applied'],
];

const adapterFields: [keyof LoopAttemptTiming, string][] = [
  ['adapterReceivedAtMs', 'Adapter received'],
  ['admittedAtMs', 'Admitted'],
  ['runtimeCalledAtMs', 'Runtime called'],
  ['providerSentAtMs', 'Provider request sent'],
  ['providerResponseAtMs', 'Provider response headers'],
  ['providerFirstEventAtMs', 'First provider event'],
  ['providerFirstOutputAtMs', 'First provider output'],
  ['providerCompletedAtMs', 'Provider completed'],
  ['firstUsefulAtMs', 'First useful output'],
  ['firstTextAtMs', 'First text'],
  ['lastUsefulAtMs', 'Last useful output'],
  ['usageAtMs', 'Usage received'],
  ['streamEndedAtMs', 'Stream ended'],
  ['evidenceReadyAtMs', 'Evidence ready'],
];

function renderTiming(data: LoopOperationTiming) {
  console.log(`${data.operationId}  ${data.engine}  ${data.status}`);
  console.log(clockNote);
  const browser = data.browser;
  if (browser) {
    const rows = browserFields
      .flatMap(([key, label]) => {
        const ms = browser[key];
        return ms === undefined ? [] : [{ label, ms }];
      })
      .sort((a, b) => a.ms - b.ms);
    printTable(
      rows.map(({ label, ms }) => [label, String(ms)]),
      ['BROWSER', 'MS FROM SUBMIT'],
    );
  }
  const server: [string, number | undefined][] = [
    ['Accepted', data.acceptedAtMs],
    ['Claimed', data.claimedAtMs],
    ['Worker started', data.workerStartedAtMs],
    ['Legacy started', data.legacyStartedAtMs],
    ['Completed', data.completedAtMs],
  ];
  const recorded = server
    .flatMap(([label, ms]) => (ms === undefined ? [] : [{ label, ms }]))
    .sort((a, b) => a.ms - b.ms);
  if (recorded.length)
    printTable(
      recorded.map(({ label, ms }) => [label, new Date(ms).toISOString()]),
      ['SERVER', 'UTC'],
    );
  if (data.waitMs !== undefined) console.log(`Recorded wait: ${data.waitMs} ms`);
  if (!data.attempts.length) console.log('No recorded model attempts.');
  for (const row of data.attempts) {
    console.log(
      `\nRun ${row.runNo}, epoch ${row.epoch}  ${row.attemptId}  ${singleLine(row.provider)}/${singleLine(row.model)}  ${row.status}`,
    );
    console.log(`Reserved: ${new Date(row.reservedAtMs).toISOString()}`);
    if (row.completedAtMs !== undefined)
      console.log(`Completed: ${new Date(row.completedAtMs).toISOString()}`);
    const timings = adapterFields
      .flatMap(([key, label]) => {
        const ms = row.timing?.[key];
        return ms === undefined ? [] : [{ label, ms }];
      })
      .sort((a, b) => a.ms - b.ms);
    if (!timings.length) continue;
    const sent = row.timing?.providerSentAtMs;
    const rows = timings.map(({ label, ms }) => [
      label,
      new Date(ms).toISOString(),
      ...(sent === undefined ? [] : [ms < sent ? '' : String(ms - sent)]),
    ]);
    printTable(rows, ['ADAPTER', 'UTC', ...(sent === undefined ? [] : ['MS FROM PROVIDER SEND'])]);
  }
}

export function registerOpTimingCommand(op: Command) {
  op.command('timing <operation-or-message-id>')
    .description('Show browser, server and model attempt timing without downloading a trace')
    .option('--operation <id>', 'Choose one operation when a message maps to multiple runs')
    .option('--json', 'Print observed timings as JSON')
    .action(async (target: string, options: Options) => {
      const client = await getTrpcClient();
      const operationId = await selectOperation(client, target, options.operation);
      const timing = await readTiming(client, operationId);
      if (options.json) console.log(JSON.stringify({ ...timing, clockNote }, null, 2));
      else renderTiming(timing);
    });
}
