import { encode } from 'gpt-tokenizer';

import type { ExecutionSnapshot, SnapshotSummary, StepSnapshot } from '../types';
import { resolveContextEngineSteps } from '../utils/contextEngine';
import { modelPayloadAt, resolvedContext, shownTools } from '../utils/modelPayload';
import { reconstructMessages } from '../utils/reconstruct';

export { analyzeAgentSignal, renderAgentSignal } from './agentSignal';

/**
 * Resolve the Context Engine snapshot for a step: pooled refs are looked up and fields
 * omitted by the changed-fields format are taken from earlier steps. Pass `allSteps` for
 * anything but a self-contained step. Returns undefined if CE did not run for this step.
 *
 * Supports both the `contextEngine` field and the legacy `context_engine_result` event
 * format of older snapshots.
 */
export function resolveCeSnapshot(
  step: StepSnapshot,
  allSteps?: StepSnapshot[],
): Record<string, unknown> | undefined {
  if (step.contextEngine !== undefined) {
    const steps = allSteps?.includes(step) ? allSteps : [...(allSteps ?? []), step];
    const { input, metadata, output } = resolveContextEngineSteps(steps).get(step) ?? {};
    return { input, metadata, output };
  }

  // Legacy format: context_engine_result stored in events array
  const localCe = step.events?.find((e) => e.type === 'context_engine_result') as any;
  if (!localCe) return undefined;
  if (!allSteps || (localCe.input !== undefined && localCe.output !== undefined)) return localCe;

  let resolvedInput = localCe.input;
  let resolvedOutput = localCe.output;

  for (let i = step.stepIndex - 1; i >= 0; i--) {
    const prevStep = allSteps.find((s) => s.stepIndex === i);
    if (!prevStep) continue;
    const prevCe = prevStep.events?.find((e) => e.type === 'context_engine_result') as any;
    if (!prevCe) continue;
    if (resolvedInput === undefined && prevCe.input !== undefined) resolvedInput = prevCe.input;
    if (resolvedOutput === undefined && prevCe.output !== undefined) resolvedOutput = prevCe.output;
    if (resolvedInput !== undefined && resolvedOutput !== undefined) break;
  }

  return { ...localCe, input: resolvedInput, output: resolvedOutput };
}

/** @deprecated Use resolveCeSnapshot instead. */
export const resolveCeEvent = resolveCeSnapshot;

/**
 * Resolve messages for a step, supporting both legacy (full) and incremental (delta) formats.
 */
function resolveStepMessages(
  step: StepSnapshot,
  allSteps?: StepSnapshot[],
): { messages: any[] | undefined; messagesAfter: any[] | undefined } {
  // Legacy format: messages stored directly on step
  if (step.messages) {
    return { messages: step.messages, messagesAfter: step.messagesAfter };
  }
  // Incremental format: reconstruct from baseline + deltas
  if (step.messagesDelta !== undefined && allSteps) {
    return reconstructMessages(allSteps, step.stepIndex);
  }
  return { messages: undefined, messagesAfter: undefined };
}

// ANSI color helpers
const dim = (s: string) => `\x1B[2m${s}\x1B[22m`;
const bold = (s: string) => `\x1B[1m${s}\x1B[22m`;
const green = (s: string) => `\x1B[32m${s}\x1B[39m`;
const red = (s: string) => `\x1B[31m${s}\x1B[39m`;
const yellow = (s: string) => `\x1B[33m${s}\x1B[39m`;
const cyan = (s: string) => `\x1B[36m${s}\x1B[39m`;
const magenta = (s: string) => `\x1B[35m${s}\x1B[39m`;
const blue = (s: string) => `\x1B[34m${s}\x1B[39m`;
const white = (s: string) => `\x1B[37m${s}\x1B[39m`;

