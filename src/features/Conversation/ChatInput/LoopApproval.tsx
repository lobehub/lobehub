'use client';

import type { LoopAction } from '@lobechat/types';
import { Button, Flexbox, Text, toast } from '@lobehub/ui';
import { nanoid } from 'nanoid';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { type LoopClient, LoopRequestError } from '@/services/agentLoop';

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

interface Props {
  action: LoopAction;
  client: LoopClient;
  onSettled: () => void;
}

const LoopApproval = ({ action, client, onSettled }: Props) => {
  const { t } = useTranslation(['chat', 'common']);
  const [busy, setBusy] = useState(false);
  const [expired, setExpired] = useState(() => Date.now() >= action.deadlineMs);
  useEffect(() => {
    const delay = action.deadlineMs - Date.now();
    if (delay > 2147483647) return;
    const id = window.setTimeout(() => setExpired(true), Math.max(0, delay));
    return () => window.clearTimeout(id);
  }, [action.deadlineMs]);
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
  if (expired) return null;
  return (
    <Flexbox gap={6}>
      <Flexbox horizontal gap={8} wrap={'wrap'}>
        <Text weight={500}>{action.name}</Text>
        <Text type={'secondary'}>{action.target}</Text>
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
