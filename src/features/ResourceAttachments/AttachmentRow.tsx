'use client';

import type { ItemType } from '@lobehub/ui';
import { ActionIcon, Center, DropdownMenu, Flexbox, Icon, Text, toast } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import dayjs from 'dayjs';
import {
  ArrowUpRightIcon,
  DownloadIcon,
  HardDriveIcon,
  MoreHorizontalIcon,
  Trash2Icon,
} from 'lucide-react';
import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';

import { useActiveWorkspaceSlug } from '@/business/client/hooks/useActiveWorkspaceSlug';
import FileIcon from '@/components/FileIcon';
import { ICON_SIZE } from '@/const/iconSize';
import type { AttachmentListItem } from '@/database/repositories/fileAttachments';
import { confirmDeleteFile } from '@/features/ResourceManager/components/FileUsage/confirmDelete';
import { fileUsagePath } from '@/features/ResourceManager/components/FileUsage/usagePath';
import { buildWorkspaceAwarePath } from '@/features/Workspace/workspaceAwarePath';
import { useChannelsEnabled } from '@/hooks/useChannelsEnabled';
import { downloadFile } from '@/utils/client/downloadFile';
import { formatSize } from '@/utils/format';

import { deleteAttachment, saveAttachmentToDrive } from './actions';
import { describeAttachmentPlace } from './placeText';

const THUMB_SIZE = 36;

const styles = stylex.create({
  date: { flex: 'none', fontVariantNumeric: 'tabular-nums', textAlign: 'end', width: 92 },
  ellipsis: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  name: { flexGrow: '2', flexShrink: '1', flexBasis: '0' },
  place: { color: 'inherit', flexGrow: '3', flexShrink: '1', flexBasis: '0' },
  row: {
    backgroundColor: { 'default': 'transparent', ':hover': cssVar.colorFillTertiary },
    borderRadius: cssVar.borderRadius,
    cursor: 'pointer',
    paddingBlock: 8,
    paddingInline: 8,
  },
  size: { flex: 'none', fontVariantNumeric: 'tabular-nums', textAlign: 'end', width: 80 },
  thumb: {
    backgroundColor: cssVar.colorFillTertiary,
    borderRadius: cssVar.borderRadiusSM,
    flex: 'none',
    height: THUMB_SIZE,
    overflow: 'hidden',
    width: THUMB_SIZE,
  },
  thumbImage: { display: 'block', height: '100%', objectFit: 'cover', width: '100%' },
});

const Thumbnail = ({ item }: { item: AttachmentListItem }) => (
  <Center {...stylex.props(styles.thumb)}>
    {item.fileType.startsWith('image/') ? (
      <img alt={''} loading={'lazy'} src={item.url} {...stylex.props(styles.thumbImage)} />
    ) : (
      <FileIcon fileName={item.name} size={ICON_SIZE.xxl} />
    )}
  </Center>
);

/**
 * One file in 附件与生成: what it is, where it is used (opening that place),
 * its size and date. Clicking the row opens the file's detail over the list.
 */
const AttachmentRow = memo<{ item: AttachmentListItem }>(({ item }) => {
  const { i18n, t } = useTranslation(['file', 'common', 'components']);
  const [, setSearchParams] = useSearchParams();
  const channelsEnabled = useChannelsEnabled();
  const workspaceSlug = useActiveWorkspaceSlug();

  const placeText = describeAttachmentPlace(item, { locale: i18n.language, t });
  const placePath = item.place ? fileUsagePath(item.place, { channelsEnabled }) : undefined;

  // A system object's file (artboard, recording, skill…) stays with that object.
  const canSaveToDrive = item.ownerType !== 'other';

  const menuItems = useMemo<ItemType[]>(
    () => [
      ...(canSaveToDrive
        ? [
            {
              icon: <Icon icon={HardDriveIcon} />,
              key: 'saveToDrive',
              label: t('attachments.saveToDrive'),
              onClick: ({ domEvent }) => {
                domEvent.stopPropagation();
                void saveAttachmentToDrive(item.id);
              },
            } satisfies ItemType,
          ]
        : []),
      {
        icon: <Icon icon={DownloadIcon} />,
        key: 'download',
        label: t('download', { ns: 'common' }),
        onClick: ({ domEvent }) => {
          domEvent.stopPropagation();
          downloadFile(item.url, item.name).catch((error) => {
            console.error('Failed to download the attachment:', error);
            toast.error(t('FileManager.actions.downloadError', { ns: 'components' }));
          });
        },
      },
      { type: 'divider' },
      {
        danger: true,
        icon: <Icon icon={Trash2Icon} />,
        key: 'delete',
        label: t('delete', { ns: 'common' }),
        onClick: ({ domEvent }) => {
          domEvent.stopPropagation();
          void confirmDeleteFile({
            content: t('FileManager.actions.confirmDelete', { ns: 'components' }),
            fileId: item.id,
            onOk: () => void deleteAttachment(item.id),
          });
        },
      },
    ],
    [canSaveToDrive, item.id, item.name, item.url, t],
  );

  return (
    <Flexbox
      horizontal
      align={'center'}
      gap={12}
      {...stylex.props(styles.row)}
      onClick={() =>
        setSearchParams((previous) => {
          previous.set('file', item.id);
          return previous;
        })
      }
    >
      <Thumbnail item={item} />
      <Text {...stylex.props(styles.ellipsis, styles.name)} title={item.name}>
        {item.name}
      </Text>
      {placePath ? (
        <Link
          to={buildWorkspaceAwarePath(placePath, workspaceSlug)}
          {...stylex.props(styles.ellipsis, styles.place)}
          onClick={(event) => event.stopPropagation()}
        >
          <Flexbox horizontal align={'center'} gap={4}>
            <Text {...stylex.props(styles.ellipsis)} title={placeText} type={'secondary'}>
              {placeText}
            </Text>
            <Icon color={cssVar.colorTextTertiary} icon={ArrowUpRightIcon} />
          </Flexbox>
        </Link>
      ) : (
        <Text {...stylex.props(styles.ellipsis, styles.place)} title={placeText} type={'secondary'}>
          {placeText}
        </Text>
      )}
      <Text {...stylex.props(styles.size)} type={'secondary'}>
        {formatSize(item.size)}
      </Text>
      <Text {...stylex.props(styles.date)} type={'secondary'}>
        {dayjs(item.createdAt).format('YYYY-MM-DD')}
      </Text>
      <DropdownMenu items={menuItems} placement={'bottomRight'}>
        <ActionIcon
          icon={MoreHorizontalIcon}
          size={'small'}
          title={t('attachments.actions')}
          onClick={(event) => event.stopPropagation()}
        />
      </DropdownMenu>
    </Flexbox>
  );
});

AttachmentRow.displayName = 'AttachmentRow';

export default AttachmentRow;