function formatMs(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatTokens(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

function formatCost(cost: number): string {
  if (cost === 0) return '$0';
  if (cost < 0.001) return `$${cost.toFixed(6)}`;
  return `$${cost.toFixed(4)}`;
}

const count = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

/** The previous engine reports every call, and its cache over the text input. */
function getRuntimeCacheStats(step: StepSnapshot) {
  const event = step.events?.find((e) => e.type === 'llm_result');
  const usage = (event?.result as { usage?: Record<string, number | undefined> } | undefined)
    ?.usage;
  if (!usage) return;
  const cached = usage.inputCachedTokens ?? 0;
  const total = usage.inputTextTokens ?? usage.totalInputTokens ?? step.inputTokens ?? 0;
  if (total === 0) return;
  return { miss: usage.inputCacheMissTokens ?? total - cached, read: { cached, total } };
}

function getStepCacheStats(
  step: StepSnapshot,
): { miss?: number; read?: { cached: number; total: number }; write?: number } | undefined {
  if (!step.loop) return getRuntimeCacheStats(step);
  if (
    step.stepType !== 'call_llm' ||
    ['not_sent', 'rejected'].includes(String(step.loop?.disposition))
  )
    return;
  // Older Go archives have sparse wire counters only. Do not use a zero
  // placeholder, or text input alone, as the full input denominator.
  const wire = step.loop?.usage as Record<string, unknown> | undefined;
  const event = step.events?.findLast((e) => e.type === 'llm_result');
  const result = event?.result as { usage?: Record<string, unknown> } | undefined;
  const usage = result?.usage;
  if (wire?.source === 'estimated' || usage?.source === 'estimated') return {};
  if (step.loop?.disposition === 'unknown' && !wire && !usage) return;
  const cached = usage?.inputCachedTokens ?? wire?.cache_read;
  const total = usage?.totalInputTokens ?? wire?.input_tokens;
  const write = usage?.inputWriteCacheTokens ?? wire?.cache_write;
  return {
    read: count(cached) && count(total) && cached <= total ? { cached, total } : undefined,
    write: count(write) && (!count(total) || write <= total) ? write : undefined,
  };
}

function formatCacheRate(rate: number): string {
  const pct = (rate * 100).toFixed(0);
  const colorFn = rate >= 0.8 ? green : rate >= 0.4 ? yellow : rate > 0 ? red : dim;
  return colorFn(`${pct}%`);
}

function truncate(s: string, maxLen: number): string {
  const single = s.replaceAll('\n', ' ');
  if (single.length <= maxLen) return single;
  return single.slice(0, maxLen - 3) + '...';
}

function padEnd(s: string, len: number): string {
  if (s.length >= len) return s;
  return s + ' '.repeat(len - s.length);
}

// Application-defined structural XML tags — rendered in blue+bold
const STRUCTURAL_TAGS = new Set([
  'agent_document',
  'api',
  'available_tools',
  'collection',
  'collection.instructions',
  'device',
  'discord_context',
  'instruction',
  'memory_effort_policy',
  'online-devices',
  'persona',
  'plugins',
  'session_context',
  'user_context',
  'user_memory',
]);

/**
 * Extract tag name from an XML tag string like `<foo>`, `</foo>`, `<foo attr="bar">`.
 */
function extractTagName(tag: string): string {
  const m = tag.match(/^<\/?(\w[\w.:-]*)/);
  return m ? m[1] : '';
}

/**
 * Format XML-structured content:
 * - Structural tags (app-defined) → blue + bold
 * - Other XML tags → white + bold
 * - Text inside XML elements → dim
 */
function formatXmlContent(text: string): string {
  const xmlTagRe = /<\/?[\w.:-]+(?:\s[^>]*)?\/?>/g;
  const lines = text.split('\n');
  let depth = 0;

  return lines
    .map((line) => {
      const tags = [...line.matchAll(xmlTagRe)];

      if (tags.length === 0) {
        return depth > 0 ? dim(line) : line;
      }

      let result = '';
      let lastIndex = 0;

      for (const match of tags) {
        const tag = match[0];
        const idx = match.index!;

        // Text before this tag
        if (idx > lastIndex) {
          const textBefore = line.slice(lastIndex, idx);
          result += depth > 0 ? dim(textBefore) : textBefore;
        }

        const tagName = extractTagName(tag);
        const colorFn = STRUCTURAL_TAGS.has(tagName) ? white : blue;

        if (tag.endsWith('/>')) {
          result += bold(colorFn(tag));
        } else if (tag.startsWith('</')) {
          depth = Math.max(0, depth - 1);
          result += bold(colorFn(tag));
        } else {
          result += bold(colorFn(tag));
          depth++;
        }

        lastIndex = idx + tag.length;
      }

      if (lastIndex < line.length) {
        const textAfter = line.slice(lastIndex);
        result += depth > 0 ? dim(textAfter) : textAfter;
      }

      return result;
    })
    .join('\n');
}

export function renderSnapshot(snapshot: ExecutionSnapshot): string {
  const lines: string[] = [];
  const durationMs = (snapshot.completedAt ?? Date.now()) - snapshot.startedAt;
  const shortId = snapshot.traceId.slice(0, 12);

  // Header
  lines.push(
    bold('Agent Operation') +
      `  ${cyan(shortId)}` +
      (snapshot.model ? `  ${magenta(snapshot.model)}` : '') +
      `  ${snapshot.totalSteps} steps` +
      `  ${formatMs(durationMs)}`,
  );

  // Steps
  const lastIdx = snapshot.steps.length - 1;
  for (let i = 0; i <= lastIdx; i++) {
    const step = snapshot.steps[i];
    const isLast = i === lastIdx;
    const prefix = isLast ? '└─' : '├─';
    const childPrefix = isLast ? '   ' : '│  ';

    lines.push(
      `${prefix} Step ${step.stepIndex}  ${dim(`[${step.stepType}]`)}  ${formatMs(step.executionTimeMs)}`,
    );

    if (step.stepType === 'call_llm') {
      renderLlmStep(lines, step, childPrefix);
    } else {
      renderToolStep(lines, step, childPrefix);
    }
  }

  // Aggregate cache stats
  let totalCached = 0;
  let totalInput = 0;
  let requests = 0,
    readReports = 0,
    writeReports = 0,
    totalWrite = 0;
  for (const step of snapshot.steps) {
    const cache = getStepCacheStats(step);
    if (!cache) continue;
    if (step.loop) requests++;
    if (cache.read) {
      readReports++;
      totalCached += cache.read.cached;
      totalInput += cache.read.total;
    }
    if (cache.write !== undefined) {
      writeReports++;
      totalWrite += cache.write;
    }
  }
  const totalCacheParts: string[] = [];
  if (totalInput > 0) {
    totalCacheParts.push(`cache:${formatCacheRate(totalCached / totalInput)}`);
    if (totalCached > 0) totalCacheParts.push(dim(`hit:${formatTokens(totalCached)}`));
    const totalMiss = totalInput - totalCached;
    if (totalMiss > 0) totalCacheParts.push(dim(`miss:${formatTokens(totalMiss)}`));
  }
  if (requests) totalCacheParts.push(dim(`cache reports ${readReports}/${requests}`));
  if (writeReports)
    totalCacheParts.push(dim(`write:${formatTokens(totalWrite)} (${writeReports}/${requests})`));
  const totalCacheLabel = totalCacheParts.length > 0 ? `  ${totalCacheParts.join(' ')}` : '';

  // Footer
  const reasonColor = snapshot.completionReason === 'done' ? green : snapshot.error ? red : yellow;
  lines.push(
    `${dim('└─')} ${reasonColor(snapshot.completionReason ?? 'unknown')}` +
      `  tokens=${formatTokens(snapshot.totalTokens)}` +
      `  cost=${formatCost(snapshot.totalCost)}` +
      totalCacheLabel,
  );

  if (snapshot.error) {
    lines.push(`   ${red('Error:')} ${snapshot.error.type} — ${snapshot.error.message}`);
  }

  return lines.join('\n');
}

function renderLlmStep(lines: string[], step: StepSnapshot, prefix: string): void {
  const tokenInfo: string[] = [];
  // A Go step has no count when none was reported, so a zero is a measured one.
  const shows = (tokens?: number) => (step.loop ? count(tokens) : !!tokens);
  if (shows(step.inputTokens)) tokenInfo.push(`in:${formatTokens(step.inputTokens!)}`);
  if (shows(step.outputTokens)) tokenInfo.push(`out:${formatTokens(step.outputTokens!)}`);

  const cache = getStepCacheStats(step);
  const cacheParts: string[] = [];
  if (cache?.read && cache.read.total > 0) {
    const { cached, total } = cache.read;
    cacheParts.push(`cache:${formatCacheRate(cached / total)}`);
    if (cached > 0) cacheParts.push(dim(`hit:${formatTokens(cached)}`));
    const miss = cache.miss ?? total - cached;
    if (miss > 0) cacheParts.push(dim(`miss:${formatTokens(miss)}`));
  }
  if (cache?.write !== undefined) cacheParts.push(dim(`write:${formatTokens(cache.write)}`));
  const cacheLabel = cacheParts.length > 0 ? `  ${cacheParts.join(' ')}` : '';

  if (tokenInfo.length > 0) {
    lines.push(`${prefix}${dim('├─')} LLM     ${tokenInfo.join(' ')} tokens${cacheLabel}`);
  }

  if (step.toolsCalling && step.toolsCalling.length > 0) {
    const names = step.toolsCalling.map((t) => t.identifier || t.apiName);
    lines.push(
      `${prefix}${dim('├─')} ${yellow('→')} ${step.toolsCalling.length} tool_calls: [${names.join(', ')}]`,
    );
  }

  if (step.content) {
    lines.push(`${prefix}${dim('└─')} Output  ${dim(truncate(step.content, 80))}`);
  }

  if (step.reasoning) {
    lines.push(`${prefix}${dim('└─')} Reason  ${dim(truncate(step.reasoning, 80))}`);
  }
}

function renderMessageList(lines: string[], messages: any[], maxContentLen: number): void {
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    const role = msg.role ?? 'unknown';
    const roleColor =
      role === 'user' ? green : role === 'assistant' ? cyan : role === 'system' ? magenta : yellow;
    const rawContent = typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content);
    const tokenCount = rawContent ? encode(rawContent).length : 0;
    const tokenLabel = tokenCount > 0 ? dim(`  ~${formatTokens(tokenCount)} tokens`) : '';
    const preview =
      rawContent && rawContent.length > maxContentLen
        ? rawContent.slice(0, maxContentLen) + '...'
        : rawContent;
    lines.push(
      `  ${dim(`[${i}]`)} ${roleColor(role)}${tokenLabel}${msg.tool_call_id ? dim(` [${msg.tool_call_id}]`) : ''}`,
    );
    if (preview) lines.push(`    ${dim(preview)}`);
    if (msg.tool_calls) {
      for (const tc of msg.tool_calls) {
        lines.push(`    ${yellow('→')} ${tc.function?.name ?? tc.id}`);
      }
    }
  }
}

