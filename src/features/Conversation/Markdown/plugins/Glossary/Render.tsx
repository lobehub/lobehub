'use client';

import isEqual from 'fast-deep-equal';
import type { FC } from 'react';

import { GlossaryLinkElement, type GlossaryTermElementProps } from '@/features/GlossaryPreview';
import { useChatStore } from '@/store/chat';
import { displayMessageSelectors } from '@/store/chat/selectors';

import { useConversationStore, useHasConversationStore } from '../../../store';
import type { MarkdownElementProps } from '../type';
import { selectConversationGlossaryRefs } from './selectGlossaryRefs';

const ConversationStoreGlossaryTerm: FC<MarkdownElementProps> = (props) => {
  const glossaryRefs = useConversationStore(selectConversationGlossaryRefs(props.id), isEqual);
  const isSharePage = useConversationStore((s) => Boolean(s.context.topicShareId));

  return (
    <GlossaryLinkElement.Component
      {...(props as unknown as GlossaryTermElementProps)}
      glossaryRefs={glossaryRefs}
      id={isSharePage ? undefined : props.id}
      publicOnly={isSharePage || undefined}
    />
  );
};

const ChatStoreGlossaryTerm: FC<MarkdownElementProps> = (props) => {
  const glossaryRefs = useChatStore(
    (s) => displayMessageSelectors.getDisplayMessageById(props.id)(s)?.metadata?.glossaryRefs,
    isEqual,
  );

  return (
    <GlossaryLinkElement.Component
      {...(props as unknown as GlossaryTermElementProps)}
      glossaryRefs={glossaryRefs}
      id={props.id}
    />
  );
};

const ConversationGlossaryTerm: FC<MarkdownElementProps> = (props) => {
  const hasConversationStore = useHasConversationStore();
  if (hasConversationStore) return <ConversationStoreGlossaryTerm {...props} />;
  return <ChatStoreGlossaryTerm {...props} />;
};

export default ConversationGlossaryTerm;
