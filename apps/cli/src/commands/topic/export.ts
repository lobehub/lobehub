import { writeFile } from 'node:fs/promises';

import type { Command } from 'commander';
import { Option } from 'commander';

import { getTrpcClient } from '../../api/client';
import { resolveWorkspaceRef } from '../../api/workspaceRef';
import { cliVersion } from '../../pkg';
import type { TopicTranscript } from './atif';
import { toAtif } from './atif';
import { toTopicJson } from './json';

export function registerTopicExportCommand(topic: Command) {
  topic
    .command('export <id>')
    .description(
      'Export text-only topic interactions as an ATIF trajectory (single agent, no threads or branches)',
    )
    .addOption(
      new Option(
        '--format <format>',
        'Export format. json keeps all branches and subtopics, with references to visible attachments',
      )
        .choices(['atif', 'json'])
        .default('atif'),
    )
    .option('-o, --output <path>', 'Write to a file instead of stdout (use - for stdout)')
    .option('--workspace <id|slug>', 'Read the topic from this workspace')
    .action(
      async (
        id: string,
        options: { format: 'atif' | 'json'; output?: string; workspace?: string },
      ) => {
        const client = await getTrpcClient(await resolveWorkspaceRef(options.workspace));
        let transcript: TopicTranscript | undefined;
        const items: TopicTranscript['items'] = [];
        const json = options.format === 'json';
        const ids = new Set<string>();
        do {
          const page = await client.topic.getTopicTranscript.query({
            ...(json && { includeFiles: true }),
            includeMessages: true,
            limit: 500,
            offset: items.length,
            topicId: id,
          });
          if (transcript && page.total !== transcript.total) {
            throw new Error('Topic changed during export. Retry after the run finishes.');
          }
          transcript ??= page;
          for (const row of page.items) {
            if (json && ids.has(row.id))
              throw new Error('Topic changed during export. Retry after the run finishes.');
            ids.add(row.id);
            items.push(row);
          }
          if (page.items.length === 0 && items.length < (transcript.total ?? 0)) {
            throw new Error(
              'Topic transcript ended before all messages were retrieved. Retry export.',
            );
          }
        } while (items.length < (transcript.total ?? 0));
        const data = { ...transcript, items };
        const output = `${JSON.stringify(json ? toTopicJson(data) : toAtif(data, cliVersion), null, 2)}\n`;
        if (options.output && options.output !== '-') {
          await writeFile(
            options.output,
            output,
            json ? { encoding: 'utf8', mode: 0o600 } : 'utf8',
          );
        } else {
          process.stdout.write(output);
        }
      },
    );
}