/**
 * `total (device Xms + transport Yms)` for a device-dispatched call.
 *
 * The split is the whole point of recording both clocks: it says how much of a
 * device tool call was actual work and how much was getting there and back.
 * Falls back to the total alone when the device reported nothing.
 */
function renderToolTiming(tool: NonNullable<StepSnapshot['toolsResult']>[number]): string {
  const { deviceExecutionTimeMs, executionTimeMs } = tool;
  if (executionTimeMs === undefined) return '';
  if (deviceExecutionTimeMs === undefined) return dim(`  ${formatMs(executionTimeMs)}`);

  const transport = Math.max(0, executionTimeMs - deviceExecutionTimeMs);

  return dim(
    `  ${formatMs(executionTimeMs)}` +
      ` (device ${formatMs(deviceExecutionTimeMs)} + transport ${formatMs(transport)})`,
  );
}

function renderToolStep(lines: string[], step: StepSnapshot, prefix: string): void {
  if (step.toolsResult) {
    for (let i = 0; i < step.toolsResult.length; i++) {
      const tool = step.toolsResult[i];
      const isLast = i === step.toolsResult.length - 1;
      const connector = isLast ? '└─' : '├─';
      const status = tool.isSuccess === false ? red('✗') : green('✓');
      const name = tool.identifier || tool.apiName;
      lines.push(`${prefix}${dim(connector)} Tool  ${name}  ${status}${renderToolTiming(tool)}`);
    }
  }
}

