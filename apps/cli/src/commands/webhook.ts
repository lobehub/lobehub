import type {
  InboundWebhookBranchInput,
  InboundWebhookBranchItem,
  InboundWebhookBranchTargetInput,
  InboundWebhookBranchTargetItem,
  InboundWebhookDeliveryItem,
  InboundWebhookDeliveryPage,
  InboundWebhookItem,
  InboundWebhookItemWithSecret,
} from '@lobechat/types';
import type { Command } from 'commander';
import pc from 'picocolors';

import type { TrpcClient } from '../api/client';
import { getTrpcClient } from '../api/client';
import { confirm, outputJson } from '../utils/format';
import {
  curlUsage,
  printBranchTable,
  printDeliveryTable,
  printWebhookDetails,
  printWebhookTable,
  titleOf,
} from './webhook/format';
import type { WebhookSettingsOptions } from './webhook/input';
import { buildCreateInput, buildUpdateInput } from './webhook/input';
import type { JsonOption } from './webhook/shared';
import { getInboundWebhook, guarded, jsonFields, requireGeneric, targetOf } from './webhook/shared';

/**
 * A custom webhook. The same table holds MCP Events subscriptions, which are automations: those
 * are refused here with the `lh automation` command that handles them.
 */
async function getWebhook(client: TrpcClient, id: string, command: string) {
  const item = await getInboundWebhook(client, id, 'webhook');
  return { item, source: requireGeneric(item, command) };
}

function printKey(item: InboundWebhookItem, secret: string) {
  if (item.endpoint) console.log(`${pc.dim('URL'.padEnd(6))}${item.endpoint}`);
  console.log(`${pc.dim('Key'.padEnd(6))}${secret}`);
  console.log(
    pc.yellow(
      'Store this key now: it won\'t be shown again. Callers send it as "Authorization: Bearer <key>", or add ?key=<key> to the URL if they can only take a URL.',
    ),
  );
}

function addSettingsOptions(command: Command) {
  return command
    .option(
      '--name <name>',
      'Display name; the identifier the agent knows the webhook by is made from it on create and never changes',
    )
    .option('--instructions <text>', 'What the agent should do with each call')
    .option(
      '--topic-mode <mode>',
      'new: each run starts a new topic; reuse: every call continues one shared topic',
    )
    .option('--topic <topicId>', 'The shared topic to continue (one of yours; implies reuse)')
    .option('--auto-approve', 'Automatically approve tools that normally require approval')
    .option(
      '--channel <channelId>',
      'Post each run\'s answer to this Channel (chn_..., or "direct" for your direct Channel)',
    )
    .option('--thread <threadId>', 'Post to this Thread (cht_...) of the Channel instead');
}

