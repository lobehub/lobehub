import { toast } from '@lobehub/ui';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import {
  useClearExecutionTargetOverride,
  useSelectExecutionTarget,
} from '@/features/ChatInput/hooks/useSelectExecutionTarget';

import type { EnvironmentPick } from './EnvironmentTargetSelect';
import type { ExecutionScope, ScopedTarget } from './executionScope';
import { useTargetName } from './useTargetName';

const isRestorable = (pick: Partial<ScopedTarget> | 'follow'): pick is EnvironmentPick =>
  pick === 'follow' ||
  (!!pick.target && pick.target !== 'none' && (pick.target !== 'device' || !!pick.deviceId));

/**
 * Saves a row's pick and offers to undo it. A pick moves every later topic, on
 * the workspace row for every member, so the way back stays one click away.
 */
export const useEnvironmentPick = (
  agentId: string,
  scope: ExecutionScope | undefined,
  current: Partial<ScopedTarget> | 'follow',
) => {
  const { t } = useTranslation(['setting', 'common']);
  const targetName = useTargetName();
  const select = useSelectExecutionTarget(agentId, { scope });
  const clear = useClearExecutionTargetOverride(agentId);

  const apply = (pick: EnvironmentPick): Promise<boolean> =>
    pick === 'follow' ? clear() : select(pick.target, pick.deviceId);
  // Both writers close over the config they rendered with. An undo comes later,
  // so it goes through the latest one instead of restoring that whole snapshot.
  const latestApply = useRef(apply);
  useEffect(() => {
    latestApply.current = apply;
  });

  return async (pick: EnvironmentPick) => {
    const previous = current;
    if (!(await apply(pick))) return;

    const saved = toast.success({
      actions: isRestorable(previous)
        ? [
            {
              label: t('settingAgent.envPage.undo'),
              onClick: () => {
                saved.close();
                void latestApply.current(previous);
              },
            },
          ]
        : undefined,
      duration: 8000,
      title:
        pick === 'follow'
          ? t('settingAgent.envPage.savedFollow')
          : t('settingAgent.envPage.saved', { name: targetName(pick) }),
    });
  };
};
