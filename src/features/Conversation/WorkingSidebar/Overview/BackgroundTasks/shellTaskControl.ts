import {
  observeCommandOutput,
  type ShellBackgroundTask,
  type ShellCommandObservation,
} from '@lobechat/tool-runtime';

import { cloudSandboxService } from '@/services/cloudSandbox';
import { deviceService } from '@/services/device';
import { localFileService } from '@/services/electron/localFileService';
import { messageService } from '@/services/message';
import { useChatStore } from '@/store/chat';

import type { ShellTaskTarget } from './shellTaskList';

export type ShellTaskPeek =
  | { observation: ShellCommandObservation; status: 'ok' }
  | { status: 'unavailable' | 'unsupported' };

interface ShellTaskRef {
  taskId: string;
  topicId?: string | null;
}

const UNAVAILABLE = { status: 'unavailable' } as const;

const peek = async (target: ShellTaskTarget, { taskId, topicId }: ShellTaskRef) => {
  switch (target.kind) {
    case 'ipc': {
      const observation = observeCommandOutput(
        await localFileService.getCommandOutput({ shell_id: taskId, timeout: 0 }),
      );
      return observation ? { observation, status: 'ok' as const } : UNAVAILABLE;
    }
    case 'device': {
      const reply = await deviceService.getShellCommandStatus(
        { deviceId: target.deviceId, shellId: taskId },
        target.scope,
      );
      return reply.status === 'ok' ? reply : UNAVAILABLE;
    }
    case 'sandbox': {
      if (!topicId) return UNAVAILABLE;
      const reply = await cloudSandboxService.getCommandStatus(taskId, topicId);
      if (reply.status === 'ok' || reply.status === 'unsupported') return reply;
      return UNAVAILABLE;
    }
  }
};

export const peekShellTask = async (
  target: ShellTaskTarget,
  ref: ShellTaskRef,
): Promise<ShellTaskPeek> => {
  try {
    return await peek(target, ref);
  } catch (error) {
    console.error('[BackgroundTasks] command status check failed:', error);
    return UNAVAILABLE;
  }
};

export const killShellTask = async (
  target: ShellTaskTarget,
  { taskId, topicId }: ShellTaskRef,
): Promise<boolean> => {
  switch (target.kind) {
    case 'ipc': {
      return (await localFileService.killCommand({ shell_id: taskId })).success;
    }
    case 'device': {
      const reply = await deviceService.killShellCommand(
        { deviceId: target.deviceId, shellId: taskId },
        target.scope,
      );
      return reply.status === 'ok';
    }
    case 'sandbox': {
      if (!topicId) return false;
      const result = await cloudSandboxService.callTool(
        'killCommand',
        { commandId: taskId },
        { topicId },
      );
      return result.success && result.result?.success !== false;
    }
  }
};

export const persistShellTask = (messageId: string, task: ShellBackgroundTask) => {
  useChatStore.getState().internal_dispatchMessage({
    id: messageId,
    key: 'backgroundTask',
    type: 'updatePluginState',
    value: task,
  });
  messageService
    .updateToolMessage(messageId, { pluginState: { backgroundTask: task } })
    .catch((error) => console.error('[BackgroundTasks] failed to persist command state:', error));
};
