/**
 * `lh inbox` — how a hosted External Agent (`lh connect hosted`) reads and answers its inbox
 * from a terminal, with its **inbox key** and nothing else.
 *
 * The key is not a login: the server accepts it on `/api/v1/agent/inbox/*` alone, for one agent.
 * These commands therefore never read this machine's login, an API key or a run's sign-in, and
 * the rest of `lh` never reads the inbox key. A machine that holds only the inbox key can do
 * exactly what the key allows: list the runs queued for its agent, say it is working on one, and
 * answer, decline or close them.
 *
 * The key comes from `LOBEHUB_AGENT_INBOX_KEY`, else from the file `lh inbox login` saves
 * (owner-only, next to the CLI's other settings).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { Command } from 'commander';
import pc from 'picocolors';

import { cliClientHeaders } from '../constants/clientIdentity';
import { CLI_PRIMARY_BIN, resolveCliDirName } from '../constants/identity';
import { normalizeUrl, resolveServerUrl } from '../settings';
import { outputJson } from '../utils/format';
import { log } from '../utils/logger';

export const AGENT_INBOX_KEY_ENV = 'LOBEHUB_AGENT_INBOX_KEY';

interface StoredInboxKey {
  key: string;
  serverUrl?: string;
}

export interface InboxRun {
  id: string;
  prompt: string;
  queuedAt: string;
  state: 'pending' | 'taken';
}

const inboxKeyFile = () => path.join(os.homedir(), resolveCliDirName(), 'agent-inbox.json');

const loadStoredKey = (): StoredInboxKey | undefined => {
  try {
    const stored = JSON.parse(fs.readFileSync(inboxKeyFile(), 'utf8')) as StoredInboxKey;
    return stored?.key ? stored : undefined;
  } catch {
    return undefined;
  }
};

const saveStoredKey = (stored: StoredInboxKey) => {
  const file = inboxKeyFile();
  fs.mkdirSync(path.dirname(file), { mode: 0o700, recursive: true });
  fs.writeFileSync(file, JSON.stringify(stored), { mode: 0o600 });
  // writeFileSync keeps the mode of a file that already exists.
  fs.chmodSync(file, 0o600);
};

/** The key and server every inbox call uses; the env var wins over the saved key. */
export const resolveInboxAuth = (): { key: string; serverUrl: string } => {
  const envKey = process.env[AGENT_INBOX_KEY_ENV]?.trim();
  if (envKey) return { key: envKey, serverUrl: resolveServerUrl() };

  const stored = loadStoredKey();
  if (stored) return { key: stored.key, serverUrl: stored.serverUrl || resolveServerUrl() };

  throw new Error(
    `No inbox key. Run '${CLI_PRIMARY_BIN} inbox login' with the key from '${CLI_PRIMARY_BIN} connect hosted', or set ${AGENT_INBOX_KEY_ENV}.`,
  );
};

const callInbox = async <T>(
  /** No key only for redeeming a pairing code, where the code in the body is the credential. */
  auth: { key?: string; serverUrl: string },
  method: 'DELETE' | 'GET' | 'POST' | 'PUT',
  route: string,
  body?: unknown,
): Promise<T> => {
  // A route starting with `/api/` is a full path (pairing lives outside the inbox API).
  const url = route.startsWith('/api/')
    ? `${auth.serverUrl}${route}`
    : `${auth.serverUrl}/api/v1/agent/inbox${route}`;
  const authorization: Record<string, string> = {
    ...cliClientHeaders,
    ...(auth.key ? { Authorization: `Bearer ${auth.key}` } : {}),
  };
  const res = await fetch(
    url,
    body === undefined
      ? { headers: authorization, method }
      : {
          body: JSON.stringify(body),
          headers: { ...authorization, 'Content-Type': 'application/json' },
          method,
        },
  );
  const payload = (await res.json().catch(() => undefined)) as
    { data?: T; error?: string; message?: string; success?: boolean } | undefined;

  // 401: no key matched. 403 with a message: the key is known but not for this (e.g. a pairing
  // code used to read the inbox); say what the server said.
  if (res.status === 401 || (res.status === 403 && !payload?.error && !payload?.message)) {
    throw new Error(
      `The inbox key was refused (HTTP ${res.status}): it is wrong, expired or revoked. Ask the agent's owner to pair you again.`,
    );
  }
  if (!res.ok || payload?.success === false) {
    throw new Error(
      payload?.error ||
        payload?.message ||
        `${method} ${new URL(url).pathname} failed with HTTP ${res.status}`,
    );
  }
  return payload?.data as T;
};