export function renderSummaryTable(summaries: SnapshotSummary[]): string {
  if (summaries.length === 0) return dim('No snapshots found.');

  const lines: string[] = [
    bold(
      padEnd('Trace ID', 14) +
        padEnd('Model', 20) +
        padEnd('Steps', 7) +
        padEnd('Tokens', 10) +
        padEnd('Duration', 10) +
        padEnd('Reason', 12) +
        'Time',
    ),
    dim('─'.repeat(90)),
  ];

  for (const s of summaries) {
    const reasonColor = s.completionReason === 'done' ? green : s.hasError ? red : yellow;
    const time = new Date(s.createdAt).toLocaleString();

    lines.push(
      cyan(padEnd(s.traceId.slice(0, 12), 14)) +
        padEnd(s.model ?? '-', 20) +
        padEnd(String(s.totalSteps), 7) +
        padEnd(formatTokens(s.totalTokens), 10) +
        padEnd(formatMs(s.durationMs), 10) +
        reasonColor(padEnd(s.completionReason ?? '-', 12)) +
        dim(time),
    );
  }

  return lines.join('\n');
}

export function renderMessageDetail(
  step: StepSnapshot,
  msgIndex: number,
  source: 'input' | 'output' = 'output',
  allSteps?: StepSnapshot[],
): string {
  const ceEvent = resolveCeSnapshot(step, allSteps) as any;
  let messages: any[] | undefined;
  let label: string;

  const { messages: resolvedMessages } = resolveStepMessages(step, allSteps);

  if (source === 'input') {
    messages = ceEvent?.input?.messages ?? resolvedMessages;
    label = ceEvent ? 'Context Engine Input' : 'Messages (before step)';
  } else {
    messages = ceEvent?.output ?? resolvedMessages;
    label = ceEvent ? 'Final LLM Payload' : 'Messages (before step)';
  }

  if (!messages || messages.length === 0) {
    return red('No messages available.');
  }
  if (msgIndex < 0 || msgIndex >= messages.length) {
    return red(`Message index ${msgIndex} out of range. Available: 0-${messages.length - 1}`);
  }

  const msg = messages[msgIndex];
  const lines: string[] = [];
  const role = msg.role ?? 'unknown';
  const roleColor =
    role === 'user' ? green : role === 'assistant' ? cyan : role === 'system' ? magenta : yellow;

  lines.push(bold(`Message [${msgIndex}]`) + ` from ${label} (${messages.length} total)`);
  lines.push(
    `Role: ${roleColor(role)}${msg.tool_call_id ? `  tool_call_id: ${msg.tool_call_id}` : ''}`,
  );
  if (msg.name) lines.push(`Name: ${msg.name}`);
  lines.push(dim('─'.repeat(60)));

  const rawContent =
    typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content, null, 2);
  if (rawContent) lines.push(formatXmlContent(rawContent));

  if (msg.tool_calls && msg.tool_calls.length > 0) {
    lines.push('');
    lines.push(bold('Tool Calls:'));
    for (const tc of msg.tool_calls) {
      lines.push(`  ${yellow('→')} ${tc.function?.name ?? tc.id}`);
      if (tc.function?.arguments) {
        lines.push(`    ${dim(tc.function.arguments)}`);
      }
    }
  }

  return lines.join('\n');
}

export function renderSystemRole(step: StepSnapshot, allSteps?: StepSnapshot[]): string {
  const ceEvent = resolveCeSnapshot(step, allSteps) as any;

  // Try input.systemRole first (user-configured agent prompt)
  const inputSystemRole = ceEvent?.input?.systemRole;

  // Fall back to the first system message in the final LLM payload (assembled system prompt)
  const outputMsgs = ceEvent?.output as any[] | undefined;
  const systemMsg = outputMsgs?.find((m: any) => m.role === 'system');
  const outputSystemRole =
    systemMsg &&
    (typeof systemMsg.content === 'string'
      ? systemMsg.content
      : JSON.stringify(systemMsg.content, null, 2));

  const systemRole = inputSystemRole || outputSystemRole;

  if (!systemRole) {
    return red('No system role found in this step.');
  }

  const lines: string[] = [];
  const source = inputSystemRole ? 'input' : 'output';
  lines.push(
    bold('System Role') + `  ${dim(`Step ${step.stepIndex}`)}  ${dim(`(from ${source})`)}`,
  );
  lines.push(dim('─'.repeat(60)));
  lines.push(formatXmlContent(systemRole));

  return lines.join('\n');
}

