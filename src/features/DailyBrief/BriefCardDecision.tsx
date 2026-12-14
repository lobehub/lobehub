import { ICON_SIZE } from '@lobechat/const/iconSize';
import type { BriefDecisionMetadata, BriefDecisionRef } from '@lobechat/types';
import { Flexbox, Icon, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ChevronRight, CircleDot, FileText, GitPullRequest, Link2 } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

const REF_ICONS = {
  document: FileText,
  file: FileText,
  issue: CircleDot,
  pr: GitPullRequest,
  url: Link2,
} as const;

const styles = stylex.create({
  draft: {
    whiteSpace: 'pre-wrap',
    paddingBlock: '8px',
    paddingInline: '10px',
    borderRadius: cssVar.borderRadius,
    backgroundColor: cssVar.colorFillQuaternary,
    fontSize: '13px',
    lineHeight: 1.6,
  },
  label: {
    fontSize: '12px',
    color: cssVar.colorTextDescription,
  },
  ref: {
    display: 'flex',
    gap: '8px',
    alignItems: 'center',
    paddingBlock: '6px',
    color: 'inherit',
    textDecoration: 'none',
  },
  refBody: { flexGrow: 1, flexShrink: 1, flexBasis: '0%', minWidth: 0 },
  refIcon: { flexShrink: 0, flexGrow: 0, color: cssVar.colorTextTertiary },
  refLink: {
    borderRadius: cssVar.borderRadius,
    backgroundColor: { 'default': null, ':hover': cssVar.colorFillQuaternary },
  },
  stat: {
    paddingBlock: '1px',
    paddingInline: '6px',
    borderRadius: '4px',
    backgroundColor: cssVar.colorFillTertiary,
    fontSize: '12px',
    color: cssVar.colorTextSecondary,
  },
  stat_danger: { color: cssVar.colorError },
  stat_ok: { color: cssVar.colorSuccess },
  stat_warn: { color: cssVar.colorWarning },
  suggestion: {
    paddingBlock: '8px',
    paddingInline: '10px',
    borderInlineStartWidth: '2px',
    borderInlineStartStyle: 'solid',
    borderInlineStartColor: cssVar.colorBorderSecondary,
    fontSize: '14px',
    lineHeight: 1.6,
  },
});

const RefRow = memo<{ refItem: BriefDecisionRef }>(({ refItem }) => {
  const body = (
    <>
      <Icon
        icon={REF_ICONS[refItem.type ?? 'url']}
        size={ICON_SIZE.sm}
        {...stylex.props(styles.refIcon)}
      />
      <Flexbox gap={4} {...stylex.props(styles.refBody)}>
        <Text ellipsis>{refItem.title}</Text>
        {refItem.subtitle && (
          <Text ellipsis fontSize={12} type={'secondary'}>
            {refItem.subtitle}
          </Text>
        )}
        {refItem.stats && (
          <Flexbox horizontal gap={6} wrap={'wrap'}>
            {refItem.stats.map((stat, i) => (
              <span
                key={i}
                {...stylex.props(styles.stat, stat.tone && styles[`stat_${stat.tone}`])}
              >
                {stat.label}
              </span>
            ))}
          </Flexbox>
        )}
      </Flexbox>
      {refItem.url && (
        <Icon icon={ChevronRight} size={ICON_SIZE.sm} {...stylex.props(styles.refIcon)} />
      )}
    </>
  );

  return refItem.url ? (
    <a
      href={refItem.url}
      rel={'noopener noreferrer'}
      target={'_blank'}
      {...stylex.props(styles.ref, styles.refLink)}
    >
      {body}
    </a>
  ) : (
    <div {...stylex.props(styles.ref)}>{body}</div>
  );
});

interface BriefCardDecisionProps {
  decision: BriefDecisionMetadata;
}

/**
 * What a decision brief carries besides its question and background: the Agent's
 * advice, the evidence it rests on, and the draft of the outward action approving
 * it sends. Each sits in its own block so the person decides from the card.
 */
const BriefCardDecision = memo<BriefCardDecisionProps>(({ decision }) => {
  const { t } = useTranslation('home');
  const { draft, refs, suggestion } = decision;
  if (!draft && !refs?.length && !suggestion) return null;

  return (
    <Flexbox gap={10}>
      {suggestion && (
        <Flexbox gap={2}>
          <span {...stylex.props(styles.label)}>{t('brief.decision.suggestion')}</span>
          <div {...stylex.props(styles.suggestion)}>{suggestion}</div>
        </Flexbox>
      )}
      {refs && refs.length > 0 && (
        <Flexbox gap={2}>
          <span {...stylex.props(styles.label)}>{t('brief.decision.refs')}</span>
          {refs.map((refItem, i) => (
            <RefRow key={`${refItem.url ?? refItem.title}-${i}`} refItem={refItem} />
          ))}
        </Flexbox>
      )}
      {draft && (
        <Flexbox gap={4}>
          <span {...stylex.props(styles.label)}>{draft.label ?? t('brief.decision.draft')}</span>
          <div {...stylex.props(styles.draft)}>{draft.text}</div>
        </Flexbox>
      )}
    </Flexbox>
  );
});

export default BriefCardDecision;
