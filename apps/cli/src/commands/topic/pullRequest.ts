import type { Command } from 'commander';
import pc from 'picocolors';

import { getTrpcClient } from '../../api/client';
import { resolveWorkspaceRef } from '../../api/workspaceRef';
import { outputJson } from '../../utils/format';
import { log } from '../../utils/logger';

interface LinkPullRequestOptions {
  json?: boolean;
  title?: string;
  topicId?: string;
  workspace?: string;
}

/**
 * Link a GitHub pull request to a topic by hand — the same entry the app uses
 * when a person pastes a PR link (`work.linkTopicPullRequest`, source `manual`).
 * The server records a `manual` link as vouched for, which can enable merge /
 * close on it, so the help text tells agents to link only PRs the user chose.
 */
export function registerTopicPullRequestCommands(topic: Command) {
  topic
    .command('link-pr <prUrl>')
    .description(
      [
        "Link a GitHub pull request to a topic, so it shows in the topic's pull requests.",
        'Defaults to the conversation you run in (LOBEHUB_TOPIC_ID). Linking a PR that was',
        'removed from the topic brings it back.',
        '',
        'The PR is linked as if you pasted it in the app, so it counts as vouched for: the app',
        'may offer merge / close on it. Agents: only link a PR the user named or asked to link.',
      ].join('\n'),
    )
    .option('--topic-id <id>', 'Topic to link to (defaults to LOBEHUB_TOPIC_ID)')
    .option('--title <title>', 'PR title to show until GitHub reports one')
    .option(
      '--workspace <id|slug>',
      "Workspace (overrides LOBEHUB_WORKSPACE_ID and 'workspace use')",
    )
    .option('--json', 'Output JSON')
    .action(async (prUrl: string, options: LinkPullRequestOptions) => {
      try {
        const topicId = options.topicId || process.env.LOBEHUB_TOPIC_ID;
        if (!topicId) {
          throw new Error(
            'No topic: pass --topic-id, or run inside a conversation (LOBEHUB_TOPIC_ID).',
          );
        }

        const client = await getTrpcClient(await resolveWorkspaceRef(options.workspace));
        const result = (await client.work.linkTopicPullRequest.mutate({
          source: 'manual',
          title: options.title,
          topicId,
          url: prUrl,
        })) as { identifier: string; linked: boolean };

        if (!result.linked) {
          throw new Error(
            `Could not link ${result.identifier} to ${topicId}: the topic was not found, or it kept changing. Try again.`,
          );
        }
        if (options.json) return outputJson({ ...result, topicId });
        console.log(`${pc.green('✓')} Linked ${pc.bold(result.identifier)} to ${topicId}.`);
      } catch (error) {
        log.error((error as Error).message);
        process.exit(1);
      }
    });
}
