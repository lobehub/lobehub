import { isDesktop } from '@lobechat/const';
import { ICON_SIZE } from '@lobechat/const/iconSize';
import { RENDERER_HANDLED_LINK_ATTR } from '@lobechat/desktop-bridge';
import type {
  BriefAction,
  BriefDecisionMetadata,
  BriefDecisionRef,
  BriefDecisionRefType,
} from '@lobechat/types';
import { Flexbox, Icon, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import type { LucideIcon } from 'lucide-react';
import {
  ChartColumn,
  ChevronRight,
  CircleDot,
  FileText,
  GitPullRequest,
  Link2,
  ListTodo,
  MessageSquareText,
  Paperclip,
} from 'lucide-react';
import type { MouseEvent, ReactNode } from 'react';
import { memo, useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import { useWorkspaces } from '@/business/client/hooks/useWorkspaces';
import { parseInternalLink } from '@/features/EntityLink';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';

const REF_ICONS: Record<BriefDecisionRefType, LucideIcon> = {
  data: ChartColumn,
  document: FileText,
  file: Paperclip,
  issue: CircleDot,
  link: Link2,
  message: MessageSquareText,
  pr: GitPullRequest,
  task: ListTodo,
};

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
  quote: {
    display: '-webkit-box',
    overflow: 'hidden',
    WebkitBoxOrient: 'vertical',
    WebkitLineClamp: 3,
    paddingInlineStart: '8px',
    borderInlineStartWidth: '2px',
    borderInlineStartStyle: 'solid',
    borderInlineStartColor: cssVar.colorBorderSecondary,
    fontSize: '13px',
    lineHeight: 1.6,
    color: cssVar.colorTextSecondary,
  },
  ref_quoted: { alignItems: 'flex-start' },
  refIcon: { flexShrink: 0, flexGrow: 0, color: cssVar.colorTextTertiary },
  refIcon_quoted: { marginBlockStart: '3px' },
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
  const navigate = useWorkspaceAwareNavigate();
  const workspaces = useWorkspaces();
  const { quote, url } = refItem;

  // A document, task or conversation in LobeHub opens in the app through the
  // router, the way `BriefActionLink` does; anything else is a new browser tab.
  const reference = parseInternalLink(
    url,
    typeof window === 'undefined' ? undefined : window.location.origin,
    workspaces.map((workspace) => workspace.slug),
  );
  const isInApp = !!reference && !(isDesktop && reference.type === 'acceptance');

  const handleClick = useCallback(
    (event: MouseEvent<HTMLAnchorElement>) => {
      if (!isInApp || !reference || event.button !== 0) return;
      const modifierClick = event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
      if (!isDesktop && modifierClick) return;
      event.preventDefault();
      navigate(
        reference.pathname,
        'workspaceSlug' in reference && reference.workspaceSlug ? { escape: true } : undefined,
      );
    },
    [isInApp, navigate, reference],
  );

  const body = (
    <>
      <Icon
        icon={REF_ICONS[refItem.type ?? 'link']}
        size={ICON_SIZE.sm}
        {...stylex.props(styles.refIcon, !!quote && styles.refIcon_quoted)}
      />
      <Flexbox gap={4} {...stylex.props(styles.refBody)}>
        <Text ellipsis>{refItem.title}</Text>
        {refItem.subtitle && (
          <Text ellipsis fontSize={12} type={'secondary'}>
            {refItem.subtitle}
          </Text>
        )}
        {quote && <div {...stylex.props(styles.quote)}>{quote}</div>}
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
      {url && <Icon icon={ChevronRight} size={ICON_SIZE.sm} {...stylex.props(styles.refIcon)} />}
    </>
  );

  if (!url) return <div {...stylex.props(styles.ref, !!quote && styles.ref_quoted)}>{body}</div>;

  return (
    <a
      href={url}
      {...(isInApp
        ? { [RENDERER_HANDLED_LINK_ATTR]: 'true' }
        : { rel: 'noopener noreferrer', target: '_blank' })}
      onClick={handleClick}
      {...stylex.props(styles.ref, styles.refLink, !!quote && styles.ref_quoted)}
    >
      {body}
    </a>
  );
});

interface PointRowProps {
  children?: ReactNode;
  label: string;
  notes: string[];
}

/** One line the person weighs: what it is about, the sentence, and quieter lines under it. */
const PointRow = memo<PointRowProps>(({ children, label, notes }) => (
  <Flexbox gap={2}>
    <span {...stylex.props(styles.label)}>{label}</span>
    {children && <Text>{children}</Text>}
    {notes.map((note, i) => (
      <Text fontSize={12} key={i} type={'secondary'}>
        {note}
      </Text>
    ))}
  </Flexbox>
));

interface BriefCardDecisionProps {
  /** The brief's buttons: what each one says it means is listed above them. */
  actions?: BriefAction[] | null;
  decision?: BriefDecisionMetadata;
}

/**
 * What a decision brief carries besides its question and background: what follows
 * from it and the risk, the Agent's advice, the evidence it rests on, and the draft of the outward action approving
 * it sends. Each sits in its own block so the person decides from the card.
 */
const BriefCardDecision = memo<BriefCardDecisionProps>(({ actions, decision }) => {
  const { t } = useTranslation('home');
  const { draft, points, refs, suggestion } = decision ?? {};
  const explained = (actions ?? []).filter(({ note, points }) => note || points?.length);
  if (!draft && !explained.length && !points?.length && !refs?.length && !suggestion) return null;

  return (
    <Flexbox gap={10}>
      {points?.map((point, i) => (
        <PointRow key={i} label={point.label} notes={point.note ? [point.note] : []}>
          {point.text}
        </PointRow>
      ))}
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
      {explained.map((action) => (
        <PointRow
          key={action.key}
          label={t('brief.decision.ifPicked', { action: action.label })}
          notes={(action.points ?? []).map(({ label, text }) => `${label}: ${text}`)}
        >
          {action.note}
        </PointRow>
      ))}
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
