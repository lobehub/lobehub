import type { ChatTopicMetadata } from '@lobechat/types';
import { Icon } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import type { Clock } from 'lucide-react';
import { GitBranchIcon, GitForkIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import DirIcon from '@/features/ChatInput/ControlBar/DirIcon';
import { densityTokens } from '@/styles/density.stylex';

import { getTopicMetaCard } from './metaCardData';

const styles = stylex.create({
  card: {
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
    width: '300px',
    maxWidth: 'calc(100vw - 48px)',
  },
  header: {
    display: 'flex',
    gap: densityTokens['--lobe-density-content-gap'],
    alignItems: 'baseline',
    justifyContent: 'space-between',
  },
  headerTime: {
    flex: 'none',
    fontSize: '12px',
    color: cssVar.colorTextTertiary,
  },
  headerTitle: {
    overflow: 'hidden',
    fontSize: densityTokens['--lobe-density-font-size'],
    fontWeight: 500,
    lineHeight: '20px',
    color: cssVar.colorText,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  row: {
    display: 'flex',
    gap: '8px',
    alignItems: 'center',
    minWidth: 0,
    fontSize: '13px',
    lineHeight: '18px',
    color: cssVar.colorTextSecondary,
  },
  rowIcon: {
    flex: 'none',
    color: cssVar.colorTextTertiary,
  },
  rowText: {
    overflow: 'hidden',
    minWidth: 0,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
});

interface DetailRowProps {
  children: ReactNode;
  icon: typeof Clock;
  title?: string;
}

const DetailRow = memo<DetailRowProps>(({ icon, title, children }) => (
  <div {...stylex.props(styles.row)}>
    <Icon className={stylex.props(styles.rowIcon).className} icon={icon} />
    <span {...stylex.props(styles.rowText)} title={title}>
      {children}
    </span>
  </div>
));

DetailRow.displayName = 'DetailRow';

interface MetaHoverCardProps {
  metadata: ChatTopicMetadata | undefined;
  time?: ReactNode;
  title: string;
}

/**
 * Codex-style hover detail card for a topic row: surfaces the persisted repo /
 * branch / worktree context on the right of the sidebar without cluttering the
 * row itself.
 */
const MetaHoverCard = memo<MetaHoverCardProps>(({ metadata, title, time }) => {
  const { t } = useTranslation('topic');
  const card = getTopicMetaCard(metadata);
  if (!card) return null;

  const { repoName, repoType, branch, detached, worktreeName } = card;

  return (
    <div {...stylex.props(styles.card)}>
      <div {...stylex.props(styles.header)}>
        <span {...stylex.props(styles.headerTitle)}>{title}</span>
        {time !== undefined && <span {...stylex.props(styles.headerTime)}>{time}</span>}
      </div>

      {repoName && (
        <div {...stylex.props(styles.row)}>
          <DirIcon repoType={repoType} size={ICON_SIZE.xs} />
          <span {...stylex.props(styles.rowText)} title={repoName}>
            {repoName}
          </span>
        </div>
      )}

      {branch && (
        <DetailRow icon={GitBranchIcon} title={branch}>
          {detached ? t('metaCard.detached', { sha: branch }) : branch}
        </DetailRow>
      )}

      {worktreeName && (
        <DetailRow icon={GitForkIcon} title={worktreeName}>
          {worktreeName}
        </DetailRow>
      )}
    </div>
  );
});

MetaHoverCard.displayName = 'MetaHoverCard';

export default MetaHoverCard;
