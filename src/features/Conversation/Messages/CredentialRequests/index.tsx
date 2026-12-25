'use client';

import type { TopicCredentialRequest } from '@lobechat/types';
import { Button, Flexbox, Icon, Tag, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { CheckIcon, KeyRoundIcon } from 'lucide-react';
import { memo, useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { useTopicCredentialRequests } from '@/hooks/useTopicCredentialRequests';
import { useAgentStore } from '@/store/agent';
import { agentByIdSelectors } from '@/store/agent/selectors';

import { useConversationStore } from '../../store';
import {
  continueMessageParams,
  pickMessageRequests,
  useCredentialRequestCard,
} from './useCredentialRequestCard';

const styles = stylex.create({
  card: {
    width: '100%',
    paddingBlock: '12px',
    paddingInline: '14px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: '10px',
    backgroundColor: cssVar.colorBgElevated,
  },
  title: { fontWeight: 500 },
});

interface CardProps {
  onContinue: (keys: string[]) => void;
  request: TopicCredentialRequest;
  topicId: string;
}

const CredentialRequestCard = memo<CardProps>(({ request, topicId, onContinue }) => {
  const { t } = useTranslation('chat');
  const { pending, run, save, saved } = useCredentialRequestCard({ onContinue, request, topicId });

  const { status } = request;

  return (
    <Flexbox className={stylex.props(styles.card).className} gap={10}>
      <Flexbox horizontal align={'center'} gap={8}>
        <Icon icon={KeyRoundIcon} />
        <Text className={stylex.props(styles.title).className}>{t('credentialRequest.title')}</Text>
      </Flexbox>
      {request.reason && <Text type={'secondary'}>{request.reason}</Text>}
      <Flexbox gap={6}>
        {request.keys.map((key) => (
          <Flexbox horizontal align={'center'} gap={8} justify={'space-between'} key={key}>
            <Tag>{key}</Tag>
            {saved.has(key) ? (
              <Flexbox horizontal align={'center'} gap={4}>
                <Icon icon={CheckIcon} />
                <Text fontSize={12} type={'secondary'}>
                  {t('credentialRequest.saved')}
                </Text>
              </Flexbox>
            ) : (
              status === 'pending' && (
                <Button size={'small'} onClick={() => void save(key)}>
                  {t('credentialRequest.save')}
                </Button>
              )
            )}
          </Flexbox>
        ))}
      </Flexbox>
      <Text fontSize={12} type={'secondary'}>
        {status === 'allowed'
          ? t('credentialRequest.allowedHint')
          : status === 'dismissed'
            ? t('credentialRequest.dismissedHint')
            : status === 'revoked'
              ? t('credentialRequest.revokedHint')
              : t('credentialRequest.hint')}
      </Text>
      <Flexbox horizontal gap={8} justify={'flex-end'}>
        {status === 'pending' && (
          <>
            <Button
              loading={pending === 'dismiss'}
              size={'small'}
              onClick={() => void run('dismiss')}
            >
              {t('credentialRequest.dismiss')}
            </Button>
            <Button
              loading={pending === 'allow'}
              size={'small'}
              type={'primary'}
              onClick={() => void run('allow')}
            >
              {t('credentialRequest.allow')}
            </Button>
          </>
        )}
        {status === 'allowed' && (
          <Button loading={pending === 'revoke'} size={'small'} onClick={() => void run('revoke')}>
            {t('credentialRequest.revoke')}
          </Button>
        )}
        {(status === 'dismissed' || status === 'revoked') && (
          <Button loading={pending === 'dismiss'} size={'small'} onClick={() => void run('reopen')}>
            {t('credentialRequest.reopen')}
          </Button>
        )}
      </Flexbox>
    </Flexbox>
  );
});

CredentialRequestCard.displayName = 'CredentialRequestCard';

interface CredentialRequestsProps {
  /** The agent whose messages these are; only an external agent posts these cards. */
  agentId?: string | null;
  /** The message, or the messages of a group, the cards may belong to. */
  messageIds: string[];
}

/**
 * Credential cards an external agent's run posted under its reply (`lh vault request`). Only the
 * person the run asked gets them from the server; answering one never shows a value to the agent.
 * Allowing sends a message asking the agent to carry on, as a Channel card does: its next run
 * here has the keys in its environment.
 */
const CredentialRequests = memo<CredentialRequestsProps>(({ agentId, messageIds }) => {
  const { t } = useTranslation('chat');
  const topicId = useConversationStore((s) => s.context.topicId);
  const visitor = useConversationStore((s) => !!s.context.agentShareId);
  const sendMessage = useConversationStore((s) => s.sendMessage);
  const external = useAgentStore((s) =>
    agentId ? agentByIdSelectors.isAgentHeterogeneousById(agentId)(s) : false,
  );
  const { data } = useTopicCredentialRequests(external && !visitor ? topicId : null);

  const requests = useMemo(
    () => pickMessageRequests(data?.requests, messageIds),
    [data, messageIds],
  );

  const onContinue = useCallback(
    (keys: string[]) => {
      void sendMessage(
        continueMessageParams(t('credentialRequest.continueMessage', { keys: keys.join(', ') })),
      );
    },
    [sendMessage, t],
  );

  if (!topicId || requests.length === 0) return null;

  return (
    <Flexbox gap={8} width={'100%'}>
      {requests.map((request) => (
        <CredentialRequestCard
          key={request.id}
          request={request}
          topicId={topicId}
          onContinue={onContinue}
        />
      ))}
    </Flexbox>
  );
});

CredentialRequests.displayName = 'CredentialRequests';

export default CredentialRequests;
