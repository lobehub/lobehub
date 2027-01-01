'use client';

import { isManagedCredentialEnvName } from '@lobechat/local-file-shell/managed-credential-env';
import type { TaskCredentialAllowanceView } from '@lobechat/types';
import { Block, Button, Checkbox, cssVar, Flexbox, Icon, Popover, Text, toast } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { KeyRoundIcon } from 'lucide-react';
import { memo, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import type { ContextCredSummary } from '@/helpers/claudeCodeTokenCred';
import { useCredsForContext } from '@/hooks/useScopedCreds';
import { useClientDataSWR } from '@/libs/swr';
import { lambdaClient } from '@/libs/trpc/client';
import { useTaskStore } from '@/store/task';
import { taskActivitySelectors, taskDetailSelectors } from '@/store/task/selectors';

import { taskDetailLayoutStyles as styles } from './taskDetailLayoutStyles';

const SWR_KEY = 'task/credentialAllowance';

/**
 * Whether a run can have the credential in its environment, by the rule of the vault's own lookup.
 * One a member shared from their personal vault is for sandboxes only, and a linked account's token
 * is named after its key.
 */
const isDeliverable = ({ key, ownerType, type }: ContextCredSummary) =>
  ownerType !== 'user' &&
  (type === 'kv-env' || (type === 'oauth' && isManagedCredentialEnvName(key)));

/**
 * Saved credentials a scheduled Task's own runs may use, in the properties rail's execution group.
 *
 * Only the Task's responsible person changes it, and the server checks that again. Everyone else
 * sees which keys are allowed, read-only. The allowance is bound to what the Task says, the feedback
 * on it, the Agent and the responsible person, so the key of the query carries them: after a change
 * the row shows why the keys stopped and offers to confirm them again.
 */
const TaskCredentialConfig = memo(() => {
  const { t } = useTranslation('chat');
  const taskId = useTaskStore(taskDetailSelectors.activeTaskId);
  const automationMode = useTaskStore(taskDetailSelectors.activeTaskAutomationMode);
  const agentId = useTaskStore(taskDetailSelectors.activeTaskAgentId);
  const assigneeUserId = useTaskStore(taskDetailSelectors.activeTaskAssigneeUserId);
  const instruction = useTaskStore(taskDetailSelectors.activeTaskInstruction);
  const description = useTaskStore(taskDetailSelectors.activeTaskDescription);
  const name = useTaskStore(taskDetailSelectors.activeTaskName);
  const feedback = useTaskStore(taskActivitySelectors.activeTaskFeedbackKey);

  const { data, mutate } = useClientDataSWR<TaskCredentialAllowanceView>(
    taskId && automationMode
      ? [SWR_KEY, taskId, agentId, assigneeUserId, name, description, instruction, feedback]
      : null,
    () => lambdaClient.task.getCredentialAllowance.query({ id: taskId! }),
  );
  const canEdit = !!data?.canEdit;
  const [open, setOpen] = useState(false);
  const { data: creds } = useCredsForContext(open && canEdit);
  const [picked, setPicked] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) setPicked(data?.keys ?? []);
  }, [open, data?.keys]);

  if (!taskId || !automationMode || !data) return null;
  const allowedKeys = data.keys ?? [];
  if (!canEdit && allowedKeys.length === 0) return null;

  const stale = !!data.status && data.status !== 'active';

  const save = async (keys: string[]) => {
    setSaving(true);
    try {
      await lambdaClient.task.setCredentialAllowance.mutate({ id: taskId, keys });
      await mutate();
      setOpen(false);
      toast.success(
        keys.length ? t('taskDetail.credentials.saved') : t('taskDetail.credentials.cleared'),
      );
    } catch (error) {
      toast.error((error as Error).message);
    } finally {
      setSaving(false);
    }
  };

  // Every key the runs can use, plus allowed ones no longer listed, so they can still be unticked.
  const names = new Map((creds ?? []).filter(isDeliverable).map((cred) => [cred.key, cred.name]));
  const options = [...new Set([...names.keys(), ...allowedKeys])].toSorted();

  const content = (
    <Flexbox gap={12} style={{ maxWidth: 320 }}>
      <Flexbox gap={4}>
        <Text weight={500}>{t('taskDetail.credentials.title')}</Text>
        <Text fontSize={12} type={'secondary'}>
          {t('taskDetail.credentials.desc')}
        </Text>
      </Flexbox>
      {options.length === 0 ? (
        <Text fontSize={12} type={'secondary'}>
          {t('taskDetail.credentials.none')}
        </Text>
      ) : (
        <Flexbox gap={6} style={{ maxHeight: 240, overflowY: 'auto' }}>
          {options.map((key) => (
            <Checkbox
              checked={picked.includes(key)}
              key={key}
              onChange={(checked) =>
                setPicked((prev) => (checked ? [...prev, key] : prev.filter((k) => k !== key)))
              }
            >
              {names.get(key) && names.get(key) !== key ? (
                <Flexbox>
                  <Text>{names.get(key)}</Text>
                  <Text code fontSize={12} type={'secondary'}>
                    {key}
                  </Text>
                </Flexbox>
              ) : (
                <code>{key}</code>
              )}
            </Checkbox>
          ))}
        </Flexbox>
      )}
      <Flexbox horizontal gap={8} justify={'flex-end'}>
        {allowedKeys.length > 0 && (
          <Button disabled={saving} size={'small'} onClick={() => save([])}>
            {t('taskDetail.credentials.clear')}
          </Button>
        )}
        <Button
          disabled={picked.length === 0}
          loading={saving}
          size={'small'}
          type={'primary'}
          onClick={() => save(picked)}
        >
          {stale ? t('taskDetail.credentials.confirm') : t('taskDetail.credentials.save')}
        </Button>
      </Flexbox>
    </Flexbox>
  );

  const row = (
    <Block
      horizontal
      align="center"
      className={stylex.props(styles.propertyItem).className}
      clickable={canEdit}
      gap={8}
      title={canEdit ? undefined : t('taskDetail.credentials.readonly')}
      variant={'borderless'}
    >
      <span {...stylex.props(styles.propertyIcon)}>
        <Icon
          color={stale ? cssVar.colorWarning : cssVar.colorTextTertiary}
          icon={KeyRoundIcon}
          size={ICON_SIZE.sm}
        />
      </span>
      {allowedKeys.length === 0 ? (
        <Text style={{ color: cssVar.colorTextTertiary, fontSize: 'inherit' }}>
          {t('taskDetail.credentials.empty')}
        </Text>
      ) : (
        <Text ellipsis style={{ fontSize: 'inherit', minWidth: 0 }} weight={500}>
          {stale
            ? t(`taskDetail.credentials.status.${data.status}` as never)
            : allowedKeys.join(', ')}
        </Text>
      )}
    </Block>
  );

  if (!canEdit) return row;

  return (
    <Popover
      content={content}
      open={open}
      placement={'leftTop'}
      trigger={'click'}
      onOpenChange={setOpen}
    >
      {row}
    </Popover>
  );
});

TaskCredentialConfig.displayName = 'TaskCredentialConfig';

export default TaskCredentialConfig;
