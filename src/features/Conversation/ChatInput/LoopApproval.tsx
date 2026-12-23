'use client';

import { PLUGIN_SCHEMA_SEPARATOR } from '@lobechat/const';
import type { LoopAction } from '@lobechat/types';
import { Button, Flexbox, Input, Text, toast } from '@lobehub/ui';
import dayjs from 'dayjs';
import { nanoid } from 'nanoid';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import dynamic from '@/libs/next/dynamic';
import { type LoopClient, LoopRequestError } from '@/services/agentLoop';

import { actionLabel, isLocalDeviceAction, requiresFileVersion } from './loopRun';

export const ActionName = ({ action }: { action: LoopAction }) => {
  const { t } = useTranslation('plugin');
  const apiName = isLocalDeviceAction(action)
    ? action.name.split(PLUGIN_SCHEMA_SEPARATOR)[1]
    : undefined;
  const label =
    apiName && /^[a-zA-Z][\da-zA-Z]*$/.test(apiName)
      ? t(`builtins.lobe-local-system.apiName.${apiName}`, { defaultValue: apiName })
      : actionLabel(action);
  return (
    <>
      <Text style={{ overflowWrap: 'anywhere' }} title={action.name} weight={500}>
        {label}
      </Text>
      {action.target && (
        <Text style={{ overflowWrap: 'anywhere' }} type={'secondary'}>
          {action.target}
        </Text>
      )}
    </>
  );
};

type Decision = 'approve' | 'reject';

const channelName = 'lobehub-loop-approvals';
export const watchDecisions = (listener: () => void) => {
  if (typeof BroadcastChannel === 'undefined') return;
  const channel = new BroadcastChannel(channelName);
  channel.onmessage = listener;
  return () => channel.close();
};
const announceDecision = () => {
  if (typeof BroadcastChannel === 'undefined') return;
  const channel = new BroadcastChannel(channelName);
  // Other tabs must read their own authorized scope. No action information leaves this tab.
  channel.postMessage('revalidate');
  channel.close();
};

const LoopToolInputCard = dynamic(() => import('./LoopToolInput'), { ssr: false });

interface Props {
  action: LoopAction;
  client: LoopClient;
  onSettled: () => void;
}

const LoopApproval = (props: Props) => {
  if (!props.action.inputRequired) return <DecisionCard {...props} />;
  const { action } = props;
  return (
    <Flexbox gap={8}>
      <Flexbox horizontal gap={8} wrap={'wrap'}>
        <ActionName action={action} />
      </Flexbox>
      <LoopToolInputCard
        {...props}
        key={action.inputRound}
        onSettled={() => {
          announceDecision();
          props.onSettled();
        }}
      />
    </Flexbox>
  );
};

const DecisionCard = ({ action, client, onSettled }: Props) => {
  const { t } = useTranslation(['chat', 'common']);
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState('');
  const [attempts] = useState(() => new Map<string, string>());
  const locked = useRef(false);
  const showDirectory = isLocalDeviceAction(action);
  const checkingDirectory = showDirectory && action.workingDirectory === undefined;
  const bindFile = requiresFileVersion(action);
  const canApprove =
    !checkingDirectory && (!bindFile || (!!action.workingDirectory && !!action.resourceVersion));
  const decide = async (decision: Decision) => {
    if (locked.current || Date.now() >= action.deadlineMs) return;
    if (decision === 'approve' && !canApprove) return;
    const resourceVersion = bindFile && decision === 'approve' ? action.resourceVersion : undefined;
    const text = decision === 'reject' ? reason.trim() : '';
    const attempt = JSON.stringify([
      action.actionId,
      action.version,
      decision,
      resourceVersion,
      text,
    ]);
    const commandId = attempts.get(attempt) ?? nanoid();
    attempts.set(attempt, commandId);
    locked.current = true;
    setBusy(true);
    try {
      await client.decide(action.actionId, {
        commandId,
        decision,
        ...(resourceVersion && { resourceVersion }),
        ...(text && { text }),
        version: action.version,
      });
      announceDecision();
      toast.success(t('loop.command.accepted'));
    } catch (error) {
      if (error instanceof LoopRequestError && error.status === 409)
        toast.info(t('loop.action.changed'));
      else toast.error(t('operationFailed', { ns: 'common' }));
    } finally {
      locked.current = false;
      setBusy(false);
      onSettled();
    }
  };
  return (
    <Flexbox gap={6}>
      <Flexbox horizontal gap={8} wrap={'wrap'}>
        <ActionName action={action} />
        <Text type={'secondary'}>{t('loop.action.pending')}</Text>
      </Flexbox>
      {showDirectory && (
        <div role={'status'} style={{ overflowWrap: 'anywhere' }}>
          {checkingDirectory ? (
            t('loop.action.directoryLoading')
          ) : action.workingDirectory === null ? (
            t('loop.action.directoryDefault')
          ) : (
            <>
              <Text type={'secondary'}>{t('loop.action.directory')}</Text>{' '}
              <code dir={'ltr'} style={{ whiteSpace: 'pre-wrap' }}>
                {action.workingDirectory}
              </code>
            </>
          )}
          {bindFile && !checkingDirectory && (
            <div>
              {canApprove ? (
                <>
                  <Text type={'secondary'}>{t('loop.action.fileVersion')}</Text>{' '}
                  <code dir={'ltr'}>{action.resourceVersion}</code>
                </>
              ) : (
                t('loop.action.fileVersionUnavailable')
              )}
            </div>
          )}
        </div>
      )}
      <pre
        style={{
          margin: 0,
          maxHeight: '15vh',
          overflow: 'auto',
          overflowWrap: 'anywhere',
          whiteSpace: 'pre-wrap',
        }}
      >
        {action.arguments}
      </pre>
      <Input
        aria-label={t('tool.intervention.rejectReasonPlaceholder')}
        disabled={busy}
        placeholder={t('tool.intervention.rejectReasonPlaceholder')}
        size={'small'}
        value={reason}
        onChange={(event) => setReason(event.target.value)}
      />
      <Flexbox horizontal align={'center'} gap={8} wrap={'wrap'}>
        <Button
          disabled={busy || !canApprove}
          size={'small'}
          type={'primary'}
          onClick={() => decide('approve')}
        >
          {t('loop.action.approve')}
        </Button>
        <Button disabled={busy} size={'small'} onClick={() => decide('reject')}>
          {t('loop.action.reject')}
        </Button>
        <Text type={'secondary'}>
          {t('loop.action.until', { time: dayjs(action.deadlineMs).format('MM-DD HH:mm') })}
        </Text>
      </Flexbox>
    </Flexbox>
  );
};

export default LoopApproval;
