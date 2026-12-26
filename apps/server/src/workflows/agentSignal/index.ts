import debug from 'debug';

import { appEnv } from '@/envs/app';
import { injectActiveTraceHeaders } from '@/libs/observability/traceparent';

import { scheduleLocalAgentSignalRun } from './impls';
import type { AgentSignalWorkflowRunPayload } from './types';

export type { AgentSignalWorkflowRunPayload, AgentSignalWorkflowSourceEventInput } from './types';

const log = debug('lobe-server:workflows:agent-signal');

const WORKFLOW_PATHS = {
  run: '/api/workflows/agent-signal/run',
} as const;

const normalizeFlowControlKeySegment = (value: string) => {
  return value.replaceAll(/[^\w.-]/g, '_');
};

/**
 * The QStash flow-control key that serializes Agent Signal work for one `scopeKey`: one delivery
 * at a time. Anything that must run one-at-a-time per scope (the bot-wake scheduler's delayed
 * flush, per channel) shares this key shape so the serialization is one mechanism, not two.
 */
export const agentSignalScopeFlowControl = (scopeKey: string) => ({
  // NOTICE: see `triggerRun` below for why only the flow-control segment is normalized.
  key: `agent-signal.run.scope.${normalizeFlowControlKeySegment(scopeKey)}`,
  parallelism: 1,
});

const getWorkflowUrl = (path: string): string => {
  const baseUrl = appEnv.INTERNAL_APP_URL || appEnv.APP_URL;

  if (!baseUrl) {
    throw new Error('INTERNAL_APP_URL or APP_URL is required to trigger agent signal workflows');
  }

  return new URL(path, baseUrl).toString();
};

/** Delivery options for one Agent Signal workflow trigger. */
export interface AgentSignalWorkflowTriggerOptions {
  /**
   * Seconds QStash holds the run before delivering it. Ignored by the local runtime, which has no
   * durable scheduler.
   *
   * @default 0
   */
  delaySeconds?: number;
}

/**
 * Agent Signal workflow trigger helper.
 *
 * Use when:
 * - Server-owned ingress wants to hand off execution to the configured background runtime
 * - The caller already normalized the source event
 *
 * Expects:
 * - `sourceEvent.scopeKey` is stable for the policy coordination scope
 *
 * Returns:
 * - Queue mode returns Upstash workflow trigger metadata
 * - Local mode returns a synthetic `workflowRunId` and executes in-process without durability
 */
export class AgentSignalWorkflow {
  static async triggerRun(
    payload: AgentSignalWorkflowRunPayload,
    options: AgentSignalWorkflowTriggerOptions = {},
  ) {
    const traceHeaders = new Headers();

    // NOTICE:
    // Upstash Workflow/QStash only forwards user headers to the workflow destination when they
    // are sent through the SDK's `headers` option, which the SDK rewrites into
    // `Upstash-Forward-*` headers under the hood.
    // Source/context:
    // - Upstash docs: workflow trigger + QStash receiving docs describe `Upstash-Forward-*`
    // - Local SDK source (`@upstash/workflow`) rewrites `headers` to `Upstash-Forward-*`
    // Removal condition:
    // - Safe to simplify only if Upstash adds native trace-context propagation for workflow
    //   triggers or we stop relying on Workflow/QStash as the async hop.
    injectActiveTraceHeaders(traceHeaders);

    if (!appEnv.enableQueueAgentRuntime) {
      return scheduleLocalAgentSignalRun(payload, traceHeaders);
    }

    const url = getWorkflowUrl(WORKFLOW_PATHS.run);
    const { workflowClient } = await import('@/libs/qstash');

    log('Triggering run workflow payload=%O', {
      agentId: payload.agentId,
      headers: Object.fromEntries(traceHeaders.entries()),
      sourceEvent: payload.sourceEvent,
      url,
      userId: payload.userId,
    });

    return workflowClient.trigger({
      body: payload,
      ...(options.delaySeconds ? { delay: options.delaySeconds } : {}),
      // NOTICE:
      // Upstash QStash flow control keys reject `:` and other scope-key delimiters used by
      // AgentSignal. We normalize only the flow-control segment so runtime scope keys can
      // keep their richer shape everywhere else.
      // Source/context:
      // - Local smoke trigger against real QStash returned:
      //   `flowControlKey must be alphanumeric, hyphen, underscore, or period`
      // - `payload.sourceEvent.scopeKey` commonly contains delimiters like `topic:...`
      // Removal condition:
      // - Safe to remove only if Upstash broadens flow-control key validation.
      flowControl: agentSignalScopeFlowControl(payload.sourceEvent.scopeKey),
      headers: Object.fromEntries(traceHeaders.entries()),
      url,
    });
  }
}
