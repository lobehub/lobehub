import { Flexbox, type MarkdownProps } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { Fragment, memo, useMemo } from 'react';

import MarkdownMessage from '@/features/Conversation/Markdown';

import { useConversationStore } from '../../../store';
import {
  type CardAction,
  findCardSurface,
  formatCardActionValue,
  readCardAction,
} from '../cardAction';

const styles = stylex.create({
  fields: {
    display: 'grid',
    gridTemplateColumns: 'auto 1fr',
    columnGap: '8px',
    rowGap: '2px',
    margin: 0,
    fontSize: '13px',
    lineHeight: 1.5,
  },
  label: { margin: 0, color: cssVar.colorTextTertiary },
  value: { margin: 0, color: cssVar.colorTextSecondary, overflowWrap: 'anywhere' },
});

interface CardActionContentProps {
  action: CardAction;
  content: string;
  markdownProps: Partial<MarkdownProps>;
}

const CardActionContent = memo<CardActionContentProps>(({ action, content, markdownProps }) => {
  const surface = useConversationStore((s) => findCardSurface(s.dbMessages, action.surfaceId));
  const { fields, text } = useMemo(
    () => (surface && readCardAction(content, surface)) || action,
    [action, content, surface],
  );

  return (
    <Flexbox gap={6}>
      <MarkdownMessage {...markdownProps}>{text}</MarkdownMessage>
      {fields.length > 0 && (
        <dl {...stylex.props(styles.fields)}>
          {fields.map((field) => (
            <Fragment key={field.key}>
              <dt {...stylex.props(styles.label)}>{field.label}</dt>
              <dd {...stylex.props(styles.value)}>{formatCardActionValue(field.value)}</dd>
            </Fragment>
          ))}
        </dl>
      )}
    </Flexbox>
  );
});

CardActionContent.displayName = 'UserMessageCardActionContent';

export default CardActionContent;
