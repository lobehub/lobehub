'use client';

import {
  createCredsInputSubmit,
  type CredsWriteClient,
  findWritableCred,
  isCredTypeMismatch,
  saveCredsInput,
} from '@lobechat/builtin-tool-creds/client';
import { SecretInputView } from '@lobechat/shared-tool-ui/secret-input';
import { Flexbox, Tag, Text } from '@lobehub/ui';
import { memo, useCallback, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useClientDataSWR } from '@/libs/swr';
import { createWorkspaceLambdaClient } from '@/libs/trpc/client';
import { credsInputRequestService } from '@/services/credsInputRequest';
import { isTrpcErrorCode } from '@/utils/trpcError';

import type { CredsInputRequestView } from './types';

/**
 * The credential store the run reads, pinned to the request's scope rather
 * than the workspace this browser has open: a workspace request writes the
 * workspace's credentials (`workspaceCreds`), a personal one the user's own.
 * `workspaceCreds` is registered in the cloud namespace, so it is cast at the
 * boundary like the in-app form does.
 */
const scopedCredsClient = (workspaceId: string | null): CredsWriteClient => {
  const client = createWorkspaceLambdaClient(workspaceId);
  return (workspaceId ? client.workspaceCreds : client.market.creds) as unknown as CredsWriteClient;
};

interface CredsRequestFormProps {
  onCancel: () => void;
  onSaved: () => void;
  request: CredsInputRequestView;
  token: string;
}

/**
 * The in-app secure form (`requestCredsInput`) on its own page. The values go
 * from the fields straight to the credential store, through the same save path
 * as the in-app form; only then is the request marked answered.
 */
const CredsRequestForm = memo<CredsRequestFormProps>(({ onCancel, onSaved, request, token }) => {
  const { t } = useTranslation('tool');
  const [error, setError] = useState<string>();
  const forbidden = useRef(false);

  const isWorkspace = !!request.workspaceId;
  const client = useMemo(() => scopedCredsClient(request.workspaceId), [request.workspaceId]);

  // Only metadata (id / key / owner / type): list responses never carry values.
  const {
    data: existing,
    error: lookupError,
    isLoading: lookingUp,
  } = useClientDataSWR(
    ['credsInputRequest:existing', request.key, request.workspaceId],
    () => findWritableCred(client, request.key, isWorkspace),
    { revalidateOnFocus: false },
  );

  // One instance per page, so a retry after a failed write does not write twice.
  const submit = useMemo(
    () =>
      createCredsInputSubmit({
        approve: async () => {
          // The credential is saved; marking the request only tells the link
          // it was used, so a failure here must not read as a failed save.
          await credsInputRequestService.complete(token).catch(() => undefined);
          onSaved();
        },
        onError: () =>
          setError(
            t(forbidden.current ? 'credsInput.notice.noPermission' : 'credsInput.saveFailed'),
          ),
        save: async (values) => {
          forbidden.current = false;
          try {
            await saveCredsInput(client, request, isWorkspace, values);
          } catch (saveError) {
            forbidden.current = isTrpcErrorCode(saveError, 'FORBIDDEN');
            throw saveError;
          }
        },
      }),
    [client, isWorkspace, onSaved, request, t, token],
  );

  const handleSubmit = useCallback(
    async (values: Record<string, string>) => {
      setError(undefined);
      await submit(values);
    },
    [submit],
  );

  const typeMismatch = isCredTypeMismatch(existing, request.type);

  // Submitting before the existing-key lookup settles would overwrite a
  // credential without the Update label or the overwrite warning.
  let blockedReason: string | undefined;
  if (lookupError)
    blockedReason = t(
      isTrpcErrorCode(lookupError, 'FORBIDDEN')
        ? 'credsInput.notice.noPermission'
        : 'credsInput.notice.lookupFailed',
    );
  else if (typeMismatch)
    blockedReason = t('credsInput.notice.typeMismatch', {
      key: request.key,
      type: existing?.type,
    });

  return (
    <SecretInputView
      blockedReason={blockedReason}
      disabled={lookingUp}
      error={error}
      fields={request.fieldNames}
      labels={{
        cancel: t('credsInput.link.cancel'),
        confirmProse: t('credsInput.proseConfirm'),
        placeholder: (field) => t('credsInput.placeholder', { field }),
        proseWarning: (fields) => t('credsInput.proseWarning', { fields: fields.join(', ') }),
        submit: t(existing ? 'credsInput.update' : 'credsInput.submit'),
        submitting: t('credsInput.submitting'),
      }}
      notice={
        <Flexbox gap={8}>
          <Flexbox gap={4}>
            <Flexbox horizontal align={'center'} gap={8}>
              <Text strong>{request.name || request.key}</Text>
              <Tag>{request.key}</Tag>
            </Flexbox>
            {request.description && <Text type={'secondary'}>{request.description}</Text>}
          </Flexbox>
          <Text fontSize={12} type={'secondary'}>
            {t(isWorkspace ? 'credsInput.notice.workspace' : 'credsInput.notice.personal')}
          </Text>
          {existing && !typeMismatch && (
            <Text fontSize={12} type={'warning'}>
              {t('credsInput.notice.overwrite', { key: request.key })}
            </Text>
          )}
        </Flexbox>
      }
      onCancel={onCancel}
      onSubmit={handleSubmit}
    />
  );
});

CredsRequestForm.displayName = 'CredsRequestForm';

export default CredsRequestForm;
