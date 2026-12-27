'use client';

import { artboardPagePath } from '@lobechat/types';
import { ActionIcon, Button, copyToClipboard, Flexbox, Icon, toast } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import dayjs from 'dayjs';
import { CopyIcon, FrameIcon, GlobeIcon, LockIcon, MessageSquareIcon } from 'lucide-react';
import { memo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { useClientDataSWR } from '@/libs/swr';
import { artboardService } from '@/services/artboard';

import { useArtboardShareTrigger } from '../Board/useArtboardShare';
import { useConversationPath } from '../Gallery/useConversationPath';
import Preview from './Preview';
import type { ArtboardListItem } from './types';

const styles = stylex.create({
  code: {
    backgroundColor: cssVar.colorFillTertiary,
    borderRadius: cssVar.borderRadius,
    flex: '1',
    fontFamily: cssVar.fontFamilyCode,
    fontSize: 12,
    minWidth: 0,
    overflow: 'hidden',
    paddingBlock: 6,
    paddingInline: 8,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  empty: {
    alignItems: 'center',
    color: cssVar.colorTextTertiary,
    display: 'flex',
    flexDirection: 'column',
    fontSize: 13,
    gap: 8,
    height: '100%',
    justifyContent: 'center',
  },
  hint: {
    color: cssVar.colorTextTertiary,
    fontSize: 12,
  },
  infoKey: {
    color: cssVar.colorTextTertiary,
    flex: 'none',
    width: 84,
  },
  infoRow: {
    alignItems: 'center',
    display: 'flex',
    fontSize: 13,
    gap: 8,
    minHeight: 26,
  },
  infoValue: {
    color: cssVar.colorText,
    flex: '1',
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  panel: {
    borderInlineStartColor: cssVar.colorBorderSecondary,
    borderInlineStartStyle: 'solid',
    borderInlineStartWidth: 1,
    flex: 'none',
    overflowY: 'auto',
    width: 340,
  },
  section: {
    borderBlockStartColor: cssVar.colorBorderSecondary,
    borderBlockStartStyle: 'solid',
    borderBlockStartWidth: 1,
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
    padding: 16,
  },
  sectionDense: {
    gap: 2,
  },
  sectionTitle: {
    color: cssVar.colorTextSecondary,
    fontSize: 12,
    fontWeight: 500,
  },
  title: {
    fontSize: 16,
    fontWeight: 600,
    lineHeight: 1.4,
    overflowWrap: 'anywhere',
  },
  visibility: {
    alignItems: 'center',
    display: 'flex',
    fontSize: 13,
    gap: 8,
  },
});

const Section = ({
  children,
  dense,
  title,
}: {
  children: ReactNode;
  dense?: boolean;
  title?: ReactNode;
}) => (
  <div {...stylex.props(styles.section, dense && styles.sectionDense)}>
    {title && <div {...stylex.props(styles.sectionTitle)}>{title}</div>}
    {children}
  </div>
);

const InfoRow = ({ label, value }: { label: ReactNode; value: ReactNode }) => (
  <div {...stylex.props(styles.infoRow)}>
    <span {...stylex.props(styles.infoKey)}>{label}</span>
    <span {...stylex.props(styles.infoValue)}>{value}</span>
  </div>
);

const CopyField = ({ label, value }: { label: string; value: string }) => {
  const { t } = useTranslation('file');
  return (
    <Flexbox horizontal align={'center'} gap={4}>
      <span title={value} {...stylex.props(styles.code)}>
        {value}
      </span>
      <ActionIcon
        icon={CopyIcon}
        size={'small'}
        title={label}
        onClick={() =>
          void copyToClipboard(value).then(() => toast.success(t('docs.artboards.detail.copied')))
        }
      />
    </Flexbox>
  );
};

const Visibility = ({ item, onChanged }: { item: ArtboardListItem; onChanged: () => unknown }) => {
  const { t } = useTranslation('file');
  const { t: tProject } = useTranslation('project');
  const { data, mutate } = useClientDataSWR(['artboard-publish', item.id, item.revision], () =>
    artboardService.getPublish(item.id),
  );
  const trigger = useArtboardShareTrigger(item.id, data, async () => {
    await mutate();
    await onChanged();
  });
  const publishedUrl = data ? data.publishedUrl : item.publishedUrl;
  const shared = !!publishedUrl;

  return (
    <Section title={t('docs.artboards.detail.visibility')}>
      <div {...stylex.props(styles.visibility)}>
        <Icon
          color={shared ? cssVar.colorSuccess : undefined}
          icon={shared ? GlobeIcon : LockIcon}
        />
        <span>
          {t(
            shared
              ? 'docs.artboards.visibility.sharedDesc'
              : 'docs.artboards.visibility.privateDesc',
          )}
        </span>
      </div>
      {publishedUrl && <CopyField label={tProject('artboard.share.copy')} value={publishedUrl} />}
      {trigger.kind === 'action' && (
        <Button
          block
          disabled={trigger.action.disabled}
          icon={GlobeIcon}
          onClick={trigger.action.onClick}
        >
          {trigger.action.label}
        </Button>
      )}
      {trigger.kind === 'menu' && (
        <Flexbox horizontal gap={8} wrap={'wrap'}>
          {trigger.items
            .filter((action) => action.key !== 'copy')
            .map((action) => (
              <Button
                danger={action.danger}
                disabled={action.disabled}
                key={action.key}
                size={'small'}
                onClick={action.onClick}
              >
                {action.label}
              </Button>
            ))}
        </Flexbox>
      )}
    </Section>
  );
};

interface DetailProps {
  item: ArtboardListItem | undefined;
  onChanged: () => unknown;
}

/** Right column of the Docs artboard list: what the selected board is and what to do with it. */
const Detail = memo<DetailProps>(({ item, onChanged }) => {
  const { t } = useTranslation('file');
  const navigate = useWorkspaceAwareNavigate();
  const conversationPath = useConversationPath(item?.topicId, item?.id ?? '');

  if (!item)
    return (
      <aside {...stylex.props(styles.panel)}>
        <div {...stylex.props(styles.empty)}>
          <Icon icon={FrameIcon} size={ICON_SIZE.xxl} />
          {t('docs.artboards.detail.empty')}
        </div>
      </aside>
    );

  const command = `lh artboard read ${item.id}`;
  return (
    <aside aria-label={item.title} {...stylex.props(styles.panel)}>
      <Flexbox gap={12} padding={16}>
        <div {...stylex.props(styles.title)}>{item.title}</div>
        {item.description && <div {...stylex.props(styles.hint)}>{item.description}</div>}
        <Preview artboardId={item.id} revision={item.revision} />
        <Button block type={'primary'} onClick={() => navigate(artboardPagePath(item.id))}>
          {t('docs.artboards.detail.open')}
        </Button>
      </Flexbox>
      <Visibility item={item} onChanged={onChanged} />
      <Section title={t('docs.artboards.detail.agent')}>
        <CopyField label={t('docs.artboards.detail.copyCommand')} value={command} />
        <div {...stylex.props(styles.hint)}>{t('docs.artboards.detail.agentHint')}</div>
      </Section>
      <Section dense title={t('docs.artboards.detail.info')}>
        <InfoRow
          label={t('docs.artboards.detail.project')}
          value={item.projectName ?? t('docs.artboards.filter.noProject')}
        />
        <InfoRow label={t('docs.artboards.detail.task')} value={item.taskIdentifier ?? '—'} />
        <InfoRow
          label={t('docs.artboards.detail.conversation')}
          value={
            conversationPath ? (
              <Button
                icon={MessageSquareIcon}
                size={'small'}
                type={'text'}
                onClick={() => navigate(conversationPath)}
              >
                {t('docs.artboards.detail.openConversation')}
              </Button>
            ) : (
              '—'
            )
          }
        />
        <InfoRow label={t('docs.artboards.detail.pages')} value={item.pageCount} />
        <InfoRow label={t('docs.artboards.detail.boards')} value={item.boardCount} />
        <InfoRow label={t('docs.artboards.detail.openComments')} value={item.openCommentCount} />
        <InfoRow label={t('docs.artboards.detail.revision')} value={item.revision} />
        <InfoRow
          label={t('docs.artboards.detail.updatedAt')}
          value={dayjs(item.updatedAt).format('YYYY-MM-DD HH:mm')}
        />
      </Section>
    </aside>
  );
});

Detail.displayName = 'ArtboardDetail';

export default Detail;
