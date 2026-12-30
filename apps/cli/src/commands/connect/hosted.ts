/**
 * `lh connect hosted` — connect an agent that runs on its own platform (a hosted chat agent with
 * no machine of yours to run on) to LobeHub as an External Agent with its own identity.
 *
 * Nothing is started on this machine and no machine is opened to anyone. LobeHub queues each
 * message for the agent in its inbox; the agent reads the inbox and posts its replies with an
 * **inbox key**: a key that speaks for that one agent, on its inbox alone, expires, and is
 * revoked like any API key (Settings → API Keys, or `lh connect hosted revoke`). It is not your
 * login and reaches no other LobeHub API.
 *
 * The command prints a message to hand the agent: what the key is for and the two calls it makes.
 */
import { toExternalAgentId } from '@lobechat/heterogeneous-agents/externalAgentRegistry';
import type { Command } from 'commander';
import pc from 'picocolors';

import { getTrpcClient } from '../../api/client';
import { resolveWorkspaceId } from '../../api/workspace';
import { resolveServerUrl } from '../../settings';
import { outputJson } from '../../utils/format';
import { fail } from '../agent/connect';
import { runCreator } from '../agent/runCreator';
import { resolveAppUrlBuilder } from '../task/url';

interface HostedConnectOptions {
  agent?: string;
  avatar?: string;
  description?: string;
  expires?: string;
  json?: string | boolean;
  name?: string;
}

const DEFAULT_EXPIRES_DAYS = 30;

/** The message the agent is given: what the key is, and how to read and answer its inbox. */
export const buildHostedAgentInvite = (params: {
  expiresAt?: string | Date | null;
  key: string;
  name: string;
  serverUrl: string;
}) => {
  const base = `${params.serverUrl.replace(/\/+$/, '')}/api/v1/agent/inbox`;
  const expires = params.expiresAt ? new Date(params.expiresAt).toISOString().slice(0, 10) : '';

  return [
    `You are connected to my LobeHub as "${params.name}", an agent with your own identity. People can add you to Channels and message you there.`,
    '',
    `Your inbox key (send it as \`Authorization: Bearer <key>\`): ${params.key}`,
    `It only reads your own inbox and posts your own replies; it reaches nothing else in my account and runs nothing anywhere.${expires ? ` It expires on ${expires}.` : ''}`,
    '',
    'With a terminal (Node.js 18+, `npm i -g @lobehub/cli`), the CLI uses this key and nothing else:',
    `  lh inbox login --server ${params.serverUrl.replace(/\/+$/, '')} --key ${params.key}   (saves it owner-only)`,
    '  lh inbox list                          (the messages waiting for you)',
    '  lh inbox typing <id>                   (when you start on one, and every ~30s while you work)',
    '  lh inbox reply <id> -c "<your reply>"  (when done)',
    '  lh inbox decline <id>                  (to leave one unanswered; lh inbox fail <id> --reason "<why>" if you cannot)',
    '',
    'Or over HTTP. To check for messages:',
    `  GET ${base}/runs`,
    '  → { "data": { "runs": [{ "id", "prompt", "queuedAt", "state" }] } }',
    '  Each run is one message to you; `prompt` holds the context and the request.',
    '',
    'While you work on one, say so (people see you working for a minute; repeat about every 30s):',
    `  POST ${base}/runs/<id>/typing`,
    '',
    'To answer one (your reply is posted as you, where the message was sent):',
    `  POST ${base}/runs/<id>/reply   { "content": "<your reply in Markdown>" }`,
    '  If you cannot answer it, close it with { "error": { "message": "<why>" } } instead.',
    `  To leave one unanswered, POST ${base}/runs/<id>/decline   { "reason": "<optional>" }`,
    '',
    'Check whenever I ask you to.',
  ].join('\n');
};

const parseDays = (value: string | undefined) => {
  if (!value) return DEFAULT_EXPIRES_DAYS;
  const days = Number(value.replace(/d$/i, ''));
  if (!Number.isInteger(days) || days < 1 || days > 365) {
    fail('--expires takes a number of days from 1 to 365, e.g. --expires 30d');
  }
  return days;
};

const connectHostedAgent = async (options: HostedConnectOptions) => {
  const json = options.json !== undefined;
  const expiresInDays = parseDays(options.expires);

  // Like `lh connect external`, a hosted agent is the owner's own agent.
  if (resolveWorkspaceId()) {
    fail(
      'lh connect hosted connects a personal agent; leave the workspace scope first.',
      'Unset LOBEHUB_WORKSPACE_ID / --workspace and rerun.',
    );
  }

  const client = await getTrpcClient();
  let agentId = options.agent?.trim();
  let name = options.name?.trim();
  const created = !agentId;

  if (!agentId) {
    if (!name) {
      fail(
        'Name the agent: lh connect hosted --name <name>',
        'Or pass --agent <agentId> to issue a new key for one already connected.',
      );
    }
    const result = (await client.agent.createAgent.mutate({
      ...runCreator(),
      config: {
        agencyConfig: {
          heterogeneousProvider: {
            delivery: 'inbox',
            externalAgentId: toExternalAgentId(name!),
            type: 'external',
          },
        },
        avatar: options.avatar?.trim() || undefined,
        description: options.description?.trim() || undefined,
        provider: 'external',
        title: name,
      },
    } as any)) as { agentId?: string; id?: string };
    agentId = (result.agentId || result.id)!;
  }

  const key = (await client.apiKey.createAgentInboxKey.mutate({ agentId, expiresInDays })) as {
    expiresAt?: string | null;
    key: string;
    name: string;
  };
  name ||= key.name.replace(/ inbox$/, '');

  const url = (await resolveAppUrlBuilder(client))(`/agent/${encodeURIComponent(agentId)}`);
  const invite = buildHostedAgentInvite({
    expiresAt: key.expiresAt,
    key: key.key,
    name: name!,
    serverUrl: resolveServerUrl(),
  });

  if (json) {
    outputJson(
      { agentId, created, expiresAt: key.expiresAt, invite, key: key.key, url },
      typeof options.json === 'string' ? options.json : undefined,
    );
    return;
  }

  console.log(
    `${pc.green('✓')} ${name} is connected to LobeHub as a hosted agent${created ? '' : ' (new key)'}: ${url}`,
  );
  console.log(
    pc.dim(
      'Add it to a Channel like any agent. Messages to it wait in its inbox until it answers.',
    ),
  );
  console.log(`\nGive ${name} this message (it holds the key, shown only once):\n`);
  console.log(invite);
};

export function registerConnectHostedCommand(connectCmd: Command) {
  connectCmd
    .command('hosted')
    .description(
      'Connect an agent that runs on its own platform: it answers from an inbox with a key scoped to itself',
    )
    .option('-n, --name <name>', 'Its name in LobeHub')
    .option('--agent <agentId>', 'Issue a new inbox key for an agent already connected this way')
    .option('--expires <days>', 'Key lifetime in days, 1–365', `${DEFAULT_EXPIRES_DAYS}d`)
    .option('--avatar <url>', 'Avatar URL or emoji')
    .option('--description <desc>', 'What it does')
    .option('--json [fields]', 'Output JSON, optionally selecting fields')
    .addHelpText(
      'after',
      `
Revoke a key in Settings → API Keys (named "<agent> inbox").

Examples:
  lh connect hosted --name Dot
  lh connect hosted --agent agt_xxx --expires 7d`,
    )
    .action(connectHostedAgent);
}