export function renderEnvContext(step: StepSnapshot, allSteps?: StepSnapshot[]): string {
  const ceEvent = resolveCeSnapshot(step, allSteps) as any;
  const outputMsgs: any[] | undefined = ceEvent?.output;

  if (!outputMsgs || outputMsgs.length === 0) {
    return red('No context engine output found in this step.');
  }

  const envMsg = outputMsgs.find((m: any) => m.role === 'user');

  if (!envMsg) {
    return red('No user environment message found in LLM payload.');
  }

  const content =
    typeof envMsg.content === 'string' ? envMsg.content : JSON.stringify(envMsg.content, null, 2);

  const lines: string[] = [
    bold('Environment Context') + `  ${dim(`Step ${step.stepIndex}`)}`,
    dim('─'.repeat(60)),
    formatXmlContent(content),
  ];

  return lines.join('\n');
}

export function renderPayloadTools(step: StepSnapshot, allSteps?: StepSnapshot[]): string {
  const lines: string[] = [];
  const ceEvent = resolveCeSnapshot(step, allSteps) as any;

  // Section 1: Plugin manifests from context engine input
  const toolsConfig = ceEvent?.input?.toolsConfig;
  if (toolsConfig) {
    const enabledPlugins: string[] = toolsConfig.tools ?? [];
    const manifests: any[] = toolsConfig.manifests ?? [];

    lines.push(bold('Enabled Plugins') + `  ${dim(`(${enabledPlugins.length} enabled)`)}`);
    lines.push(dim('─'.repeat(60)));

    for (const manifest of manifests) {
      const id = manifest.identifier ?? '?';
      const apis: any[] = manifest.api ?? [];
      const isEnabled = enabledPlugins.includes(id);
      const statusIcon = isEnabled ? green('●') : dim('○');
      const name = manifest.meta?.title || id;

      lines.push(`${statusIcon} ${cyan(id)}${name !== id ? dim(` (${name})`) : ''}`);
      for (const api of apis) {
        lines.push(
          `    ${dim('─')} ${api.name ?? '?'}${api.description ? dim(` — ${truncate(api.description, 60)}`) : ''}`,
        );
      }
    }
  }

  // Section 2: Actual function definitions in LLM payload
  const payloadTools = shownTools(step, allSteps ?? [step]);
  if (payloadTools && payloadTools.length > 0) {
    if (lines.length > 0) lines.push('');
    lines.push(bold('LLM Payload Functions') + `  ${dim(`(${payloadTools.length} functions)`)}`);
    lines.push(dim('─'.repeat(60)));

    for (const tool of payloadTools) {
      const fn = (tool as { function?: { name?: string; description?: string } } | null)?.function;
      if (fn) {
        lines.push(
          `  ${fn.name}${fn.description ? dim(` — ${truncate(fn.description, 60)}`) : ''}`,
        );
      }
    }
  }

  if (lines.length === 0) {
    return red('No tools data found in this step.');
  }

  lines.unshift(bold('Payload Tools') + `  ${dim(`Step ${step.stepIndex}`)}`);
  lines.splice(1, 0, '');

  return lines.join('\n');
}

