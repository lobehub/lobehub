import type {
  GenericWebhookSource,
  InboundWebhookBranchItem,
  InboundWebhookBranchTargetItem,
  InboundWebhookDeliveryItem,
  InboundWebhookItem,
} from '@lobechat/types';
import pc from 'picocolors';

import { formatTimestamp, printTable, truncate } from '../../utils/format';
import {
  agentOf,
  describeError,
  detailLine as line,
  lastDeliveryOf,
  singleChannelTargetOf,
  statusText,
  targetOf,
} from './shared';

const DELIVERY_REASON_TEXT: Record<string, string> = {
  agent_start_failed: "The agent couldn't start; it will be retried",
  feature_disabled: 'Webhooks are turned off for this account',
  insufficient_budget: 'Not enough credits to run the agent',
  target_removed: 'The agent was removed',
  topic_busy: 'Waiting for the topic to finish its current run',
  wake_cap: 'Skipped: over 30 runs in 10 minutes',
  webhook_paused: 'Skipped: the webhook was paused',
  webhook_removed: 'The webhook was deleted',
};

const DELIVERY_STATUS_TEXT: Record<InboundWebhookDeliveryItem['status'], string> = {
  failed: 'Failed',
  ignored: 'Skipped',
  pending: 'Waiting',
  processed: 'Ran',
};

/** A custom webhook's display name; without one, the identifier the agent knows it by. */
export const titleOf = (item: InboundWebhookItem) => item.name || item.identifier;

export function printWebhookTable(items: InboundWebhookItem[]) {
  printTable(
    items.map((item) => [
      item.id,
      truncate(titleOf(item), 32),
      truncate(item.identifier, 28),
      truncate(agentOf(item), 24),
      statusText(item.status),
      truncate(targetOf(item), 40),
      lastDeliveryOf(item),
    ]),
    ['ID', 'NAME', 'IDENTIFIER', 'AGENT', 'STATUS', 'TARGET', 'LAST CALL'],
  );
}

/** How a system calls a custom webhook; `<key>` stands in for the key, which is never stored here. */
export const curlUsage = (endpoint: string) =>
  [
    `curl -X POST ${endpoint} \\`,
    `  -H "Authorization: Bearer <key>" \\`,
    `  -H 'content-type: application/json' \\`,
    `  -d '{"text":"Build #42 failed on main"}'`,
  ].join('\n');

const USAGE_NOTES = [
  'Any body works (JSON, a form or plain text, up to 256 KB).',
  'Append ?thread=<key> to the URL (or send an X-Thread-Key header) to keep related calls in one topic.',
  'Send an Idempotency-Key header so a retried call runs once.',
  'A sender that can only take a URL (such as Zoho Mail) can add ?key=<key> to it instead of the header. When both are sent, only the header counts.',
];

const branchTargetLabel = (target: InboundWebhookBranchTargetItem) => {
  const channelLabel = target.isDirect ? 'Direct channel' : target.channelTitle || target.channelId;
  const base = target.threadId
    ? `${channelLabel} · ${target.threadTitle || target.threadId}`
    : channelLabel;
  return target.enabled === false ? `${base} ${pc.yellow('(paused)')}` : base;
};

const branchTargetsSummary = (branch: InboundWebhookBranchItem) => {
  const parts = branch.targets.map(branchTargetLabel);
  if (branch.hiddenTargetCount) parts.push(`${branch.hiddenTargetCount} hidden`);
  return parts.length > 0 ? parts.join(', ') : pc.dim('(silent ignore)');
};

const branchRuleSummary = (
  branch: InboundWebhookBranchItem,
  condIndex: number,
  hasConditionals: boolean,
  width: number,
) => {
  if (branch.fallback) return pc.dim(hasConditionals ? '(else: otherwise)' : '(every call)');
  const prefix = condIndex === 0 ? 'if' : 'else if';
  return `${prefix}: ${truncate(branch.condition.trim(), width)}`;
};