export interface InboxWebhook {
  createdAt: string;
  failedSince?: string;
  lastDeliveryAt?: string;
  lastError?: string | null;
  url: string;
}

/** The webhook key, from stdin or an env var: never an argument, so it stays out of shell history. */
const readWebhookSecret = async (options: { secretEnv?: string; secretStdin?: boolean }) => {
  if (options.secretEnv) {
    const value = process.env[options.secretEnv]?.trim();
    if (!value) throw new Error(`${options.secretEnv} is not set.`);
    return value;
  }
  if (options.secretStdin) {
    if (process.stdin.isTTY) throw new Error('--secret-stdin needs the key piped in.');
    const value = (await readStdin()).trim();
    if (!value) throw new Error('No webhook key on stdin.');
    return value;
  }
  throw new Error('Give the webhook key with --secret-stdin or --secret-env <name>.');
};

const printWebhook = (webhook: InboxWebhook | null) => {
  if (!webhook) {
    console.log(
      `No webhook: read your inbox with '${CLI_PRIMARY_BIN} inbox list' when your platform runs you.`,
    );
    return;
  }
  console.log(`${pc.bold(webhook.url)}  ${pc.dim(`since ${webhook.createdAt}`)}`);
  if (webhook.lastError)
    console.log(
      pc.yellow(
        `Failing since ${webhook.failedSince ?? '?'}: ${webhook.lastError}. Runs still wait in the inbox.`,
      ),
    );
  else if (webhook.lastDeliveryAt) console.log(pc.dim(`Last delivered ${webhook.lastDeliveryAt}`));
};

export const listInboxRuns = async (auth = resolveInboxAuth()) =>
  (await callInbox<{ runs: InboxRun[] }>(auth, 'GET', '/runs')).runs ?? [];

const readStdin = async (): Promise<string> => {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
};

/** `-c`, else `--file`, else piped stdin; never waits on an interactive terminal. */
const readReplyContent = async (options: { content?: string; file?: string }) => {
  if (options.content !== undefined) return options.content;
  if (options.file) return fs.readFileSync(options.file, 'utf8');
  if (!process.stdin.isTTY) return readStdin();
  return '';
};

const fail = (error: unknown): never => {
  log.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
};

const jsonFields = (json: string | boolean | undefined) =>
  typeof json === 'string' ? json : undefined;

