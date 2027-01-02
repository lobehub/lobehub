import { toast } from '@lobehub/ui';
import { t } from 'i18next';

import { topicService } from '@/services/topic';
import { snapshotAgentModel, snapshotAgentReasoning } from '@/store/chat/utils/snapshotAgentModel';
import type { CreateTopicParams } from '@/types/topic';
import { setNamespace } from '@/utils/storeDebug';

import { displayMessageSelectors } from '../../message/selectors';
import { topicSelectors } from '../selectors';
import type { TopicActionContext } from './types';

const n = setNamespace('t');

export const createTopicCreationActions = ({ get, set }: TopicActionContext) => {
  const openNewTopicOrSaveTopic = async (): Promise<void> => {
    const { switchTopic, saveToTopic, refreshMessages, activeTopicId } = get();
    // An explicit new topic drops what a group "+" or a carried model staged: a plain conversation.
    set({ pendingNewTopicDirectory: undefined, pendingNewTopicModel: undefined });
    const hasTopic = !!activeTopicId;

    if (hasTopic) switchTopic(null);
    else {
      // A send from the new-topic view may still be in flight (the `_new`
      // context holds only optimistic tmp_* messages while the run itself
      // creates the real topic). Saving here would archive those tmp ids into
      // a spurious "Default Topic" and race the in-flight topic creation,
      // leaving the real topic's loading state stuck until reload. Skip:
      // the running send owns topic creation. Entry buttons are disabled via
      // the same selector, so this guard only backstops hotkey/command paths.
      if (topicSelectors.isNewTopicSendInFlight(get())) return;

      await saveToTopic();
      refreshMessages();
    }
  };

  const createTopic = async (sessionId?: string): Promise<string | undefined> => {
    const { activeAgentId, internal_createTopic } = get();

    const messages = displayMessageSelectors.activeDisplayMessages(get());

    set({ creatingTopic: true }, false, n('creatingTopic/start'));
    const targetSessionId = sessionId || activeAgentId;
    const modelSnapshot = snapshotAgentModel(targetSessionId);
    const reasoningSnapshot = await snapshotAgentReasoning(targetSessionId, modelSnapshot);
    const topicId = await internal_createTopic({
      ...modelSnapshot,
      ...(reasoningSnapshot ? { metadata: reasoningSnapshot } : {}),
      title: t('defaultTitle', { ns: 'topic' }),
      messages: messages.map((m) => m.id),
      sessionId: targetSessionId,
    });
    set({ creatingTopic: false }, false, n('creatingTopic/end'));

    return topicId;
  };

  const saveToTopic = async (sessionId?: string): Promise<string | undefined> => {
    // if there is no message, stop
    const messages = displayMessageSelectors.activeDisplayMessages(get());
    if (messages.length === 0) return;

    const { activeAgentId, summaryTopicTitle, internal_createTopic } = get();
    const targetSessionId = sessionId || activeAgentId;

    // 1. create topic and bind these messages
    const modelSnapshot = snapshotAgentModel(targetSessionId);
    const reasoningSnapshot = await snapshotAgentReasoning(targetSessionId, modelSnapshot);
    const topicId = await internal_createTopic({
      ...modelSnapshot,
      ...(reasoningSnapshot ? { metadata: reasoningSnapshot } : {}),
      title: t('defaultTitle', { ns: 'topic' }),
      messages: messages.map((m) => m.id),
      sessionId: targetSessionId,
    });

    // 2. auto summary topic Title — fire-and-forget; the title streams into the
    // row as it generates, no separate loading affordance needed.
    void summaryTopicTitle(topicId, messages).catch((error) => {
      console.error('[saveToTopic] Failed to summarize topic title:', error);
    });

    return topicId;
  };

  const duplicateTopic = async (id: string): Promise<void> => {
    const { refreshTopic, switchTopic } = get();

    const topic = topicSelectors.getTopicById(id)(get());
    if (!topic) return;

    const newTitle = t('duplicateTitle', { ns: 'chat', title: topic?.title });

    const loadingToast = toast.loading(t('duplicateLoading', { ns: 'topic' }));

    const newTopicId = await topicService.cloneTopic(id, newTitle);
    await refreshTopic();
    loadingToast.close();
    toast.success(t('duplicateSuccess', { ns: 'topic' }));

    await switchTopic(newTopicId);
  };

  /**
   * Fork the active topic from one of its messages: copy the conversation
   * prefix (first message → `messageId`) into a separate new topic, then switch
   * to it. The source topic keeps its full history untouched.
   */
  const forkTopic = async (messageId: string): Promise<string | undefined> => {
    const { activeTopicId, refreshTopic, switchTopic } = get();
    if (!activeTopicId) return;

    const topic = topicSelectors.getTopicById(activeTopicId)(get());

    const loadingToast = toast.loading(t('forkLoading', { ns: 'topic' }));

    try {
      const newTopicId = await topicService.forkTopic({
        id: activeTopicId,
        messageId,
        newTitle: t('forkTitle', { ns: 'topic', title: topic?.title ?? '' }),
      });

      await refreshTopic();
      await switchTopic(newTopicId);
      toast.success(t('forkSuccess', { ns: 'topic' }));

      return newTopicId;
    } catch (error) {
      console.error('[forkTopic] Failed to fork topic:', error);
      toast.error(t('forkFailed', { ns: 'topic' }));
    } finally {
      loadingToast.close();
    }
  };

  const importTopic = async (data: string): Promise<string | undefined> => {
    const { activeAgentId, activeGroupId, refreshTopic, switchTopic } = get();

    if (!activeAgentId) return;

    const loadingToast = toast.loading(t('importLoading', { ns: 'topic' }));

    try {
      const result = await topicService.importTopic({
        agentId: activeAgentId,
        data,
        groupId: activeGroupId,
      });

      await refreshTopic();
      loadingToast.close();
      toast.success(t('importSuccess', { count: result.messageCount, ns: 'topic' }));

      await switchTopic(result.topicId);

      return result.topicId;
    } catch (error) {
      loadingToast.close();
      toast.error(t('importError', { ns: 'topic' }));
      console.error('[importTopic] Failed:', error);
      return undefined;
    }
  };

  const internal_createTopic = async (params: CreateTopicParams): Promise<string> => {
    // A blank conversation opened from a project group's "+" carries the
    // directory it belongs to — fold it into the create call so the row is born
    // inside that project. Only for the agent it was staged on: a pending
    // directory must never land on another agent's topic.
    const pending = get().pendingNewTopicDirectory;
    const targetSessionId = params.sessionId ?? get().activeAgentId;
    const staged = pending?.agentId === targetSessionId ? pending : undefined;
    const createParams: CreateTopicParams = staged
      ? {
          ...params,
          ...(staged.projectWorkingDirectoryId
            ? { projectWorkingDirectoryId: staged.projectWorkingDirectoryId }
            : { projectId: staged.projectId }),
        }
      : params;

    const tmpId = Date.now().toString();
    get().internal_dispatchTopic(
      { type: 'addTopic', value: { ...createParams, id: tmpId } },
      'internal_createTopic',
    );

    const topicId = await topicService.createTopic(createParams);
    if (staged) get().setPendingNewTopicDirectory();
    await get().refreshTopic();

    return topicId;
  };

  return {
    openNewTopicOrSaveTopic,
    createTopic,
    saveToTopic,
    duplicateTopic,
    forkTopic,
    importTopic,
    internal_createTopic,
  };
};
