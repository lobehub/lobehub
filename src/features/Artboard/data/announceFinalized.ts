import type { ArtboardItem } from '@lobechat/types';
import { t } from 'i18next';

import { useChatStore } from '@/store/chat';

import { useArtboardStore } from '../store';
import {
  type BoardMessage,
  type BoardSendStatus,
  newBoardMessage,
  postToBoardChannel,
  resolveBoardConversation,
} from './boardConversation';

interface AnnounceParams {
  acceptanceUrl: string;
  artboard: Pick<ArtboardItem, 'id' | 'title' | 'topicId'>;
  count: number;
}

const translate = (key: string, options?: Record<string, unknown>) =>
  t(key as 'artboard.chat.quote', { ...options, ns: 'project' }) as string;

const resolveTarget = async (topicId: string | null) => {
  if (useArtboardStore.getState().gallery) {
    const context = await resolveBoardConversation(topicId);
    return context ? { clear: undefined, context, editor: null, quoted: '' } : undefined;
  }

  const { activeAgentId, activeTopicId, mainInputEditor } = useChatStore.getState();
  if (!activeAgentId || !activeTopicId || activeTopicId !== topicId) return;
  return {
    clear: () => mainInputEditor?.clearContent(),
    context: { agentId: activeAgentId, topicId: activeTopicId },
    editor: mainInputEditor ?? null,
    quoted: mainInputEditor?.getMarkdownContent().trim() ?? '',
  };
};

export const announceFinalized = async ({
  acceptanceUrl,
  artboard,
  count,
}: AnnounceParams): Promise<{ outgoing: BoardMessage; status: BoardSendStatus }> => {
  const line = translate('artboard.finalize.message', { count, title: artboard.title });
  const link = `[${translate('artboard.finalize.openAcceptance')}](${acceptanceUrl})`;
  const outgoing = newBoardMessage(`${line} ${link}`);

  // A board made in a Channel run is announced in that Channel, from wherever it was finalized.
  if (artboard.topicId)
    try {
      if (await postToBoardChannel(artboard, outgoing)) return { outgoing, status: 'channel' };
    } catch (error) {
      console.error('[artboard:announce]', error);
      return { outgoing, status: 'messageFailed' };
    }

  const target = await resolveTarget(artboard.topicId);
  if (!target) return { outgoing, status: 'noConversation' };

  await useChatStore.getState().sendMessage({
    context: target.context,
    inputEditor: target.editor,
    message: [target.quoted, outgoing.message].filter(Boolean).join('\n\n'),
    onMessageAccepted: target.clear,
  });
  return { outgoing, status: 'sent' };
};
