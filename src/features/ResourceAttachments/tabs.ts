import type { AttachmentCategory, AttachmentCounts } from '@/database/repositories/fileAttachments';
import type { FileOwnerType } from '@/types/files';

/** The tabs of 附件与生成, in display order; `other` has no tab of its own. */
export const ATTACHMENT_TABS = [
  'all',
  'chat',
  'channel',
  'document',
  'avatar',
  'generation',
] as const satisfies readonly AttachmentCategory[];
export type AttachmentTab = (typeof ATTACHMENT_TABS)[number];

/** A category 全部 shows as a section. */
export type AttachmentSectionCategory = Exclude<AttachmentCategory, 'all'>;

const SECTION_ORDER: AttachmentSectionCategory[] = [
  'chat',
  'channel',
  'document',
  'avatar',
  'generation',
  'other',
];

/** The tab a `?tab=` value names; anything else opens 全部. */
export const parseAttachmentTab = (value: string | null): AttachmentTab =>
  ATTACHMENT_TABS.find((tab) => tab === value) ?? 'all';

/** The sections of 全部: every category that holds files, in tab order, `other` last. */
export const attachmentSections = (counts: AttachmentCounts): AttachmentSectionCategory[] =>
  SECTION_ORDER.filter((category) => counts[category].count > 0);

/** The category a file's owner lists under; library material lists in the Drive instead. */
export const ownerCategory = (
  ownerType: FileOwnerType | null | undefined,
): AttachmentSectionCategory | undefined => {
  switch (ownerType) {
    case 'message': {
      return 'chat';
    }
    case 'channel_message': {
      return 'channel';
    }
    case 'document':
    case 'avatar':
    case 'generation':
    case 'other': {
      return ownerType;
    }
    default: {
      return undefined;
    }
  }
};
