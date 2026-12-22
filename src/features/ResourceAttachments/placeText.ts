import type { TFunction } from 'i18next';

import type { AttachmentListItem } from '@/database/repositories/fileAttachments';
import { fileUsageMeta } from '@/features/ResourceManager/components/FileUsage/usageMeta';
import { FILE_OWNER_KINDS, type FileOwnerKind } from '@/types/files';

const isOwnerKind = (kind: string | null): kind is FileOwnerKind =>
  FILE_OWNER_KINDS.some((known) => known === kind);

/**
 * Where a row's file is used, in one line: its place and who used it there
 * when (`#design · Zhou 12/12`), else what kind of object it belongs to
 * (an agent's avatar, a skill package), else that no visible place uses it.
 */
export const describeAttachmentPlace = (
  item: Pick<AttachmentListItem, 'ownerKind' | 'place'>,
  { locale, t }: { locale: string; t: TFunction<'file'> },
): string => {
  const { place } = item;
  if (place) {
    const name = t(`detail.usage.place.${place.kind}`, {
      title: place.title || t('detail.usage.untitled'),
    });
    return [name, fileUsageMeta(place, { locale, t, variant: 'detail' })]
      .filter(Boolean)
      .join(' · ');
  }
  return isOwnerKind(item.ownerKind)
    ? t(`attachments.ownerKind.${item.ownerKind}`)
    : t('attachments.unplaced');
};