/** `source` is the item's own, already narrowed to a custom webhook by `requireGeneric`. */
export function printWebhookDetails(item: InboundWebhookItem, source: GenericWebhookSource) {
  console.log(pc.bold(titleOf(item)));
  line('ID', item.id);
  line('Name', item.name || pc.dim('(none: shows the identifier)'));
  line('Identifier', `${item.identifier} ${pc.dim('(how the agent knows it; fixed)')}`);
  line('Status', statusText(item.status));
  line('Agent', item.agent ? `${item.agent.title || '-'} (${item.agent.id})` : '-');
  if (source.model && source.provider) line('Model', `${source.provider}/${source.model}`);
  line('Topic mode', source.topicMode === 'new' ? 'New topic per call' : 'One shared topic');
  if (source.topicMode === 'reuse')
    line('Shared topic', item.topic?.title || source.topicId || '(made on the first call)');
  line('Auto-approve', source.autoApprove ? 'on: tools run without waiting for approval' : 'off');
  const delivery = singleChannelTargetOf(item);
  const hiddenRoutes =
    item.hiddenRouteCount && pc.dim(`${item.hiddenRouteCount} active in Channels you cannot see`);
  if (item.branches?.length) {
    const conditionals = item.branches.filter((b) => !b.fallback);
    line('Branches', `${item.branches.length} branch(es)`);
    for (const branch of item.branches) {
      const condIdx = branch.fallback ? -1 : conditionals.findIndex((b) => b.id === branch.id);
      const state = branch.enabled ? pc.green('active') : pc.yellow('paused');
      const rule = branchRuleSummary(branch, condIdx, conditionals.length > 0, 48);
      line('', `${branch.id} [${state}] ${rule} → ${branchTargetsSummary(branch)}`);
    }
    if (hiddenRoutes) line('', hiddenRoutes);
  } else if (delivery) {
    line('Posts to', delivery);
    if (!item.channel) line('', pc.dim('(you cannot see this Channel)'));
  } else if (hiddenRoutes) {
    line('Channels', hiddenRoutes);
  }
  if (item.instructions) line('Instructions', item.instructions);
  line('Last call', item.lastDeliveryAt ? formatTimestamp(item.lastDeliveryAt) : 'never');
  if (item.lastError) line('Last error', pc.red(describeError(item.lastError)));
  line('Created', formatTimestamp(item.createdAt));
  if (!item.canManage) line('Access', pc.dim('view only'));
  else if (!item.canConfigure)
    line('Access', pc.dim('pause, resume or delete only: only its creator changes what it runs'));

  console.log();
  if (!item.endpoint) {
    line('URL', pc.dim('(hidden: you cannot see this agent)'));
    return;
  }
  line('URL', item.endpoint);
  console.log();
  console.log(pc.bold('Call it'));
  console.log(curlUsage(item.endpoint));
  for (const note of USAGE_NOTES) console.log(pc.dim(`- ${note}`));
  console.log(
    pc.dim(
      `- The key is shown only when the webhook is created or given a new key. Lost it? Run: lh webhook rotate-key ${item.id}`,
    ),
  );
}

export function printBranchTable(branches: InboundWebhookBranchItem[]) {
  const conditionals = branches.filter((b) => !b.fallback);
  printTable(
    branches.map((branch, idx) => {
      const condIdx = branch.fallback ? -1 : conditionals.findIndex((b) => b.id === branch.id);
      return [
        String(idx + 1),
        branch.id,
        branch.enabled ? pc.green('active') : pc.yellow('paused'),
        branchRuleSummary(branch, condIdx, conditionals.length > 0, 48),
        truncate(branchTargetsSummary(branch), 44),
      ];
    }),
    ['#', 'BRANCH ID', 'STATE', 'CONDITION', 'TARGETS'],
  );
}

const deliveredSummaryOf = (call: InboundWebhookDeliveryItem) => {
  if (call.deliveredTo?.length) {
    return call.deliveredTo
      .map((post) => {
        if (!post.channelId || (!post.isDirect && post.channelTitle === null))
          return '(hidden channel)';
        const base = post.isDirect ? 'Direct channel' : post.channelTitle || post.channelId;
        return post.threadId ? `${base} › ${post.threadTitle || post.threadId}` : base;
      })
      .join(', ');
  }
  if (call.deliveryOutcome === 'silent') return pc.dim('(no rule matched)');
  if (call.deliveryOutcome === 'topic_only') return pc.dim('(topic only)');
  return '-';
};

export function printDeliveryTable(items: InboundWebhookDeliveryItem[]) {
  printTable(
    items.map((call) => {
      const result = DELIVERY_STATUS_TEXT[call.status] ?? call.status;
      const reason = call.reason ? DELIVERY_REASON_TEXT[call.reason] || call.reason : '';
      const request = call.payloadPurged ? pc.dim('(content expired)') : call.preview || '';
      return [
        formatTimestamp(call.receivedAt),
        call.test ? `${result} ${pc.dim('(test)')}` : result,
        truncate(deliveredSummaryOf(call), 32),
        truncate(reason, 36),
        truncate(call.topic ? call.topic.title || call.topic.id : '-', 28),
        truncate(call.threadKey ? `[${call.threadKey}] ${request}` : request, 60),
      ];
    }),
    ['RECEIVED', 'RESULT', 'DELIVERED', 'REASON', 'TOPIC', 'REQUEST'],
  );
}