export function renderPayload(step: StepSnapshot, allSteps?: StepSnapshot[]): string {
  const ceEvent = resolveCeSnapshot(step, allSteps) as any;
  if (!ceEvent?.input) {
    return red('No context engine data found in this step.');
  }

  const input = ceEvent.input;
  const lines: string[] = [
    bold('Context Engine Input') + `  ${dim(`Step ${step.stepIndex}`)}`,
    dim('─'.repeat(60)),
  ];

  // Model & Provider
  if (input.model) lines.push(`${bold('Model:')} ${cyan(input.model)}`);
  if (input.provider) lines.push(`${bold('Provider:')} ${input.provider}`);

  const payload = step.loop ? modelPayloadAt(allSteps ?? [step], step.stepIndex) : {};
  if (payload.params)
    lines.push(`${bold('Generation parameters')}  ${JSON.stringify(payload.params)}`);
  if (payload.tools)
    lines.push(
      `${bold('LLM payload functions')}  ${payload.tools.length}  ${dim('(use -T to view full)')}`,
    );

  // History config
  lines.push(
    `${bold('History:')} enableHistoryCount=${input.enableHistoryCount ?? '-'}  historyCount=${input.historyCount ?? '-'}`,
  );
  if (input.forceFinish) lines.push(`${bold('Force Finish:')} ${input.forceFinish}`);

  // System Role (summary)
  if (input.systemRole) {
    lines.push('');
    lines.push(
      `${bold('System Role:')} ${dim(`${input.systemRole.length} chars`)}  ${dim('(use -r to view full)')}`,
    );
  }

  // Capabilities
  if (input.capabilities && Object.keys(input.capabilities).length > 0) {
    lines.push('');
    lines.push(bold('Capabilities:'));
    for (const [key, value] of Object.entries(input.capabilities)) {
      lines.push(`  ${key}: ${JSON.stringify(value)}`);
    }
  }

  // Knowledge
  const knowledge = input.knowledge;
  if (knowledge) {
    const fileContents: any[] = knowledge.fileContents ?? [];
    const knowledgeBases: any[] = knowledge.knowledgeBases ?? [];
    if (fileContents.length > 0 || knowledgeBases.length > 0) {
      lines.push('');
      lines.push(bold('Knowledge:'));
      if (fileContents.length > 0) {
        lines.push(`  Files: ${fileContents.length}`);
        for (const f of fileContents) {
          const name = f.name ?? f.filename ?? f.id ?? '?';
          lines.push(`    ${dim('─')} ${name}`);
        }
      }
      if (knowledgeBases.length > 0) {
        lines.push(`  Knowledge Bases: ${knowledgeBases.length}`);
        for (const kb of knowledgeBases) {
          lines.push(`    ${dim('─')} ${kb.name ?? kb.id ?? '?'}`);
        }
      }
    }
  }

  // Tools (summary)
  const toolsConfig = input.toolsConfig;
  if (toolsConfig) {
    const plugins: string[] = toolsConfig.tools ?? [];
    const manifests: any[] = toolsConfig.manifests ?? [];
    lines.push('');
    lines.push(
      `${bold('Tools:')} ${plugins.length} enabled, ${manifests.length} manifests  ${dim('(use -T to view full)')}`,
    );
    if (plugins.length > 0) {
      lines.push(`  Enabled: ${plugins.map((p: string) => cyan(p)).join(', ')}`);
    }
  }

  // User Memory
  const userMemory = input.userMemory;
  if (userMemory) {
    const memories = userMemory.memories;
    lines.push('');
    lines.push(bold('User Memory:'));
    if (userMemory.fetchedAt) {
      lines.push(`  Fetched: ${dim(new Date(userMemory.fetchedAt).toLocaleString())}`);
    }
    if (memories && typeof memories === 'object') {
      if (Array.isArray(memories)) {
        lines.push(`  ${memories.length} memories`);
      } else {
        for (const [category, items] of Object.entries(memories)) {
          const arr = items as any[];
          if (arr.length > 0) {
            lines.push(`  ${category}: ${green(String(arr.length))} items`);
            for (const item of arr.slice(0, 3)) {
              const content =
                typeof item === 'string'
                  ? item
                  : (item.content ?? item.text ?? JSON.stringify(item));
              lines.push(`    ${dim('─')} ${truncate(String(content), 80)}`);
            }
            if (arr.length > 3) lines.push(`    ${dim(`... +${arr.length - 3} more`)}`);
          }
        }
      }
    }
  }

  // Platform context (discord, etc.)
  for (const key of Object.keys(input)) {
    if (key.endsWith('Context') && key !== 'stepContext') {
      const ctx = input[key];
      if (ctx && typeof ctx === 'object' && Object.keys(ctx).length > 0) {
        lines.push('');
        lines.push(bold(`${key}:`));
        const json = JSON.stringify(ctx, null, 2);
        for (const line of json.split('\n').slice(0, 20)) {
          lines.push(`  ${dim(line)}`);
        }
      }
    }
  }

  // Messages summary
  const messages = input.messages;
  if (messages && Array.isArray(messages)) {
    lines.push('');
    lines.push(
      `${bold('Input Messages:')} ${messages.length} messages  ${dim('(use -m to view full)')}`,
    );
  }

  return lines.join('\n');
}

export function renderMemory(step: StepSnapshot, allSteps?: StepSnapshot[]): string {
  const ceEvent = resolveCeSnapshot(step, allSteps) as any;
  const userMemory = ceEvent?.input?.userMemory;

  if (!userMemory) {
    return red('No user memory found in this step.');
  }

  const lines: string[] = [
    bold('User Memory') + `  ${dim(`Step ${step.stepIndex}`)}`,
    dim('─'.repeat(60)),
  ];

  if (userMemory.fetchedAt) {
    lines.push(`Fetched: ${dim(new Date(userMemory.fetchedAt).toLocaleString())}`);
    lines.push('');
  }

  const memories = userMemory.memories;
  if (!memories) {
    lines.push(dim('No memories present.'));
    return lines.join('\n');
  }

  if (Array.isArray(memories)) {
    lines.push(`${memories.length} memories`);
    for (const item of memories) {
      lines.push('');
      lines.push(dim('─'.repeat(40)));
      lines.push(typeof item === 'string' ? item : JSON.stringify(item, null, 2));
    }
    return lines.join('\n');
  }

  // Dict format: { contexts, persona, preferences, ... }
  // Render in priority order: persona first, then identity, contexts, preferences, rest
  const categoryOrder = ['persona', 'identity', 'contexts', 'preferences'];
  const allKeys = Object.keys(memories);
  const sortedKeys = [
    ...categoryOrder.filter((k) => allKeys.includes(k)),
    ...allKeys.filter((k) => !categoryOrder.includes(k)),
  ];

  for (const category of sortedKeys) {
    const items = (memories as Record<string, any>)[category];

    if (category === 'persona') {
      const persona = items as any;
      lines.push(bold('persona'));
      if (persona.tagline) {
        lines.push(`  ${cyan('tagline:')} ${persona.tagline}`);
      }
      if (persona.narrative) {
        lines.push(`  ${cyan('narrative:')}`);
        for (const line of persona.narrative.split('\n')) {
          lines.push(`    ${line}`);
        }
      }
      lines.push('');
      continue;
    }

    const arr = items as any[];
    if (!Array.isArray(arr)) {
      lines.push(`${bold(category)}: ${JSON.stringify(items)}`);
      lines.push('');
      continue;
    }

    lines.push(bold(category) + `  ${dim(`(${arr.length} items)`)}`);
    if (arr.length === 0) {
      lines.push(dim('  (empty)'));
    } else {
      for (const item of arr) {
        const content =
          typeof item === 'string'
            ? item
            : (item.content ?? item.text ?? JSON.stringify(item, null, 2));
        lines.push(`  ${dim('─')} ${String(content)}`);
      }
    }
    lines.push('');
  }

  return lines.join('\n');
}

