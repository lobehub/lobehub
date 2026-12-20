'use client';

import type { LoopAction } from '@lobechat/types';
import { Button, Flexbox, Text, toast } from '@lobehub/ui';
import { nanoid } from 'nanoid';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import dynamic from '@/libs/next/dynamic';
import { type LoopClient, LoopRequestError } from '@/services/agentLoop';

import { actionLabel } from './loopRun';

export const ActionName = ({ action }: { action: LoopAction }) => (
  <>
    <Text style={{ overflowWrap: 'anywhere' }} title={action.name} weight={500}>
      {actionLabel(action)}
    </Text>
    {action.target && (
      <Text style={{ overflowWrap: 'anywhere' }} type={'secondary'}>
        {action.target}
      </Text>
    )}
  </>
);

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
  const [attempts] = useState(() => new Map<Decision, string>());
  const locked = useRef(false);
  const decide = async (decision: Decision) => {
    if (locked.current || Date.now() >= action.deadlineMs) return;
    const commandId = attempts.get(decision) ?? nanoid();
    attempts.set(decision, commandId);
    locked.current = true;
    setBusy(true);
    try {
      await client.decide(action.actionId, { commandId, decision, version: action.version });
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
      <Flexbox horizontal align={'center'} gap={8} wrap={'wrap'}>
        <Button disabled={busy} size={'small'} type={'primary'} onClick={() => decide('approve')}>
          {t('loop.action.approve')}
        </Button>
        <Button disabled={busy} size={'small'} onClick={() => decide('reject')}>
          {t('loop.action.reject')}
        </Button>
        <Text type={'secondary'}>
          {t('loop.action.until', { time: new Date(action.deadlineMs).toLocaleTimeString() })}
        </Text>
      </Flexbox>
    </Flexbox>
  );
};

export default LoopApproval;
