import { A2uiManifest } from '@lobechat/builtin-tool-a2ui';
import { A2uiExecutionRuntime } from '@lobechat/builtin-tool-a2ui/executionRuntime';
import {
  type ExecutionPlan,
  executionTargetToRuntimeMode,
  type LiveSurfaceRuntimeTarget,
} from '@lobechat/types';

import { LiveSurfaceService } from '@/server/services/liveSurface';

import { type ServerRuntimeRegistration } from './types';

/** Stateless fallback when no serverDB / sandbox runtime is attached. */
const staticRuntime = new A2uiExecutionRuntime();

const resolveRuntimeFromExecutionPlan = (
  plan: ExecutionPlan | undefined,
): { deviceId?: string; runtime: LiveSurfaceRuntimeTarget } | null => {
  if (!plan) return null;
  const mode = executionTargetToRuntimeMode(plan.target);
  if (mode === 'local') {
    const deviceId =
      plan.kind === 'device' || plan.kind === 'device-wakeable' ? plan.deviceId : undefined;
    return { deviceId, runtime: 'device_sandbox' };
  }
  if (mode === 'cloud') {
    return { runtime: 'cloud_sandbox' };
  }
  return null;
};

export const a2uiRuntime: ServerRuntimeRegistration = {
  factory: (context) => {
    const inheritedRuntime = resolveRuntimeFromExecutionPlan(context.executionPlan);
    if (!context.serverDB || !context.userId || !inheritedRuntime) {
      return staticRuntime;
    }

    const service = new LiveSurfaceService(
      context.serverDB,
      context.userId,
      context.workspaceId ?? undefined,
    );

    return new A2uiExecutionRuntime({
      liveSurfaceDelegate: {
        createLiveSurface: (params) =>
          service.create(
            {
              ...params,
              sandbox: {
                ...params.sandbox,
                deviceId: inheritedRuntime.deviceId,
                runtime: inheritedRuntime.runtime,
              },
            },
            {
              agentId: context.agentId,
              messageId: context.assistantMessageId ?? context.messageId,
              threadId: context.threadId,
              topicId: context.topicId,
            },
          ),
        repairLiveSurfaceScript: (params) =>
          service.repairScript({
            sandbox: {
              ...params.sandbox,
              deviceId: inheritedRuntime.deviceId,
              runtime: inheritedRuntime.runtime,
            },
            surfaceId: params.surfaceId,
          }),
      },
    });
  },
  identifier: A2uiManifest.identifier,
};
