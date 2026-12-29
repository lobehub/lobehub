import type { LobeChatDatabase } from '@/database/type';
import type { GoAgentRuntimeDeployment } from '@/server/modules/GoAgentRuntime/configuration';

import type { HostOperation } from '../host/operation';
import type { ContextLook, FinishedCall } from '../host/refresh';
import { openToolRuntime, type ToolStepFacts } from '../host/runtime';
import { contextLooker } from './look';
import type { Materials, SandboxMaterials } from './materials';
import { materialsMerger, materialsRefresher } from './refresh';

interface Turn {
  materials: Materials & { toolRun: string };
  operation: HostOperation;
}

/** What the engine asks for while a turn runs, as it asks for it. */
export const materialsOfTurn = (db: LobeChatDatabase, deployment: GoAgentRuntimeDeployment) => {
  const refresh = materialsRefresher(db);
  const finished = async (
    { materials, operation }: Turn,
    call: Partial<FinishedCall['request']>,
    result: Partial<FinishedCall['result']> = {},
    step: Partial<ToolStepFacts> = {},
    late?: boolean,
  ) => {
    const runtime = await openToolRuntime(
      deployment,
      operation.id,
      JSON.stringify({
        run: materials.toolRun,
        step: { mode: 'single', model: 'gpt-4o', provider: 'openai', ...step },
      }),
    );
    const patch = await refresh(
      {
        late,
        operation,
        request: {
          apiName: 'calculate',
          argumentsJson: '{}',
          identifier: 'builtin-calculator',
          source: 'builtin',
          toolCallId: 'call_1',
          ...call,
        },
        result: { content: 'done', success: true, ...result },
        ...runtime,
      },
      deployment,
    );
    return patch as undefined | { input?: any; policy?: any; toolRun: string };
  };

  const merge = materialsMerger(db);
  /** One change in place of those of a batch, as the engine asks for it. */
  const merged = async (
    turn: Turn,
    patches: Record<string, any>[],
    step: Partial<ToolStepFacts>,
  ) => {
    const runtime = await openToolRuntime(
      deployment,
      turn.operation.id,
      JSON.stringify({
        run: patches.at(-1)!.toolRun,
        step: { mode: 'single', model: 'gpt-4o', provider: 'openai', ...step },
      }),
    );
    const patch = await merge({ operation: turn.operation, patches, ...runtime }, deployment);
    return patch as { input: any; policy?: any; toolRun: string };
  };

  const look = contextLooker(db);
  const [before, question] = [
    { createdAt: 1, id: 'msg_start_request_before', role: 'assistant' },
    { createdAt: 2, id: 'msg_start_request_now', role: 'user' },
  ];
  /** The materials as the engine has them after it asked, or nothing if they stay. */
  const lookedAt = async (
    { materials, operation }: Turn,
    asked: Partial<ContextLook> = {},
  ): Promise<undefined | (Record<string, any> & { sandbox: SandboxMaterials })> => {
    const runtime = await openToolRuntime(
      deployment,
      operation.id,
      JSON.stringify({
        run: materials.toolRun,
        step: { mode: 'single', model: 'gpt-4o', provider: 'openai' },
      }),
    );
    const patch = await look(
      {
        look: {
          enabledToolIds: ['lobe-cloud-sandbox'],
          messages: [before, question],
          sandbox: materials.sandbox as ContextLook['sandbox'],
          visibleMessageIds: [question.id],
          ...asked,
        },
        operation,
        ...runtime,
      },
      deployment,
    );
    return patch as never;
  };

  return { before, finished, lookedAt, merged, question };
};