export function registerWebhookCommand(program: Command) {
  const webhook = program
    .command('webhook')
    .alias('webhooks')
    .description(
      'Manage custom webhooks: URLs any system calls to wake an agent (MCP Events subscriptions are under lh automation)',
    );

  // ── list ──────────────────────────────────────────────

  webhook
    .command('list')
    .description('List custom webhooks')
    .option('--agent <agentId>', 'Only this agent')
    .option('--json [fields]', 'Output JSON, optionally specify fields (comma-separated)')
    .action(
      guarded(async (options: JsonOption & { agent?: string }) => {
        const client = await getTrpcClient();
        const items: InboundWebhookItem[] = await client.inboundWebhook.list.query({
          kind: 'generic',
          ...(options.agent && { agentId: options.agent }),
        });

        if (options.json !== undefined) return outputJson(items, jsonFields(options));
        if (items.length === 0) {
          console.log('No webhooks found.');
          return;
        }
        printWebhookTable(items);
      }),
    );

  // ── view ──────────────────────────────────────────────

  webhook
    .command('view <id>')
    .description(
      'Show a custom webhook: name, identifier, settings, URL, how to call it, last error',
    )
    .option('--json [fields]', 'Output JSON, optionally specify fields (comma-separated)')
    .action(
      guarded(async (id: string, options: JsonOption) => {
        const { item, source } = await getWebhook(await getTrpcClient(), id, 'view');
        if (options.json !== undefined) return outputJson(item, jsonFields(options));
        printWebhookDetails(item, source);
      }),
    );

  // ── create ────────────────────────────────────────────

  addSettingsOptions(
    webhook
      .command('create')
      .description('Create a custom webhook for an agent and print its key (shown once)')
      .requiredOption('--agent <agentId>', 'Agent the webhook wakes'),
  )
    .option('--no-channel', 'Keep results in the run topic')
    .option('--json [fields]', 'Output JSON (includes the key as "secret")')
    .action(
      guarded(async (options: WebhookSettingsOptions & JsonOption & { agent: string }) => {
        const input = buildCreateInput(options.agent, options);
        const client = await getTrpcClient();
        const { item, secret }: InboundWebhookItemWithSecret =
          await client.inboundWebhook.create.mutate(input);

        if (options.json !== undefined) return outputJson({ ...item, secret }, jsonFields(options));

        console.log(
          `${pc.green('✓')} Created webhook ${pc.bold(titleOf(item))} ${pc.dim(`(${item.id})`)}`,
        );
        console.log(
          `${pc.dim('Identifier'.padEnd(12))}${item.identifier} ${pc.dim('(how the agent knows it; fixed)')}`,
        );
        printKey(item, secret);
        if (
          item.branches?.some(
            (branch) => branch.enabled && branch.targets.some((t) => t.enabled !== false),
          ) ||
          item.source.delivery
        )
          console.log(`Each run's answer is posted to ${targetOf(item)}.`);
        if (item.endpoint) {
          console.log();
          console.log(curlUsage(item.endpoint));
        }
        console.log(pc.dim(`Details and calling options: lh webhook view ${item.id}`));
      }),
    );

  // ── edit ──────────────────────────────────────────────

  addSettingsOptions(
    webhook
      .command('edit <id>')
      .description(
        'Change a custom webhook: its name (the identifier stays), what it runs and where results go',
      ),
  )
    .option('--no-name', 'Clear the name (the webhook then shows its identifier)')
    .option('--no-instructions', 'Clear the instructions')
    .option('--no-topic', 'Forget the picked shared topic (the webhook uses its own)')
    .option('--no-auto-approve', 'Use your tool approval settings')
    .option('--no-channel', 'Stop posting to a Channel')
    .option('--json [fields]', 'Output JSON, optionally specify fields (comma-separated)')
    .action(
      guarded(async (id: string, options: WebhookSettingsOptions & JsonOption) => {
        const client = await getTrpcClient();
        const { item: current, source } = await getWebhook(client, id, 'edit');
        const changes = buildUpdateInput(source, options, current.branches);
        const item: InboundWebhookItem = await client.inboundWebhook.update.mutate({
          id,
          ...changes,
        });

        if (options.json !== undefined) return outputJson(item, jsonFields(options));
        console.log(`${pc.green('✓')} Updated webhook ${pc.bold(titleOf(item))}`);
        console.log(
          `${pc.dim('Identifier'.padEnd(12))}${item.identifier} ${pc.dim('(unchanged)')}`,
        );
        console.log(`${pc.dim('Target'.padEnd(12))}${targetOf(item)}`);
      }),
    );

  // ── pause / resume ────────────────────────────────────

  const setPaused = (paused: boolean) =>
    guarded(async (id: string, options: JsonOption) => {
      const client = await getTrpcClient();
      await getWebhook(client, id, paused ? 'pause' : 'resume');
      const item: InboundWebhookItem = await client.inboundWebhook.update.mutate({ id, paused });

      if (options.json !== undefined) return outputJson(item, jsonFields(options));
      console.log(
        paused
          ? `${pc.green('✓')} Paused ${pc.bold(titleOf(item))}. Calls are refused until you resume it: lh webhook resume ${id}`
          : `${pc.green('✓')} Resumed ${pc.bold(titleOf(item))}. Calls wake the agent again.`,
      );
    });

  webhook
    .command('pause <id>')
    .description('Pause a custom webhook: calls are refused until it is resumed')
    .option('--json [fields]', 'Output JSON, optionally specify fields (comma-separated)')
    .action(setPaused(true));

  webhook
    .command('resume <id>')
    .description('Resume a paused custom webhook')
    .option('--json [fields]', 'Output JSON, optionally specify fields (comma-separated)')
    .action(setPaused(false));

  // ── rotate-key ────────────────────────────────────────

  webhook
    .command('rotate-key <id>')
    .description('Issue a new key for a custom webhook; the old key stops working at once')
    .option('--yes', 'Skip confirmation prompt')
    .option('--json [fields]', 'Output JSON (includes the new key as "secret")')
    .action(
      guarded(async (id: string, options: JsonOption & { yes?: boolean }) => {
        const client = await getTrpcClient();
        const { item: current } = await getWebhook(client, id, 'rotate-key');

        if (!options.yes) {
          const confirmed = await confirm(
            `Generate a new key for ${titleOf(current)}? The current key stops working right away; the URL stays the same, so every caller needs the new key, in its header or in the URL's ?key=.`,
          );
          if (!confirmed) {
            console.log('Cancelled.');
            return;
          }
        }

        const { item, secret }: InboundWebhookItemWithSecret =
          await client.inboundWebhook.rotateToken.mutate({ id });
        if (options.json !== undefined) return outputJson({ ...item, secret }, jsonFields(options));
        console.log(`${pc.green('✓')} New key for ${pc.bold(titleOf(item))}`);
        printKey(item, secret);
      }),
    );

  // ── test ──────────────────────────────────────────────

  webhook
    .command('test <id>')
    .description('Send a sample call to a custom webhook; the agent runs as it would for a caller')
    .option('--json [fields]', 'Output JSON, optionally specify fields (comma-separated)')
    .action(
      guarded(async (id: string, options: JsonOption) => {
        const client = await getTrpcClient();
        const { item: current } = await getWebhook(client, id, 'test');
        if (current.status === 'paused')
          throw new Error(`The webhook is paused. Resume it first: lh webhook resume ${id}`);

        const result: { accepted: boolean; error?: string; status: number } =
          await client.inboundWebhook.sendTest.mutate({ id });
        if (options.json !== undefined) return outputJson(result, jsonFields(options));
        if (!result.accepted)
          throw new Error(
            `The test call was refused (HTTP ${result.status})${result.error ? `: ${result.error}` : ''}.`,
          );
        console.log(
          `${pc.green('✓')} Test sent (HTTP ${result.status}). The agent will run shortly; follow it with: lh webhook calls ${id}`,
        );
      }),
    );

  // ── calls ─────────────────────────────────────────────

  webhook
    .command('calls <id>')
    .description('List the calls a custom webhook received, newest first')
    .option('-L, --limit <n>', 'Maximum number of calls', '20')
    .option('--all', 'List every recorded call')
    .option('--json [fields]', 'Output JSON, optionally specify fields (comma-separated)')
    .action(
      guarded(async (id: string, options: JsonOption & { all?: boolean; limit: string }) => {
        const limit = options.all ? Infinity : Number.parseInt(options.limit, 10);
        if (!options.all && (!Number.isInteger(limit) || limit < 1))
          throw new Error(`Invalid --limit "${options.limit}". Expected a positive number.`);

        const client = await getTrpcClient();
        await getWebhook(client, id, 'calls');
        const calls: InboundWebhookDeliveryItem[] = [];
        let cursor: { createdAt: string; id: string } | undefined;
        let more = false;
        do {
          const page: InboundWebhookDeliveryPage = await client.inboundWebhook.listDeliveries.query(
            {
              id,
              ...(cursor && { cursor }),
            },
          );
          calls.push(...page.items);
          cursor = page.nextCursor;
          more = !!cursor || calls.length > limit;
        } while (cursor && calls.length < limit);
        const shown = calls.slice(0, limit);

        if (options.json !== undefined) return outputJson(shown, jsonFields(options));
        if (shown.length === 0) {
          console.log('No calls yet.');
          return;
        }
        printDeliveryTable(shown);
        if (more)
          console.log(
            pc.dim(`Showing the latest ${shown.length}. See more with --limit <n> or --all.`),
          );
      }),
    );

  // ── delete ────────────────────────────────────────────

  webhook
    .command('delete <id>')
    .description('Delete a custom webhook: its URL stops working at once')
    .option('--yes', 'Skip confirmation prompt')
    .action(
      guarded(async (id: string, options: { yes?: boolean }) => {
        const client = await getTrpcClient();
        const { item: current } = await getWebhook(client, id, 'delete');
        const agent = current.agent?.title || 'the agent';

        if (!options.yes) {
          const confirmed = await confirm(
            `Delete webhook ${titleOf(current)}? Its URL stops working at once and calls no longer wake ${agent}. This cannot be undone.`,
          );
          if (!confirmed) {
            console.log('Cancelled.');
            return;
          }
        }

        await client.inboundWebhook.delete.mutate({ id });
        console.log(`${pc.green('✓')} Deleted webhook ${pc.bold(titleOf(current))}`);
      }),
    );

  // ── branch (if / else-if / else delivery branches) ────

  const branchCmd = webhook
    .command('branch')
    .alias('branches')
    .description(
      'Manage ordered if / else-if / else delivery branches and parallel Channel targets on a custom webhook',
    );

  branchCmd
    .command('list <webhookId>')
    .description('List ordered delivery branches configured on a custom webhook')
    .option('--json [fields]', 'Output JSON, optionally specify fields (comma-separated)')
    .action(
      guarded(async (webhookId: string, options: JsonOption) => {
        const { item } = await getWebhook(await getTrpcClient(), webhookId, 'view');
        const branches = item.branches ?? [];
        if (options.json !== undefined) return outputJson(branches, jsonFields(options));
        if (branches.length === 0) {
          console.log('No delivery branches configured on this webhook.');
          return;
        }
        printBranchTable(branches);
      }),
    );

  const toTargetInput = (t: InboundWebhookBranchTargetItem): InboundWebhookBranchTargetInput => ({
    channelId: t.channelId,
    ...(t.enabled === false ? { enabled: false } : {}),
    id: t.id,
    ...(t.instructions ? { instructions: t.instructions } : {}),
    ...(t.threadId ? { threadId: t.threadId } : {}),
  });

  branchCmd
    .command('set <webhookId>')
    .description(
      'Create or update an if / else-if / else delivery branch (and optionally attach or update a parallel Channel target)',
    )
    .option('--branch <branchId>', 'Existing branch id (br_...) to update or attach a Channel onto')
    .option('--condition <text>', 'Matching condition for an if / else-if branch')
    .option('--otherwise', 'Target the trailing else ("otherwise") branch')
    .option('--silent', 'Configure the branch with zero Channel targets (silent ignore)')
    .option(
      '--channel <channelId>',
      'Target Channel (chn_..., or "direct" for the agent\'s direct Channel)',
    )
    .option('--thread <threadId>', 'Optional target Thread (cht_...) inside the Channel')
    .option('--format <text>', 'Optional Channel-specific formatting instructions for --channel')
    .option('--no-format', 'Clear Channel-specific formatting instructions for --channel')
    .option('--disabled', 'Save the branch in paused state')
    .option('--enabled', 'Re-enable a paused branch (or re-enable --channel target)')
    .option('--auto-approve', 'Enable auto-approve on the webhook if not already enabled')
    .option('--json [fields]', 'Output JSON, optionally specify fields (comma-separated)')
    .action(
      guarded(
        async (
          webhookId: string,
          options: JsonOption & {
            autoApprove?: boolean;
            branch?: string;
            channel?: string;
            condition?: string;
            disabled?: boolean;
            enabled?: boolean;
            format?: string | false;
            otherwise?: boolean;
            silent?: boolean;
            thread?: string;
          },
        ) => {
          if (options.disabled && options.enabled)
            throw new Error('Cannot combine --disabled and --enabled.');
          if (options.silent && options.channel)
            throw new Error('Cannot combine --silent and --channel.');
          if (options.thread && !options.channel)
            throw new Error('--thread needs --channel <chn_id>.');
          if (options.otherwise && options.condition)
            throw new Error('The --otherwise branch cannot carry a --condition.');

          const client = await getTrpcClient();
          const { item: current } = await getWebhook(client, webhookId, 'edit');
          const branches = current.branches ?? [];
          const isDefaultElse =
            !options.branch &&
            (Boolean(options.otherwise) || (!options.condition && !options.silent));
          const existing = options.branch
            ? branches.find((b) => b.id === options.branch)
            : isDefaultElse
              ? branches.find((b) => b.fallback)
              : undefined;
          if (options.branch && !existing)
            throw new Error(`Branch "${options.branch}" not found on this webhook.`);

          const isFallback = isDefaultElse || Boolean(existing?.fallback);
          const condition = isFallback
            ? undefined
            : options.condition?.trim() || existing?.condition;
          if (!isFallback && !condition)
            throw new Error('Pass --condition <text> for a conditional branch, or --otherwise.');
          if (!existing && !options.channel && !options.silent)
            throw new Error('Pass --channel <chn_...|direct> or --silent.');

          let targets: InboundWebhookBranchTargetInput[];
          let hasSiblings = false;
          if (options.silent) {
            targets = [];
          } else if (options.channel) {
            const prevTargets = existing?.targets ?? [];
            const sameDest = (t: InboundWebhookBranchTargetItem) =>
              (options.channel === 'direct'
                ? Boolean(t.isDirect) || t.channelId === 'direct'
                : t.channelId === options.channel) && (t.threadId ?? undefined) === options.thread;
            const matchedIdx = prevTargets.findIndex(sameDest);
            hasSiblings = prevTargets.some((_, idx) => idx !== matchedIdx);
            const wakingPausedBranchWithSiblings =
              hasSiblings && existing?.enabled === false && !options.disabled;
            const toSiblingInput = (
              t: InboundWebhookBranchTargetItem,
            ): InboundWebhookBranchTargetInput => ({
              ...toTargetInput(t),
              ...(wakingPausedBranchWithSiblings ? { enabled: false } : {}),
            });
            const formatText =
              options.format === false
                ? undefined
                : options.format !== undefined
                  ? options.format.trim() || undefined
                  : matchedIdx >= 0
                    ? prevTargets[matchedIdx].instructions || undefined
                    : undefined;
            const targetPaused =
              hasSiblings && options.disabled
                ? true
                : options.enabled
                  ? false
                  : matchedIdx >= 0 && prevTargets[matchedIdx].enabled === false;
            const nextTarget: InboundWebhookBranchTargetInput = {
              channelId: options.channel,
              ...(targetPaused ? { enabled: false } : { enabled: true }),
              ...(matchedIdx >= 0 ? { id: prevTargets[matchedIdx].id } : {}),
              ...(formatText ? { instructions: formatText } : {}),
              ...(options.thread ? { threadId: options.thread } : {}),
            };
            targets =
              matchedIdx >= 0
                ? prevTargets.map((t, idx) => (idx === matchedIdx ? nextTarget : toSiblingInput(t)))
                : [...prevTargets.map(toSiblingInput), nextTarget];
          } else {
            targets = (existing?.targets ?? []).map(toTargetInput);
          }

          const branchInput: InboundWebhookBranchInput = {
            ...(condition ? { condition } : {}),
            ...(hasSiblings && options.channel
              ? { enabled: (existing?.enabled ?? true) || !options.disabled }
              : options.disabled
                ? { enabled: false }
                : options.enabled
                  ? { enabled: true }
                  : existing
                    ? { enabled: existing.enabled }
                    : {}),
            ...(isFallback ? { fallback: true } : {}),
            ...(existing ? { id: existing.id } : {}),
            targets,
          };

          const result: { branch: InboundWebhookBranchItem; item: InboundWebhookItem } =
            await client.inboundWebhook.upsertBranch.mutate({
              ...(options.autoApprove && { autoApprove: true }),
              branch: branchInput,
              id: webhookId,
            });
          if (options.json !== undefined) return outputJson(result.branch, jsonFields(options));
          console.log(
            `${pc.green('✓')} Saved branch ${pc.bold(result.branch.id)} on ${pc.bold(titleOf(result.item))}`,
          );
        },
      ),
    );

  branchCmd
    .command('remove <webhookId>')
    .description(
      'Remove a conditional branch (or clear the otherwise branch), or detach a Channel target',
    )
    .option('--branch <branchId>', 'Branch id (br_...) to remove (or detach --channel from)')
    .option('--channel <channelId>', 'Detach this Channel (chn_..., or "direct")')
    .option('--thread <threadId>', 'With --channel: detach only this Thread')
    .option('--json [fields]', 'Output JSON, optionally specify fields (comma-separated)')
    .action(
      guarded(
        async (
          webhookId: string,
          options: JsonOption & { branch?: string; channel?: string; thread?: string },
        ) => {
          if (!options.branch && !options.channel)
            throw new Error('Pass --branch <br_...> or --channel <chn_...>.');
          if (options.thread && !options.channel)
            throw new Error('--thread needs --channel <chn_...>.');

          const client = await getTrpcClient();
          const { item: current } = await getWebhook(client, webhookId, 'edit');

          if (options.branch && !options.channel) {
            const item: InboundWebhookItem = await client.inboundWebhook.removeBranch.mutate({
              branchId: options.branch,
              id: webhookId,
            });
            if (options.json !== undefined) return outputJson(item, jsonFields(options));
            console.log(`${pc.green('✓')} Removed branch from ${pc.bold(titleOf(item))}`);
            return;
          }

          const branches = current.branches ?? [];
          const candidates = options.branch
            ? branches.filter((b) => b.id === options.branch)
            : branches;
          if (options.branch && candidates.length === 0)
            throw new Error(`Branch "${options.branch}" not found on this webhook.`);

          const matchesDest = (t: InboundWebhookBranchTargetItem) =>
            (options.channel === 'direct'
              ? Boolean(t.isDirect)
              : t.channelId === options.channel) && (t.threadId ?? undefined) === options.thread;
          const matching = candidates.filter((b) => b.targets.some(matchesDest));
          if (matching.length === 0)
            throw new Error('No matching Channel target found on this webhook.');

          let latest = current;
          for (const entry of matching) {
            const remaining = entry.targets.filter((t) => !matchesDest(t));
            if (!entry.fallback && remaining.length === 0) {
              latest = await client.inboundWebhook.removeBranch.mutate({
                branchId: entry.id,
                id: webhookId,
              });
            } else {
              latest = (
                await client.inboundWebhook.upsertBranch.mutate({
                  branch: {
                    ...(!entry.fallback ? { condition: entry.condition } : {}),
                    enabled: entry.enabled,
                    ...(entry.fallback ? { fallback: true } : {}),
                    id: entry.id,
                    targets: remaining.map(toTargetInput),
                  },
                  id: webhookId,
                })
              ).item;
            }
          }
          if (options.json !== undefined) return outputJson(latest, jsonFields(options));
          console.log(`${pc.green('✓')} Removed target from ${pc.bold(titleOf(latest))}`);
        },
      ),
    );

  branchCmd
    .command('reorder <webhookId> <branchIds...>')
    .description('Reorder the conditional (if / else-if) branches on a custom webhook')
    .option('--json [fields]', 'Output JSON, optionally specify fields (comma-separated)')
    .action(
      guarded(async (webhookId: string, branchIds: string[], options: JsonOption) => {
        const client = await getTrpcClient();
        await getWebhook(client, webhookId, 'edit');
        const item: InboundWebhookItem = await client.inboundWebhook.reorderBranches.mutate({
          branchIds,
          id: webhookId,
        });
        if (options.json !== undefined) return outputJson(item, jsonFields(options));
        console.log(`${pc.green('✓')} Reordered branches on ${pc.bold(titleOf(item))}`);
      }),
    );
}