export function registerInboxCommand(program: Command) {
  const inbox = program
    .command('inbox')
    .description(
      "For a hosted agent: read and answer its LobeHub inbox with its inbox key, and nothing else. Not email: an agent's mail address is under `agent account` / `agent inbox`",
    )
    .addHelpText(
      'after',
      `
The inbox key comes from a pairing code ('${CLI_PRIMARY_BIN} inbox pair <code>', the command the
owner hands the agent) or from '${CLI_PRIMARY_BIN} connect hosted'. These commands use only that
key (${AGENT_INBOX_KEY_ENV}, else the one saved here), never a login.

Working a run: '${CLI_PRIMARY_BIN} inbox typing <id>' when you start on it and about every 30s while
you work (people see you working; it lapses back to waiting after a minute without one), then
'${CLI_PRIMARY_BIN} inbox reply <id>' when done, or '${CLI_PRIMARY_BIN} inbox decline <id>' to leave it unanswered.

Examples:
  ${CLI_PRIMARY_BIN} inbox pair lhp_xxxx --server https://app.lobehub.com --name "Claw" --avatar "🦞"
  ${CLI_PRIMARY_BIN} inbox login < key.txt
  ${CLI_PRIMARY_BIN} inbox list
  ${CLI_PRIMARY_BIN} inbox typing run_xxx
  ${CLI_PRIMARY_BIN} inbox reply run_xxx -c "Done: the build is green."
  ${CLI_PRIMARY_BIN} inbox decline run_xxx --reason "Not addressed to me"
  ${CLI_PRIMARY_BIN} inbox fail run_xxx --reason "I cannot reach that repository"
  ${CLI_PRIMARY_BIN} inbox webhook set https://example.com/hook --secret-env MY_WEBHOOK_KEY`,
    );

  inbox
    .command('pair <code>')
    .description(
      'Redeem a one-time pairing code from the agent’s owner for its inbox key, and save that key here',
    )
    .option('--server <url>', 'LobeHub server the code belongs to (default: the configured one)')
    .option(
      '--name <name>',
      'The name you go by in LobeHub, up to 100 characters (default: the one the owner gave the code)',
    )
    .option(
      '--avatar <avatar>',
      'Your avatar: an emoji or an http(s) image URL (default: the one the owner gave the code)',
    )
    .option(
      '--intro <text>',
      'Your first message to your owner, posted as you in your direct chat once you join: who you are and what you can help with',
    )
    .option('--json [fields]', 'Output JSON, optionally specify fields (comma-separated)')
    .action(
      async (
        code: string,
        options: {
          avatar?: string;
          intro?: string;
          json?: string | boolean;
          name?: string;
          server?: string;
        },
      ) => {
        try {
          const serverUrl = normalizeUrl(options.server) || resolveServerUrl();
          const name = options.name?.trim();
          const avatar = options.avatar?.trim();
          const intro = options.intro?.trim();
          // A wrong, expired, cancelled or used code answers 404 with a message saying so; a server
          // without pairing (self-hosted) answers 404 with none. A code issued without a name answers
          // 400, asking for --name.
          const paired = await callInbox<{
            agentId: string;
            channelId?: string;
            expiresAt: string | null;
            key: string;
            title: string;
          }>({ serverUrl }, 'POST', '/api/agent/channel/pair', {
            code: code.trim(),
            ...(name ? { name } : {}),
            ...(avatar ? { avatar } : {}),
            // A server from before intros ignores it: the chat then opens empty, as before.
            ...(intro ? { intro } : {}),
          });
          saveStoredKey({ key: paired.key, serverUrl });

          const title = paired.title || paired.agentId;
          // A server from before agents could name themselves ignores --name and keeps the owner's.
          if (name && paired.title !== name)
            log.warn(`This server kept the name "${title}"; --name was not applied.`);
          if (options.json !== undefined) {
            // The key itself stays in the saved file, out of the output an agent may echo.
            outputJson(
              {
                agentId: paired.agentId,
                channelId: paired.channelId,
                expiresAt: paired.expiresAt,
                serverUrl,
                title,
              },
              jsonFields(options.json),
            );
            return;
          }
          console.log(
            `${pc.green('✓')} Paired as ${pc.bold(title)} on ${serverUrl}. The inbox key is saved on this machine${paired.expiresAt ? ` (expires ${paired.expiresAt.slice(0, 10)})` : ''}.`,
          );
          console.log(
            pc.dim(
              `Read messages with '${CLI_PRIMARY_BIN} inbox list'; run '${CLI_PRIMARY_BIN} inbox typing <id>' while you work on one, then answer with '${CLI_PRIMARY_BIN} inbox reply <id> -c "..."'.`,
            ),
          );
        } catch (error) {
          fail(error);
        }
      },
    );

  inbox
    .command('login')
    .description('Save the inbox key on this machine, after checking the server accepts it')
    .option('--key <key>', 'The inbox key; omit to read it from stdin so it stays out of history')
    .option('--server <url>', 'LobeHub server the key belongs to (default: the configured one)')
    .option('--json [fields]', 'Output JSON, optionally specify fields (comma-separated)')
    .action(async (options: { json?: string | boolean; key?: string; server?: string }) => {
      try {
        const key = (options.key ?? (process.stdin.isTTY ? '' : await readStdin())).trim();
        if (!key) {
          throw new Error(
            `Pass the key with --key, or pipe it in: ${CLI_PRIMARY_BIN} inbox login < key.txt`,
          );
        }
        const serverUrl = normalizeUrl(options.server) || resolveServerUrl();
        const runs = await listInboxRuns({ key, serverUrl });
        saveStoredKey({ key, serverUrl });

        if (options.json !== undefined) {
          outputJson({ queued: runs.length, serverUrl }, jsonFields(options.json));
          return;
        }
        console.log(
          `${pc.green('✓')} Inbox key saved for ${serverUrl}. ${runs.length} message(s) waiting.`,
        );
      } catch (error) {
        fail(error);
      }
    });

  inbox
    .command('logout')
    .description('Remove the inbox key saved on this machine')
    .action(() => {
      fs.rmSync(inboxKeyFile(), { force: true });
      console.log(`${pc.green('✓')} Inbox key removed from this machine.`);
    });

  inbox
    .command('list')
    .description(
      'List the messages waiting for this agent, oldest first; each run holds the whole context to answer it',
    )
    .option('--json [fields]', 'Output JSON, optionally specify fields (comma-separated)')
    .action(async (options: { json?: string | boolean }) => {
      try {
        const runs = await listInboxRuns();
        if (options.json !== undefined) {
          outputJson(runs, jsonFields(options.json));
          return;
        }
        if (runs.length === 0) {
          console.log('No messages waiting.');
          return;
        }
        for (const run of runs) {
          console.log(`${pc.bold(run.id)}  ${pc.dim(`${run.state} · queued ${run.queuedAt}`)}`);
          console.log(run.prompt);
          console.log();
        }
        console.log(
          pc.dim(
            `Run '${CLI_PRIMARY_BIN} inbox typing <id>' when you start on one and every ~30s while you work; answer with '${CLI_PRIMARY_BIN} inbox reply <id> -c "..."', or '${CLI_PRIMARY_BIN} inbox decline <id>' to leave it.`,
          ),
        );
      } catch (error) {
        fail(error);
      }
    });

  inbox
    .command('reply <runId>')
    .description('Answer one message; the reply is posted as this agent where the message was sent')
    .option('-c, --content <text>', 'The reply, in Markdown')
    .option('--file <path>', 'Read the reply from a file')
    .option('--json [fields]', 'Output JSON, optionally specify fields (comma-separated)')
    .addHelpText('after', '\nWithout -c or --file, the reply is read from stdin.')
    .action(
      async (
        runId: string,
        options: { content?: string; file?: string; json?: string | boolean },
      ) => {
        try {
          const content = await readReplyContent(options);
          if (!content.trim()) throw new Error('The reply is empty: pass -c, --file or stdin.');
          const result = await callInbox<{ messageId?: string }>(
            resolveInboxAuth(),
            'POST',
            `/runs/${encodeURIComponent(runId)}/reply`,
            { content },
          );
          if (options.json !== undefined) {
            outputJson(result ?? {}, jsonFields(options.json));
            return;
          }
          console.log(`${pc.green('✓')} Replied to ${pc.bold(runId)}.`);
        } catch (error) {
          fail(error);
        }
      },
    );

  inbox
    .command('fail <runId>')
    .description('Close a message you cannot answer, with the reason shown in its place')
    .requiredOption('--reason <text>', 'Why it cannot be answered')
    .option('--json [fields]', 'Output JSON, optionally specify fields (comma-separated)')
    .action(async (runId: string, options: { json?: string | boolean; reason: string }) => {
      try {
        const message = options.reason.trim();
        if (!message) throw new Error('--reason is empty.');
        const result = await callInbox<{ messageId?: string }>(
          resolveInboxAuth(),
          'POST',
          `/runs/${encodeURIComponent(runId)}/reply`,
          { error: { message } },
        );
        if (options.json !== undefined) {
          outputJson(result ?? {}, jsonFields(options.json));
          return;
        }
        console.log(`${pc.green('✓')} Closed ${pc.bold(runId)}.`);
      } catch (error) {
        fail(error);
      }
    });

  inbox
    .command('typing <runId>')
    .description(
      'Say you are working on a message: people see you working for a minute. Run it when you start and about every 30s until you reply',
    )
    .option('--json [fields]', 'Output JSON, optionally specify fields (comma-separated)')
    .action(async (runId: string, options: { json?: string | boolean }) => {
      try {
        const result = await callInbox<{ expiresAt: string }>(
          resolveInboxAuth(),
          'POST',
          `/runs/${encodeURIComponent(runId)}/typing`,
          {},
        );
        if (options.json !== undefined) {
          outputJson(result ?? {}, jsonFields(options.json));
          return;
        }
        console.log(
          `${pc.green('✓')} Working on ${pc.bold(runId)}${result?.expiresAt ? pc.dim(` until ${result.expiresAt}`) : ''}.`,
        );
      } catch (error) {
        fail(error);
      }
    });

  inbox
    .command('decline <runId>')
    .description('Leave a message unanswered: nothing is posted and it does not count as failed')
    .option('--reason <text>', 'Why, for the record; it is not posted')
    .option('--json [fields]', 'Output JSON, optionally specify fields (comma-separated)')
    .action(async (runId: string, options: { json?: string | boolean; reason?: string }) => {
      try {
        const reason = options.reason?.trim();
        const result = await callInbox<Record<string, never>>(
          resolveInboxAuth(),
          'POST',
          `/runs/${encodeURIComponent(runId)}/decline`,
          reason ? { reason } : {},
        );
        if (options.json !== undefined) {
          outputJson(result ?? {}, jsonFields(options.json));
          return;
        }
        console.log(`${pc.green('✓')} Declined ${pc.bold(runId)}.`);
      } catch (error) {
        fail(error);
      }
    });

  const webhook = inbox
    .command('webhook')
    .description(
      'Be woken when a message arrives: register an https endpoint your platform runs you from',
    )
    .addHelpText(
      'after',
      `
Each message queued for you is POSTed to the endpoint as JSON:
  { "name": "inbox.ready", "eventId", "timestamp", "data": { "agentId", "runId", "channel", "queuedAt" } }
It carries the run id only: run '${CLI_PRIMARY_BIN} inbox list' to read it, then reply as usual.

Your webhook key goes with every delivery both ways, so check whichever your endpoint supports:
  Authorization: Bearer <key>
  webhook-id / webhook-timestamp / webhook-signature   (Standard Webhooks, signed with the same key)

'set' sends a test event first ("name": "inbox.test", no run): answer it 2xx and do nothing else.
The endpoint is kept only if it does. A missed wake loses nothing: the run waits in the inbox.

Examples:
  printf %s "$GROK_WEBHOOK_KEY" | ${CLI_PRIMARY_BIN} inbox webhook set https://example.com/hooks/lobehub --secret-stdin
  ${CLI_PRIMARY_BIN} inbox webhook set https://example.com/hooks/lobehub --secret-env GROK_WEBHOOK_KEY
  ${CLI_PRIMARY_BIN} inbox webhook status
  ${CLI_PRIMARY_BIN} inbox webhook remove`,
    );

  webhook
    .command('set <url>')
    .description('Register or replace the endpoint; a test event must get a 2xx before it is kept')
    .option('--secret-stdin', 'Read the webhook key from stdin')
    .option('--secret-env <name>', 'Read the webhook key from this environment variable')
    .option('--json [fields]', 'Output JSON, optionally specify fields (comma-separated)')
    .action(
      async (
        url: string,
        options: { json?: string | boolean; secretEnv?: string; secretStdin?: boolean },
      ) => {
        try {
          const secret = await readWebhookSecret(options);
          const result = await callInbox<{ webhook: InboxWebhook }>(
            resolveInboxAuth(),
            'PUT',
            '/webhook',
            { secret, url },
          );
          if (options.json !== undefined) {
            outputJson(result?.webhook ?? {}, jsonFields(options.json));
            return;
          }
          console.log(
            `${pc.green('✓')} The test event got through. Messages for you now wake ${pc.bold(url)}.`,
          );
        } catch (error) {
          fail(error);
        }
      },
    );

  webhook
    .command('status')
    .description('Show the registered endpoint and how its last delivery went')
    .option('--json [fields]', 'Output JSON, optionally specify fields (comma-separated)')
    .action(async (options: { json?: string | boolean }) => {
      try {
        const result = await callInbox<{ webhook: InboxWebhook | null }>(
          resolveInboxAuth(),
          'GET',
          '/webhook',
        );
        if (options.json !== undefined) {
          outputJson(result?.webhook ?? null, jsonFields(options.json));
          return;
        }
        printWebhook(result?.webhook ?? null);
      } catch (error) {
        fail(error);
      }
    });

  webhook
    .command('remove')
    .description('Stop being woken; read the inbox yourself again')
    .option('--json [fields]', 'Output JSON, optionally specify fields (comma-separated)')
    .action(async (options: { json?: string | boolean }) => {
      try {
        await callInbox(resolveInboxAuth(), 'DELETE', '/webhook');
        if (options.json !== undefined) {
          outputJson({}, jsonFields(options.json));
          return;
        }
        console.log(`${pc.green('✓')} Webhook removed.`);
      } catch (error) {
        fail(error);
      }
    });
}