export function renderDiff(
  contentA: string,
  contentB: string,
  options: { labelA: string; labelB: string; title: string },
): string {
  const linesA = contentA.split('\n');
  const linesB = contentB.split('\n');
  const lines: string[] = [
    bold(`${options.title} Diff`) + `  ${cyan(options.labelA)} → ${cyan(options.labelB)}`,
    dim('─'.repeat(60)),
  ];

  // Simple line-by-line diff
  const maxLen = Math.max(linesA.length, linesB.length);
  let hasChanges = false;

  for (let i = 0; i < maxLen; i++) {
    const a = linesA[i];
    const b = linesB[i];

    if (a === b) {
      lines.push(`  ${a ?? ''}`);
    } else {
      hasChanges = true;
      if (a !== undefined && b === undefined) {
        lines.push(red(`- ${a}`));
      } else if (a === undefined && b !== undefined) {
        lines.push(green(`+ ${b}`));
      } else {
        lines.push(red(`- ${a}`));
        lines.push(green(`+ ${b}`));
      }
    }
  }

  if (!hasChanges) {
    lines.push('');
    lines.push(dim('No differences found.'));
  }

  return lines.join('\n');
}

export function renderStepDetail(
  step: StepSnapshot,
  options?: {
    allSteps?: StepSnapshot[];
    context?: boolean;
    events?: boolean;
    messages?: boolean;
    tools?: boolean;
  },
): string {
  const lines: string[] = [
    bold(`Step ${step.stepIndex}`) + `  [${step.stepType}]  ${formatMs(step.executionTimeMs)}`,
  ];
  if (step.context?.phase) {
    lines.push(`Phase: ${cyan(step.context.phase)}`);
  }
  lines.push('');

  if (step.inputTokens || step.outputTokens) {
    lines.push(`Tokens: in=${step.inputTokens ?? 0}  out=${step.outputTokens ?? 0}`);
  }

  // Default view: show content & reasoning (unless specific flags are set)
  const hasSpecificFlag =
    options?.messages || options?.tools || options?.events || options?.context;
  if (!hasSpecificFlag || options?.messages) {
    if (step.content) {
      lines.push('');
      lines.push(bold('Content:'));
      lines.push(step.content);
    }
    if (step.reasoning) {
      lines.push('');
      lines.push(bold('Reasoning:'));
      lines.push(step.reasoning);
    }
  }

  // Default view: show tool errors even without -t flag
  if (!hasSpecificFlag && step.toolsResult) {
    const failedResults = step.toolsResult.filter((tr) => tr.isSuccess === false);
    if (failedResults.length > 0) {
      lines.push('');
      lines.push(bold(red('Errors:')));
      for (const tr of failedResults) {
        lines.push(`  ${red('✗')} ${cyan(tr.identifier || tr.apiName)}`);
        if (tr.output) {
          const output = tr.output.length > 500 ? tr.output.slice(0, 500) + '...' : tr.output;
          lines.push(`    ${red(output)}`);
        }
      }
    }
  }

  if (options?.tools) {
    if (step.toolsCalling && step.toolsCalling.length > 0) {
      lines.push('');
      lines.push(bold('Tool Calls:'));
      for (const tc of step.toolsCalling) {
        lines.push(`  ${cyan(tc.identifier || tc.apiName)}`);
        if (tc.arguments) {
          lines.push(`    args: ${tc.arguments}`);
        }
      }
    }
    if (step.toolsResult && step.toolsResult.length > 0) {
      lines.push('');
      lines.push(bold('Tool Results:'));
      for (const tr of step.toolsResult) {
        const status = tr.isSuccess === false ? red('✗') : green('✓');
        lines.push(`  ${status} ${cyan(tr.identifier || tr.apiName)}`);
        if (tr.output) {
          const output = tr.output.length > 500 ? tr.output.slice(0, 500) + '...' : tr.output;
          lines.push(`    output: ${output}`);
        }
      }
    }
  }

  if (options?.messages) {
    // Show context engine input/output from events if available
    const ceEvent = resolveCeSnapshot(step, options?.allSteps) as any;

    if (ceEvent) {
      // Context engine input messages (DB messages passed to engine)
      const inputMsgs = ceEvent.input?.messages;
      if (inputMsgs) {
        lines.push('');
        lines.push(bold(`Context Engine Input: ${inputMsgs.length} messages`) + dim(' (from DB)'));
        lines.push(dim('─'.repeat(60)));
        renderMessageList(lines, inputMsgs, 200);
      }

      // Context engine params
      lines.push('');
      lines.push(bold('Context Engine Params:'));
      if (ceEvent.input?.systemRole) {
        const sr = ceEvent.input.systemRole;
        lines.push(`  systemRole: ${dim(sr.length > 100 ? sr.slice(0, 100) + '...' : sr)}`);
      }
      if (ceEvent.input?.model) lines.push(`  model: ${cyan(ceEvent.input.model)}`);
      if (ceEvent.input?.provider) lines.push(`  provider: ${ceEvent.input.provider}`);
      if (ceEvent.input?.enableHistoryCount != null)
        lines.push(`  enableHistoryCount: ${ceEvent.input.enableHistoryCount}`);
      if (ceEvent.input?.historyCount != null)
        lines.push(`  historyCount: ${ceEvent.input.historyCount}`);
      if (ceEvent.input?.forceFinish) lines.push(`  forceFinish: ${ceEvent.input.forceFinish}`);
      if (ceEvent.input?.knowledge) {
        const k = ceEvent.input.knowledge;
        const fileCount = k.fileContents?.length ?? 0;
        const kbCount = k.knowledgeBases?.length ?? 0;
        if (fileCount > 0 || kbCount > 0) {
          lines.push(`  knowledge: ${fileCount} files, ${kbCount} knowledge bases`);
        }
      }
      if (ceEvent.input?.toolsConfig?.tools?.length) {
        lines.push(`  tools: ${ceEvent.input.toolsConfig.tools.length} plugins`);
      }
      if (ceEvent.input?.userMemory) lines.push(`  userMemory: ${dim('present')}`);

      // Final messages sent to LLM
      const outputMsgs = ceEvent.output;
      if (outputMsgs) {
        lines.push('');
        lines.push(
          bold(`Final LLM Payload: ${outputMsgs.length} messages`) + dim(' (after context engine)'),
        );
        lines.push(dim('─'.repeat(60)));
        renderMessageList(lines, outputMsgs, 300);
      }
    } else {
      // Fallback: show raw DB messages if no context engine event
      const { messages: resolvedMsgs } = resolveStepMessages(step, options?.allSteps);
      if (resolvedMsgs && resolvedMsgs.length > 0) {
        lines.push('');
        lines.push(bold(`Messages (before step): ${resolvedMsgs.length} messages`));
        lines.push(dim('─'.repeat(60)));
        renderMessageList(lines, resolvedMsgs, 200);
      }
    }
  }

  if (options?.events && step.events) {
    lines.push('');
    lines.push(bold(`Events: ${step.events.length}`));
    lines.push(dim('─'.repeat(60)));
    for (const event of step.events) {
      const typeColor =
        event.type === 'llm_result'
          ? cyan
          : event.type === 'llm_start'
            ? magenta
            : event.type === 'done'
              ? green
              : event.type === 'error'
                ? red
                : yellow;
      lines.push(`  ${typeColor(event.type)}`);

      if (event.type === 'llm_result') {
        const result = event.result as any;
        if (result?.content) {
          const preview =
            result.content.length > 300 ? result.content.slice(0, 300) + '...' : result.content;
          lines.push(`    content: ${dim(preview)}`);
        }
        if (result?.tool_calls) {
          for (const tc of result.tool_calls) {
            lines.push(`    ${yellow('→')} ${tc.function?.name ?? tc.id}`);
          }
        }
      } else if (event.type === 'llm_start') {
        const payload = event.payload as any;
        if (payload?.messages) {
          lines.push(`    ${dim(`${payload.messages.length} messages`)}`);
        }
        if (payload?.model) {
          lines.push(`    model: ${payload.model}`);
        }
      } else if (event.type === 'done') {
        if (event.reason) lines.push(`    reason: ${event.reason}`);
      } else if (event.type === 'tool_result') {
        const result =
          typeof event.result === 'string'
            ? event.result.length > 200
              ? event.result.slice(0, 200) + '...'
              : event.result
            : JSON.stringify(event.result)?.slice(0, 200);
        lines.push(`    id: ${event.id ?? '-'}`);
        if (result) lines.push(`    result: ${dim(result)}`);
      }
    }
  }

  if (options?.context && step.context) {
    lines.push('');
    lines.push(bold('Runtime Context:'));
    lines.push(dim('─'.repeat(60)));
    lines.push(`  phase: ${cyan(step.context.phase)}`);
    const payload = resolvedContext(step, options.allSteps ?? [step])?.payload;
    if (payload) {
      lines.push('');
      lines.push(bold('  Payload:'));
      const payloadStr = JSON.stringify(payload, null, 2);
      const payloadLines = payloadStr.split('\n');
      for (const line of payloadLines.slice(0, 50)) {
        lines.push(`    ${dim(line)}`);
      }
      if (payloadLines.length > 50) {
        lines.push(`    ${dim(`... (${payloadLines.length - 50} more lines)`)}`);
      }
    }
    if (step.context.stepContext) {
      lines.push('');
      lines.push(bold('  Step Context:'));
      lines.push(
        `    ${dim(JSON.stringify(step.context.stepContext, null, 2).split('\n').join('\n    '))}`,
      );
    }
  }

  return lines.join('\n');
}
