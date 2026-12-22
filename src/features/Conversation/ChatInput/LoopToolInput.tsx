'use client';

import { validateMcpElicitationRequest } from '@lobechat/mcp-elicitation/form';
import type { LoopAction, LoopToolAnswer, LoopToolInput } from '@lobechat/types';
import { Button, Flexbox, Spin, Text } from '@lobehub/ui';
import type { ElicitRequestParams, ElicitResult } from '@modelcontextprotocol/client';
import { nanoid } from 'nanoid';
import { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import InlineErrorText from '@/components/InlineErrorText';
import { type LoopClient, LoopRequestError } from '@/services/agentLoop';

import { McpRequestForm } from '../InterventionBar/McpRequestForm';
import { useConversationStore } from '../store';
import { LoopControlScope, useLoopControl } from './useLoopControl';

type Props = {
  action: LoopAction;
  client: Pick<LoopClient, 'toolInput' | 'answer'>;
  onSettled: () => void;
};

/** Validate the entire batch before displaying its first question, including
 * the URL scheme, form controls, and the prohibition on collecting secrets. */
function validate(input: LoopToolInput, version?: number, round?: number) {
  const entries = Object.entries(input.requests) as [string, ElicitRequestParams][];
  if (
    !entries.length ||
    (version !== undefined && input.version !== version) ||
    (round !== undefined && input.round !== round)
  )
    throw new Error('Stale tool input');
  for (const [, request] of entries) validateMcpElicitationRequest(request);
  return { entries, round: input.round, version: input.version };
}

type Batch = ReturnType<typeof validate>;
type Responses = LoopToolAnswer['responses'];

export default function LoopToolInputCard(props: Props) {
  const { agentId, topicId, threadId, workspaceSlug } = useConversationStore((s) => s.context);
  const { actionId, callId, argsDigest, version, inputRound } = props.action;
  const identity = JSON.stringify([
    agentId,
    workspaceSlug,
    topicId,
    threadId,
    actionId,
    callId,
    argsDigest,
    version,
    props.action.inputVersion,
    inputRound,
  ]);
  return (
    <LoopControlScope client={props.client} identity={identity}>
      <ScopedInput {...props} />
    </LoopControlScope>
  );
}

function ScopedInput(props: Props) {
  const { action, client, onSettled } = props;
  const { t } = useTranslation(['plugin', 'chat']);
  const { actionId, inputVersion, inputRound } = action;
  const [revoked, setRevoked] = useState(false);
  const {
    data: batch,
    error,
    isValidating,
    mutate,
  } = useLoopControl(
    'loop-tool-input',
    async (signal) => validate(await client.toolInput(actionId, signal), inputVersion, inputRound),
    { onSuccess: () => setRevoked(false) },
  );
  if (error || revoked)
    return (
      <Flexbox horizontal align={'center'} gap={8} wrap={'wrap'}>
        <InlineErrorText>{t('mcpElicitation.readError')}</InlineErrorText>
        <Button
          loading={isValidating}
          onClick={() => {
            onSettled();
            void mutate();
          }}
        >
          {t('chat:loop.action.retry')}
        </Button>
      </Flexbox>
    );
  if (!batch) return <Spin />;
  return <BatchQuestions {...props} batch={batch} onRevoked={() => setRevoked(true)} />;
}

function BatchQuestions({
  action,
  client,
  onSettled,
  batch,
  onRevoked,
}: Props & { batch: Batch; onRevoked: () => void }) {
  const { t } = useTranslation('plugin');
  const { actionId, deadlineMs } = action;
  const [responses, setResponses] = useState<Responses>({});
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState<LoopToolAnswer>();
  const locked = useRef(false);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const submit = async (answer: LoopToolAnswer) => {
    if (!mounted.current || locked.current || Date.now() >= deadlineMs) return;
    locked.current = true;
    setBusy(true);
    try {
      const result = await client.answer(actionId, answer);
      if (!mounted.current) return;
      if (!result.accepted && !result.duplicate) throw new Error('Tool input was not accepted');
      onSettled();
    } catch (error) {
      if (!mounted.current) return;
      if (error instanceof LoopRequestError && [401, 403, 404, 409, 410].includes(error.status)) {
        onRevoked();
        onSettled();
        return;
      }
      // A lost response must not turn an edit into a new command. Retry the
      // exact immutable batch with the same idempotency key.
      locked.current = false;
      setRetry(answer);
      setBusy(false);
    }
  };

  if (retry)
    return (
      <Flexbox horizontal align={'center'} gap={8} wrap={'wrap'}>
        <InlineErrorText>{t('mcpElicitation.submitError')}</InlineErrorText>
        <Button disabled={busy} loading={busy} onClick={() => submit(retry)}>
          {t('mcpElicitation.retry')}
        </Button>
      </Flexbox>
    );
  const index = Object.keys(responses).length;
  const [id, request] = batch.entries[index];
  const more = index + 1 < batch.entries.length;
  const respond = async ({ action: decision, content }: ElicitResult) => {
    const response =
      request.mode === 'url' || decision !== 'accept'
        ? { action: decision }
        : { action: decision, content };
    const answers: Responses = { ...responses, [id]: response };
    if (more && decision !== 'cancel') {
      setResponses(answers);
      return;
    }
    const remaining =
      decision === 'cancel'
        ? Object.fromEntries(
            batch.entries.slice(index + 1).map(([key]) => [key, { action: 'cancel' as const }]),
          )
        : {};
    await submit({
      commandId: nanoid(),
      round: batch.round,
      version: batch.version,
      responses: { ...answers, ...remaining },
    });
  };
  return (
    <Flexbox gap={8} style={{ overflowWrap: 'anywhere', minWidth: 0 }}>
      {batch.entries.length > 1 && (
        <Text type={'secondary'}>
          {t('mcpElicitation.progress', { current: index + 1, total: batch.entries.length })}
        </Text>
      )}
      <McpRequestForm
        disabled={busy}
        key={id}
        nextRequest={more}
        request={request}
        onResponse={respond}
      />
    </Flexbox>
  );
}
