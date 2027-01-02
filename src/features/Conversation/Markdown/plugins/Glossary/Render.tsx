import type { FC } from 'react';

import { GlossaryLinkElement, type GlossaryTermElementProps } from '@/features/GlossaryPreview';
import { useChatStore } from '@/store/chat';
import { displayMessageSelectors } from '@/store/chat/selectors';

import type { MarkdownElementProps } from '../type';

const ConversationGlossaryTerm: FC<MarkdownElementProps> = (props) => {
  const glossaryRefs = useChatStore(
    (s) => displayMessageSelectors.getDisplayMessageById(props.id)(s)?.metadata?.glossaryRefs,
  );

  return (
    <GlossaryLinkElement.Component
      {...(props as unknown as GlossaryTermElementProps)}
      glossaryRefs={glossaryRefs}
      id={props.id}
    />
  );
};

export default ConversationGlossaryTerm;
