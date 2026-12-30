import { ActionIcon, cssVar as lobeCssVar, Icon } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { Reply, XIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';

import { REPLY_SOURCE_HIGHLIGHT } from './highlight';

// `::highlight()` is a document-level pseudo-element, so it cannot be a scoped StyleX rule.
const HIGHLIGHT_SHEET = `::highlight(${REPLY_SOURCE_HIGHLIGHT}) { background-color: ${lobeCssVar.colorWarningBgHover}; color: ${lobeCssVar.colorText}; }`;

const styles = stylex.create({
  button: {
    cursor: 'pointer',
    paddingBlock: '0',
    paddingInline: '0',
    borderWidth: '0',
    font: 'inherit',
    color: { 'default': cssVar.colorTextTertiary, ':hover': cssVar.colorTextSecondary },
    textAlign: 'start',
    backgroundColor: 'transparent',
  },
  icon: { flex: 'none' },
  label: { flex: 'none', maxWidth: '40%', overflow: 'hidden', textOverflow: 'ellipsis' },
  root: {
    overflow: 'hidden',
    display: 'flex',
    gap: '4px',
    alignItems: 'center',
    maxWidth: '100%',
    minWidth: '0',
    fontSize: '12px',
    lineHeight: 1.5,
    color: cssVar.colorTextTertiary,
    whiteSpace: 'nowrap',
  },
  text: { overflow: 'hidden', minWidth: '0', textOverflow: 'ellipsis' },
});

interface ReplyQuoteLineProps {
  'data-testid'?: string;
  'onClick'?: () => void;
  'onRemove'?: () => void;
  'sender': string;
  'text': string;
}

const ReplyQuoteLine = memo<ReplyQuoteLineProps>(
  ({ sender, text, onClick, onRemove, 'data-testid': testId }) => {
    const { t } = useTranslation('chat');
    const content = (
      <>
        <Icon {...stylex.props(styles.icon)} icon={Reply} size={ICON_SIZE.xs} />
        <span {...stylex.props(styles.label)}>{t('messageReply.label', { sender })}</span>
        <span {...stylex.props(styles.text)}>{text}</span>
        {onRemove && (
          <ActionIcon
            {...stylex.props(styles.icon)}
            icon={XIcon}
            size={'small'}
            title={t('messageReply.remove')}
            onClick={onRemove}
          />
        )}
      </>
    );

    if (!onClick)
      return (
        <div data-testid={testId} {...stylex.props(styles.root)}>
          {content}
        </div>
      );

    return (
      <>
        <style href={'lobe-reply-source-highlight'} precedence={'default'}>
          {HIGHLIGHT_SHEET}
        </style>
        <button
          data-testid={testId}
          title={text}
          type={'button'}
          onClick={onClick}
          {...stylex.props(styles.root, styles.button)}
        >
          {content}
        </button>
      </>
    );
  },
);

ReplyQuoteLine.displayName = 'ReplyQuoteLine';

export default ReplyQuoteLine;
