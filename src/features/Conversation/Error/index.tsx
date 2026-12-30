import { isDesktop } from '@lobechat/const';
import { HeterogeneousAgentSessionErrorCode } from '@lobechat/electron-client-ipc';
import { readHeterogeneousErrorContext } from '@lobechat/heterogeneous-agents/errors';
import { getErrorCodeSpec } from '@lobechat/model-runtime/errors';
import {
  AgentRuntimeErrorType,
  ChatErrorType,
  type ChatMessageError,
  type ErrorType,
  type ILobeAgentRuntimeErrorType,
  type IToolErrorType,
} from '@lobechat/types';
import { isRecord } from '@lobechat/utils/object';
import { type AlertProps, Block, Flexbox, Highlighter, Skeleton, toast } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { memo, type ReactNode, useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { useHeteroAccountSwitchAction } from '@/business/client/heteroQuota/useHeteroAccountSwitchAction';
import { useHeteroRateLimitUpgradeAction } from '@/business/client/heteroQuota/useHeteroRateLimitUpgradeAction';
import useBusinessErrorAlertConfig from '@/business/client/hooks/useBusinessErrorAlertConfig';
import useBusinessErrorContent from '@/business/client/hooks/useBusinessErrorContent';
import useRenderBusinessChatErrorFooter from '@/business/client/hooks/useRenderBusinessChatErrorFooter';
import useRenderBusinessChatErrorMessageExtra from '@/business/client/hooks/useRenderBusinessChatErrorMessageExtra';
import ErrorContent from '@/features/Conversation/ChatItem/components/ErrorContent';
import { useConversationResourceAccess } from '@/features/Conversation/hooks/useConversationResourceAccess';
import { createTopicForwardModal } from '@/features/Conversation/MessageForward/TopicForwardModal';
import {
  contextSelectors,
  dataSelectors,
  useConversationStore,
} from '@/features/Conversation/store';
import HeterogeneousAgentStatusGuide from '@/features/Electron/HeterogeneousAgent/StatusGuide';
import type {
  HeterogeneousAgentScheduleState,
  HeterogeneousAgentStatusGuideProps,
} from '@/features/Electron/HeterogeneousAgent/StatusGuide/types';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { usePermission } from '@/hooks/usePermission';
import { useProviderName } from '@/hooks/useProviderName';
import dynamic from '@/libs/next/dynamic';
import { binaryService } from '@/services/electron/binary';
import { useChatStore } from '@/store/chat';
import { topicSelectors } from '@/store/chat/selectors';
import { serverConfigSelectors, useServerConfigStore } from '@/store/serverConfig';
import { getRuntimeErrorMessage } from '@/utils/locale/runtimeErrorMessage';

import ChatInvalidAPIKey from './ChatInvalidApiKey';
import { readClientLlmWait } from './clientLlmWait';
import { type DedicatedErrorCardType, isDedicatedErrorCardType } from './dedicatedErrorCards';
import { isHeterogeneousAgentStatusGuideError } from './heterogeneous';
import { getResponseTimeoutMessage } from './responseTimeoutMessage';
import { useHeterogeneousAutoRetry } from './useHeterogeneousAutoRetry';
import { useRefusedEngine } from './useRefusedEngine';
import WorkingDirectoryStatusGuide from './WorkingDirectoryStatusGuide';

const styles = stylex.create({
  // The error cards have no fill of their own; this keeps a footer that tucks
  // behind the card from showing through it.
  cardAboveFooter: {
    position: 'relative',
    borderRadius: 12,
    backgroundColor: cssVar.colorBgContainer,
  },
});

// Re-export so existing barrel consumers (ContentBlock, message action bar) can
// keep importing the guard from '@/features/Conversation/Error'.
export { isHeterogeneousAgentStatusGuideError } from './heterogeneous';

const providerCredentialErrorTypes = new Set<unknown>([
  AgentRuntimeErrorType.InvalidProviderAPIKey,
  AgentRuntimeErrorType.InvalidBedrockCredentials,
  AgentRuntimeErrorType.InvalidVertexCredentials,
  AgentRuntimeErrorType.InvalidGithubToken,
  AgentRuntimeErrorType.InvalidGithubCopilotToken,
]);

interface ErrorMessageData {
  error?: ChatMessageError | null;
  id: string;
}

const getRawErrorMessage = (error?: ChatMessageError | null) => {
  if (!error) return;

  if (typeof error.message === 'string' && error.message.trim()) {
    return error.message;
  }

  if (
    error.body &&
    typeof error.body === 'object' &&
    'message' in error.body &&
    typeof error.body.message === 'string' &&
    error.body.message.trim()
  ) {
    return error.body.message;
  }

  return;
};

/**
 * Server dispatch errors keep the upstream response body verbatim in `detail`
 * (e.g. the gateway's `{"error":"TIMEOUT","success":false}`). Stringified into
 * the JSON details block it renders escaped twice, so show the parsed object.
 */
const parseJsonDetail = (detail: unknown) => {
  if (typeof detail !== 'string' || !detail.trim().startsWith('{')) return detail;
  try {
    const parsed: unknown = JSON.parse(detail);
    return isRecord(parsed) ? parsed : detail;
  } catch {
    return detail;
  }
};

const getErrorDetails = (error?: ChatMessageError | null) => {
  if (!error) return;

  const rawErrorMessage = getRawErrorMessage(error);
  if (!rawErrorMessage) return error.body;
  if (isRecord(error.body)) {
    if (!('detail' in error.body)) return { ...error.body, message: rawErrorMessage };

    const { detail, ...rest } = error.body;
    // A message that only repeats the raw detail adds nothing to the block.
    return detail === rawErrorMessage
      ? { ...rest, detail: parseJsonDetail(detail) }
      : { ...rest, detail: parseJsonDetail(detail), message: rawErrorMessage };
  }
  if (error.body !== undefined) return { body: error.body, message: rawErrorMessage };

  return { message: rawErrorMessage };
};

const loading = () => (
  <Block
    align={'center'}
    padding={16}
    variant={'outlined'}
    style={{
      overflow: 'hidden',
      position: 'relative',
      width: '100%',
    }}
  >
    <Skeleton height={36} />
  </Block>
);

const ExceededContextWindowError = dynamic(() => import('./ExceededContextWindowError'), {
  loading,
  ssr: false,
});

const OllamaBizError = dynamic(() => import('./OllamaBizError'), { loading, ssr: false });

const OllamaSetupGuide = dynamic(() => import('./OllamaSetupGuide'), {
  loading,
  ssr: false,
});

const PlanLimitCard = dynamic(() => import('./PlanLimitCard'), { loading, ssr: false });

const DeprecatedModelError = dynamic(() => import('./DeprecatedModelError'), {
  loading,
  ssr: false,
});

const QuotaLimitError = dynamic(() => import('./QuotaLimitError'), { loading, ssr: false });

const TraceIdError = dynamic(() => import('./TraceIdError'), { loading, ssr: false });

const EngineRefusedCard = dynamic(() => import('./EngineRefusedCard'), {
  loading,
  ssr: false,
});
const DeviceRejectedCard = dynamic(() => import('./DeviceRejectedCard'), {
  loading,
  ssr: false,
});
const ClientLlmWaitingCard = dynamic(() => import('./ClientLlmWaitingCard'), {
  loading,
  ssr: false,
});

// `UnknownChatFetchError` is excluded: its localized copy is a generic
// "unknown error" message, so the trace-id report UI is strictly more useful.
const LEGACY_LOCALIZED_ERROR_TYPES = new Set<string>(
  Object.values(ChatErrorType)
    .map(String)
    .filter((type) => type !== ChatErrorType.UnknownChatFetchError),
);

/**
 * Whether `getRuntimeErrorMessage` resolves a dedicated localized message for
 * this error type — known runtime codes (spec table) plus legacy
 * `error:response.<X>` entries (ChatErrorType members and HTTP status codes).
 */
const hasLocalizedErrorMessage = (
  errorType?: IToolErrorType | ILobeAgentRuntimeErrorType | ErrorType,
): boolean => {
  if (errorType === undefined || errorType === null) return false;
  if (typeof errorType === 'number') return true;
  if (errorType === AgentRuntimeErrorType.HeteroAgentRuntimeError) return true;
  if (getErrorCodeSpec(String(errorType))) return true;
  return LEGACY_LOCALIZED_ERROR_TYPES.has(String(errorType));
};

const isGoogleBlockedProviderError = (error?: ChatMessageError | null): boolean => {
  if (error?.type !== 'ProviderBizError') return false;

  const body = error.body as
    | {
        context?: {
          finishReason?: unknown;
          promptFeedback?: {
            blockReason?: unknown;
          };
        };
        provider?: unknown;
      }
    | undefined;

  if (body?.provider !== 'google') return false;

  return (
    typeof body.context?.promptFeedback?.blockReason === 'string' ||
    typeof body.context?.finishReason === 'string'
  );
};

const shouldShowTraceIdError = (
  error?: ChatMessageError | null,
): error is ChatMessageError & { body: { traceId: string } } => {
  if (typeof error?.body?.traceId !== 'string') return false;
  if (isGoogleBlockedProviderError(error)) return false;

  const errorType = error.type;
  if (errorType === undefined || errorType === null) return true;
  if (typeof errorType === 'number') return false;
  if (errorType === AgentRuntimeErrorType.HeteroAgentRuntimeError) return true;

  const spec = getErrorCodeSpec(String(errorType));
  if (spec?.isFallback) return true;

  return !hasLocalizedErrorMessage(errorType);
};

// Config for the errorMessage display
const getErrorAlertConfig = (
  errorType?: IToolErrorType | ILobeAgentRuntimeErrorType | ErrorType,
): AlertProps | undefined => {
  // OpenAIBizError / ZhipuBizError / GoogleBizError / ...
  if (typeof errorType === 'string' && (errorType.includes('Biz') || errorType.includes('Invalid')))
    return {
      type: 'secondary',
    };

  switch (errorType) {
    case ChatErrorType.SystemTimeNotMatchError:
    case AgentRuntimeErrorType.AccountDeactivated:
    case AgentRuntimeErrorType.PermissionDenied:
    case AgentRuntimeErrorType.UnsupportedClient:
    case AgentRuntimeErrorType.InsufficientQuota:
    case AgentRuntimeErrorType.ModelNotFound:
    case AgentRuntimeErrorType.QuotaLimitReached:
    case AgentRuntimeErrorType.ExceededContextWindow:
    case AgentRuntimeErrorType.RequestBodyTooLarge:
    case AgentRuntimeErrorType.LocationNotSupportError: {
      return {
        type: 'secondary',
      };
    }

    case AgentRuntimeErrorType.OllamaServiceUnavailable:
    case AgentRuntimeErrorType.NoOpenAIAPIKey:
    case AgentRuntimeErrorType.ComfyUIServiceUnavailable:
    case AgentRuntimeErrorType.InvalidComfyUIArgs: {
      return {
        type: 'secondary',
      };
    }

    default: {
      return undefined;
    }
  }
};

export const useErrorContent = (error: any) => {
  const { t } = useTranslation(['error', 'modelRuntime']);
  const providerName = useProviderName(error?.body?.provider || '');
  const businessAlertConfig = useBusinessErrorAlertConfig(error?.type);
  const {
    errorType: businessErrorType,
    hideMessage,
    message: businessMessage,
  } = useBusinessErrorContent(error);

  return useMemo<AlertProps | undefined>(() => {
    if (!error) return;
    const messageError = error;
    const rawErrorMessage = getRawErrorMessage(messageError);

    if (!messageError.type) {
      if (!rawErrorMessage) return;

      return {
        message: rawErrorMessage,
        type: 'secondary',
      };
    }

    // Use business alert config if provided, otherwise fall back to default
    const alertConfig = businessAlertConfig ?? getErrorAlertConfig(messageError.type);

    // Use business error type if provided, otherwise use original
    const finalErrorType = businessErrorType ?? messageError.type;
    const translatedMessage = hideMessage
      ? undefined
      : (finalErrorType === AgentRuntimeErrorType.ProviderResponseTimeout &&
          getResponseTimeoutMessage(t, messageError.body, providerName)) ||
        getRuntimeErrorMessage(t, finalErrorType, { provider: providerName });

    return {
      message: businessMessage || translatedMessage || rawErrorMessage,
      ...alertConfig,
    };
  }, [
    businessAlertConfig,
    businessErrorType,
    businessMessage,
    error,
    hideMessage,
    providerName,
    t,
  ]);
};

interface ErrorExtraProps {
  data: ErrorMessageData;
  error?: AlertProps;
  onRegenerate?: () => void;
  /**
   * Stable scope key for the overloaded auto-retry counter (the parent user
   * message id). The group surface must pass it explicitly because its
   * `data.id` is a nested child block, not a top-level displayMessage; the
   * standalone surface omits it and the parent is resolved from `data.id`.
   */
  retryScopeId?: string;
}

const ErrorMessageExtra = memo<ErrorExtraProps>(
  ({ error: alertError, data, onRegenerate, retryScopeId }) => {
    const error = data.error;
    const { t } = useTranslation('chat');
    const navigate = useWorkspaceAwareNavigate();
    const enableBusinessFeatures = useServerConfigStore(
      serverConfigSelectors.enableBusinessFeatures,
    );
    const { allowed: canCreateContent } = usePermission('create_content');
    // Retry re-sends into the shared conversation — requires use-level General
    // access on top of the workspace-role capability.
    const { canUseResource } = useConversationResourceAccess();
    const canCreate = canCreateContent && canUseResource;
    const conversationAgentId = useConversationStore(contextSelectors.agentId);
    const conversationTopicId = useConversationStore(contextSelectors.topicId);
    const isSharedTopic = useConversationStore((s) => !!s.context?.topicShareId);
    const isSharedAgent = useConversationStore((s) => !!s.context?.agentShareId);
    // A static transcript (a render gallery, a preview, a conversation read
    // through a grant) is held, never synced: nothing behind it could take the
    // delete-and-regenerate, so it must not offer one.
    const isStaticTranscript = useConversationStore((s) => s.transcriptSource === 'static');
    const sessionErrorBody = error?.body;
    const rawErrorMessage = getRawErrorMessage(error);
    const refusedTopicId = useRefusedEngine(rawErrorMessage);
    const errorDetails = getErrorDetails(error);
    const localizedErrorMessage = hasLocalizedErrorMessage(error?.type)
      ? alertError?.message
      : undefined;
    const displayMessage = localizedErrorMessage ?? rawErrorMessage ?? alertError?.message;

    const delAndRegenerateMessage = useConversationStore((s) => s.delAndRegenerateMessage);
    const updateMessageError = useConversationStore((s) => s.updateMessageError);
    const resetHeteroOverloadRetry = useConversationStore((s) => s.resetHeteroOverloadRetry);
    // `data.id`'s own parent user message. Only present when `data.id` is a
    // top-level displayMessage that hangs off a user turn — which is exactly the
    // condition for the self-contained retry below to be able to do anything.
    const ownParentId = useConversationStore(
      (s) => dataSelectors.getDisplayMessageById(data.id)(s)?.parentId,
    );
    // Standalone surface: data.id is the top-level assistant message, so its
    // parentId is the user message. Group surface passes retryScopeId directly.
    const resolvedScopeId = retryScopeId ?? ownParentId;

    // The standalone surfaces (Assistant / Task / AgentCouncil) render this card
    // through `customErrorRender` WITHOUT an `onRegenerate`, so gating the retry
    // affordance on that prop left their error cards with no way to retry at all
    // — while the very same error inside an assistantGroup offered one. Fall back
    // to retrying this message on our own, but only advertise it when that can
    // actually run: a block that isn't a top-level displayMessage, or one with no
    // parent user turn, would delete itself and regenerate nothing.
    const canRetry = !isStaticTranscript && canCreate && (!!onRegenerate || !!ownParentId);

    const handleRetryAgentMessage = useCallback(() => {
      if (!canRetry) return;
      if (onRegenerate) {
        onRegenerate();
        return;
      }
      // Replace the failed attempt in place (delete-first, then regenerate) so
      // a transient overload/auto-retry doesn't pollute history with sibling
      // branches. Regenerate-first would switch the branch away before the
      // delete, leaving the failed attempt behind on each retry.
      void delAndRegenerateMessage(data.id);
    }, [canRetry, data.id, delAndRegenerateMessage, onRegenerate]);

    // A human-initiated retry restarts the auto-retry budget so the user isn't
    // stuck on the manual card after the cap was reached automatically.
    const handleManualRetry = useCallback(() => {
      if (resolvedScopeId) resetHeteroOverloadRetry(resolvedScopeId);
      handleRetryAgentMessage();
    }, [handleRetryAgentMessage, resetHeteroOverloadRetry, resolvedScopeId]);

    const handleHeterogeneousRetry = useCallback(async () => {
      if (
        isDesktop &&
        isHeterogeneousAgentStatusGuideError(sessionErrorBody) &&
        sessionErrorBody.code === HeterogeneousAgentSessionErrorCode.CliDetectionTimeout &&
        sessionErrorBody.agentType &&
        sessionErrorBody.command
      ) {
        const { agentType, command } = sessionErrorBody;

        try {
          await binaryService.detectHeterogeneousAgentCommand({
            agentType,
            command,
          });
        } catch (error) {
          console.error(error);
          return;
        }
      }

      handleManualRetry();
    }, [handleManualRetry, sessionErrorBody]);

    // Business cards get the surface-resolved retry rather than deriving one
    // from `data.id`: on the group surface that id is a nested content block,
    // so message-level store actions can't resolve it and silently no-op.
    const businessChatErrorMessageExtra = useRenderBusinessChatErrorMessageExtra(error, data.id, {
      onRetry: canRetry ? handleManualRetry : undefined,
    });
    const businessChatErrorFooter = useRenderBusinessChatErrorFooter(error, data.id, {
      onRetry: canRetry ? handleManualRetry : undefined,
    });
    // Business content appended below the cards that explain a user-configured
    // provider's failure; the card itself stays as it is.
    const withBusinessFooter = (card: ReactNode) =>
      enableBusinessFeatures && businessChatErrorFooter ? (
        <Flexbox>
          <div {...stylex.props(styles.cardAboveFooter)}>{card}</div>
          {businessChatErrorFooter}
        </Flexbox>
      ) : (
        card
      );

    const autoRetry = useHeterogeneousAutoRetry({
      // Must be an actual heterogeneous-agent (CC / Codex) overloaded error —
      // not just any ChatMessageError whose body happens to carry
      // `code: 'overloaded'`. This guard runs before the same predicate gates
      // the guide render below, so without it a provider/tool error rendering
      // the normal card could be silently retried.
      enabled:
        canRetry &&
        isHeterogeneousAgentStatusGuideError(sessionErrorBody) &&
        sessionErrorBody.code === HeterogeneousAgentSessionErrorCode.Overloaded,
      messageId: data.id,
      onRetry: handleRetryAgentMessage,
      scopeId: resolvedScopeId,
    });

    // Rate-limit waits are hours, not seconds, so instead of auto-retrying we let
    // the user hand the continuation off to the backend (topic `scheduled`). All
    // orchestration lives in the conversation store; this only binds the actions.
    const scheduleHeteroContinuation = useConversationStore((s) => s.scheduleHeteroContinuation);
    const cancelHeteroContinuation = useConversationStore((s) => s.cancelHeteroContinuation);
    const activeAgentId = useChatStore((s) => s.activeAgentId);
    const conversationTopic = useChatStore((s) =>
      conversationTopicId ? topicSelectors.getTopicById(conversationTopicId)(s) : undefined,
    );
    const conversationTopicScheduled = conversationTopic?.status === 'scheduled';
    const scheduledRun = conversationTopic?.metadata?.scheduledRun;
    const scheduledResetsAt =
      scheduledRun?.kind === 'resume_after_rate_limit'
        ? scheduledRun.rateLimit?.resetsAt
        : undefined;

    const isRateLimitError =
      canCreate &&
      isHeterogeneousAgentStatusGuideError(sessionErrorBody) &&
      sessionErrorBody.code === HeterogeneousAgentSessionErrorCode.RateLimit;
    const rateLimitInfo = isHeterogeneousAgentStatusGuideError(sessionErrorBody)
      ? readHeterogeneousErrorContext({ type: 'HeteroAgentRuntimeError', body: sessionErrorBody })
      : undefined;

    // Where another account of the user's can take the run, continuing on it
    // replaces handing the topic off. Waiting is an explicit choice, as for the hand-off.
    const canContinueRateLimited = isRateLimitError && canRetry && !conversationTopicScheduled;
    const switchAccountAction = useHeteroAccountSwitchAction({
      agentId: conversationAgentId,
      agentType: isHeterogeneousAgentStatusGuideError(sessionErrorBody)
        ? sessionErrorBody.agentType
        : undefined,
      enabled: canContinueRateLimited,
      onSwitched: () => void handleHeterogeneousRetry(),
      topicId: conversationTopicId ?? undefined,
    });

    const upgradeAction = useHeteroRateLimitUpgradeAction({
      agentType: isHeterogeneousAgentStatusGuideError(sessionErrorBody)
        ? sessionErrorBody.agentType
        : undefined,
      enabled: isRateLimitError,
      message: isHeterogeneousAgentStatusGuideError(sessionErrorBody)
        ? sessionErrorBody.message
        : undefined,
    });

    const schedule: HeterogeneousAgentScheduleState | undefined = isRateLimitError
      ? {
          isScheduled: conversationTopicScheduled,
          onCancel: () =>
            void cancelHeteroContinuation(conversationTopicId).catch((error) => {
              console.error('[ErrorMessageExtra] Failed to cancel scheduled continuation:', error);
              toast.error(t('heteroRateLimit.cancelFailed'));
            }),
          onSchedule: () =>
            void scheduleHeteroContinuation({
              failedAssistantMessageId: data.id,
              rateLimit: {
                rateLimitType: rateLimitInfo?.rateLimitType,
                resetsAt: rateLimitInfo?.resetsAt,
              },
            }),
          resetsAt: scheduledResetsAt ?? rateLimitInfo?.resetsAt,
        }
      : undefined;

    if (isHeterogeneousAgentStatusGuideError(sessionErrorBody)) {
      const guideProps: HeterogeneousAgentStatusGuideProps = {
        agentType: sessionErrorBody.agentType,
        autoRetry,
        error: sessionErrorBody,
        // A quota card owns its local collapse action. Clearing its error would
        // also remove recovery controls while a scheduled continuation survives.
        onDismiss:
          sessionErrorBody.code === HeterogeneousAgentSessionErrorCode.RateLimit
            ? undefined
            : () => void updateMessageError(data.id, null),
        onHandoff:
          // Waiting is an explicit choice. Cancelling it restores this entry
          // from the topic state; opening or closing the picker consumes nothing.
          isRateLimitError &&
          !conversationTopicScheduled &&
          !switchAccountAction &&
          conversationAgentId &&
          conversationTopicId
            ? () =>
                createTopicForwardModal({
                  cancelSourceContinuation: true,
                  sourceAgentId: conversationAgentId,
                  topicId: conversationTopicId,
                  topicTitle: conversationTopic?.title || '',
                })
            : undefined,
        onOpenSystemTools: () =>
          navigate(
            isDesktop
              ? '/settings/system-tools'
              : activeAgentId
                ? `/agent/${activeAgentId}/profile`
                : '/settings/credential',
          ),
        onRetry: () => void handleHeterogeneousRetry(),
        schedule,
        switchAccountAction: canContinueRateLimited ? switchAccountAction : undefined,
        upgradeAction: isRateLimitError ? upgradeAction : undefined,
      };

      // A deleted worktree is recoverable from the card itself (back to the
      // source repo), which a retry-only card can't offer.
      if (
        canRetry &&
        sessionErrorBody.code === HeterogeneousAgentSessionErrorCode.WorkingDirectoryNotFound &&
        conversationAgentId &&
        conversationTopicId
      )
        return (
          <WorkingDirectoryStatusGuide
            {...guideProps}
            agentId={conversationAgentId}
            topicId={conversationTopicId}
          />
        );

      return <HeterogeneousAgentStatusGuide {...guideProps} />;
    }

    // A run parked in `waiting_for_client` is still alive: show what it waits
    // for and let this device take it, not a final error.
    const clientLlmWait = readClientLlmWait(error);
    if (clientLlmWait) {
      return (
        <ClientLlmWaitingCard
          expiresAt={clientLlmWait.expiresAt}
          id={data.id}
          provider={clientLlmWait.provider}
        />
      );
    }

    // A run the device refused: the device's reason is the headline.
    if (error?.type === ChatErrorType.DeviceRejected)
      return (
        <DeviceRejectedCard
          reason={
            // A rejection without a reason carries the bare code, which is no reason.
            typeof error.message === 'string' && error.message !== 'DEVICE_REJECTED'
              ? error.message
              : undefined
          }
          onRetry={canRetry ? handleManualRetry : undefined}
        />
      );

    if (refusedTopicId && canRetry)
      return <EngineRefusedCard topicId={refusedTopicId} onRetry={handleManualRetry} />;

    if (enableBusinessFeatures && businessChatErrorMessageExtra)
      return businessChatErrorMessageExtra;

    /**
     * Typed against `DEDICATED_ERROR_CARD_TYPES`: a missing case fails the `never` check
     * and a case outside the list fails as "not comparable", so the exported list always
     * matches what this renderer customizes.
     */
    const renderDedicatedCard = (type: DedicatedErrorCardType) => {
      switch (type) {
        // Lightweight fallbacks for cloud billing errors, used in builds without a
        // business override (e.g. desktop). The business hook above takes
        // precedence when installed.
        case ChatErrorType.FreePlanLimit:
        case ChatErrorType.SubscriptionPlanLimit:
        case ChatErrorType.InsufficientBudgetForModel: {
          if (!enableBusinessFeatures) return;
          return (
            <PlanLimitCard
              errorBody={error?.body}
              errorType={type}
              onRetry={handleRetryAgentMessage}
            />
          );
        }

        case ChatErrorType.LobeHubModelDeprecated: {
          if (!enableBusinessFeatures) return;
          return <DeprecatedModelError requestedModel={error?.body?.requestedModel} />;
        }

        case AgentRuntimeErrorType.QuotaLimitReached:
        case AgentRuntimeErrorType.RateLimitExceeded: {
          if (!enableBusinessFeatures) return;
          return (
            <QuotaLimitError id={data.id} onRetry={canRetry ? handleManualRetry : undefined} />
          );
        }

        case AgentRuntimeErrorType.OllamaServiceUnavailable: {
          return <OllamaSetupGuide id={data.id} />;
        }

        case AgentRuntimeErrorType.OllamaBizError: {
          return (
            <OllamaBizError {...data} alertError={{ ...alertError, message: displayMessage }} />
          );
        }

        case AgentRuntimeErrorType.ExceededContextWindow: {
          // The Go engine measured the context itself and says what does not fit.
          const measured = sessionErrorBody?.code === 'context_budget';
          const writable = canCreate && !isStaticTranscript && !isSharedTopic && !isSharedAgent;
          return (
            <ExceededContextWindowError
              budgetFeedback={measured && writable ? rawErrorMessage : undefined}
              canCompact={measured ? writable : canCreate}
              id={data.id}
              parentId={retryScopeId}
            />
          );
        }

        case AgentRuntimeErrorType.RequestBodyTooLarge: {
          return (
            <ExceededContextWindowError
              canCompact={canCreate}
              id={data.id}
              parentId={retryScopeId}
              reason={'requestBodyTooLarge'}
            />
          );
        }

        case AgentRuntimeErrorType.NoOpenAIAPIKey: {
          return <ChatInvalidAPIKey id={data.id} provider={data.error?.body?.provider} />;
        }

        default: {
          const unhandled: never = type;
          return unhandled;
        }
      }
    };

    const dedicatedCard = isDedicatedErrorCardType(error?.type)
      ? renderDedicatedCard(error.type)
      : undefined;
    if (dedicatedCard) return dedicatedCard;

    if (providerCredentialErrorTypes.has(error?.type)) {
      return withBusinessFooter(
        <ChatInvalidAPIKey id={data.id} provider={error?.body?.provider} />,
      );
    }

    // Show a report action for unknown or fallback-bucket traceable errors.
    // Specific known error types keep their dedicated localized message below.
    if (
      (enableBusinessFeatures &&
        (error?.type === ChatErrorType.InternalServerError || shouldShowTraceIdError(error))) ||
      (isSharedTopic && error?.type === ChatErrorType.InternalServerError)
    ) {
      const traceId =
        typeof error?.body?.traceId === 'string' ? (error.body.traceId as string) : undefined;

      return withBusinessFooter(
        <TraceIdError
          error={error}
          id={data.id}
          showRetry={!isSharedTopic}
          traceId={traceId}
          onRetry={!isSharedTopic && canRetry ? handleManualRetry : undefined}
        />,
      );
    }

    return withBusinessFooter(
      <ErrorContent
        id={data.id}
        error={{
          ...alertError,
          message: displayMessage,
          extra:
            !isSharedTopic && errorDetails ? (
              <Highlighter
                actionIconSize={'small'}
                language={'json'}
                padding={8}
                variant={'borderless'}
              >
                {JSON.stringify(errorDetails, null, 2)}
              </Highlighter>
            ) : undefined,
        }}
        onRegenerate={canRetry ? handleManualRetry : undefined}
      />,
    );
  },
);

export default ErrorMessageExtra;
