import type { BriefAction, BriefType } from '@lobechat/types';
import { type Command, Option } from 'commander';
import pc from 'picocolors';

import { getTrpcClient } from '../api/client';
import { resolveWorkspaceRef } from '../api/workspaceRef';
import { outputJson, printTable, truncate } from '../utils/format';
import { log } from '../utils/logger';

const TYPES = ['decision', 'result', 'insight'] as const satisfies readonly BriefType[];
const PRIORITIES = ['urgent', 'normal', 'info'] as const;
const WORKSPACE_HELP = "Workspace (overrides LOBEHUB_WORKSPACE_ID and 'workspace use')";

interface CreateOptions {
  agentId?: string;
  json?: boolean;
  priority: (typeof PRIORITIES)[number];
  summary: string;
  title: string;
  topicId?: string;
  type: (typeof TYPES)[number];
  workspace?: string;
}

interface BriefRow {
  id: string;
  priority: string | null;
  title: string;
  topicId: string | null;
  type: string;
}

const failing =
  <Args extends unknown[]>(action: (...args: Args) => Promise<void>) =>
  async (...args: Args) => {
    try {
      await action(...args);
    } catch (error) {
      log.error((error as Error).message);
      process.exit(1);
    }
  };

export function registerBriefCommand(program: Command) {
  const brief = program
    .command('brief')
    .description('Tell the user something on their home page: what needs them, or what happened');

  brief
    .command('create')
    .description(
      [
        'Put a brief on the home page. A decision waits under "Needs you", opens its',
        'conversation, and marks that conversation in the sidebar until it is resolved.',
        'Inside a conversation the topic and agent default to the ones you run as.',
      ].join('\n'),
    )
    .requiredOption('--title <title>', 'What it is about, in one line')
    .requiredOption('--summary <text>', 'What the user should know or decide')
    .addOption(new Option('--type <type>', 'Kind of brief').choices(TYPES).default('decision'))
    .addOption(
      new Option('--priority <priority>', 'How soon it matters')
        .choices(PRIORITIES)
        .default('normal'),
    )
    .option('--topic-id <id>', 'Conversation it belongs to (defaults to LOBEHUB_TOPIC_ID)')
    .option('--agent-id <id>', 'Agent of that conversation (defaults to LOBEHUB_AGENT_ID)')
    .option('--workspace <id|slug>', WORKSPACE_HELP)
    .option('--json', 'Output JSON')
    .action(
      failing(async (options: CreateOptions) => {
        const topicId = options.topicId || process.env.LOBEHUB_TOPIC_ID || undefined;
        const agentId = options.agentId || process.env.LOBEHUB_AGENT_ID || undefined;
        const isDecision = options.type === 'decision';
        if (isDecision && !(topicId && agentId)) {
          throw new Error(
            'A decision needs the conversation it is answered in: pass --topic-id and --agent-id, or run inside one.',
          );
        }

        const open: BriefAction = {
          key: 'openConversation',
          label: 'Open conversation',
          type: 'link',
          url: `/agent/${agentId}/${topicId}`,
        };
        const client = await getTrpcClient(await resolveWorkspaceRef(options.workspace));
        const { data } = await client.brief.create.mutate({
          ...(isDecision && { actions: [{ ...open }] }),
          ...(agentId && { agentId }),
          priority: options.priority,
          summary: options.summary,
          title: options.title,
          ...(topicId && { topicId }),
          type: options.type,
        });

        if (options.json) return outputJson({ id: data.id });
        console.log(`${pc.green('✓')} Created brief ${pc.bold(data.id)}.`);
      }),
    );

  brief
    .command('resolve <briefId>')
    .description('Take a brief off the home page once it is dealt with')
    .option('--action <key>', 'What was decided, e.g. answered')
    .option('--comment <text>', 'Note kept with the brief')
    .option('--workspace <id|slug>', WORKSPACE_HELP)
    .option('--json', 'Output JSON')
    .action(
      failing(
        async (
          id: string,
          options: { action?: string; comment?: string; json?: boolean; workspace?: string },
        ) => {
          const client = await getTrpcClient(await resolveWorkspaceRef(options.workspace));
          const { data } = await client.brief.resolve.mutate({
            ...(options.action && { action: options.action }),
            ...(options.comment && { comment: options.comment }),
            id,
          });

          if (options.json) return outputJson({ id: data.id });
          console.log(`${pc.green('✓')} Resolved brief ${pc.bold(data.id)}.`);
        },
      ),
    );

  brief
    .command('list')
    .description('List the briefs still waiting on the home page')
    .option('--workspace <id|slug>', WORKSPACE_HELP)
    .option('--json [fields]', 'Output JSON, optionally specify fields (comma-separated)')
    .action(
      failing(async (options: { json?: boolean | string; workspace?: string }) => {
        const client = await getTrpcClient(await resolveWorkspaceRef(options.workspace));
        const { data } = await client.brief.listUnresolved.query();

        if (options.json !== undefined) {
          return outputJson(data, typeof options.json === 'string' ? options.json : undefined);
        }
        if (data.length === 0) return console.log('Nothing is waiting.');
        printTable(
          (data as BriefRow[]).map((item) => [
            item.id,
            item.type,
            item.priority ?? '-',
            truncate(item.title, 60),
            item.topicId ?? '-',
          ]),
          ['ID', 'TYPE', 'PRIORITY', 'TITLE', 'TOPIC'],
        );
      }),
    );
}
