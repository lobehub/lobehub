import type { TFunction } from 'i18next';

import type { FileUsage } from '@/database/repositories/fileUsage';

interface FileUsageMetaOptions {
  locale: string;
  /** Today, for leaving out the year of a date in the current year. */
  now?: Date;
  t: TFunction<'file'>;
  /**
   * `delete` says what removing the file does to the place; `detail` says who
   * used the file there and when.
   */
  variant: 'delete' | 'detail';
}

/** The second line under a place that uses a file, empty when there is nothing to say. */
export const fileUsageMeta = (
  usage: FileUsage,
  { locale, now = new Date(), t, variant }: FileUsageMetaOptions,
): string => {
  const at = usage.referencedAt ? new Date(usage.referencedAt) : undefined;
  const date =
    at &&
    new Intl.DateTimeFormat(locale, {
      day: 'numeric',
      month: 'short',
      year: at.getFullYear() === now.getFullYear() ? undefined : 'numeric',
    }).format(at);

  let parts: (string | null | undefined)[];
  switch (usage.kind) {
    case 'topic': {
      // An untitled agent is named as the agent breadcrumb names it.
      const agent =
        usage.agentId &&
        (usage.agentTitle ||
          (usage.agentSlug === 'inbox'
            ? t('inbox.title', { ns: 'chat' })
            : t('defaultSession', { ns: 'common' })));
      parts =
        variant === 'delete'
          ? [agent]
          : [agent, date && t('detail.usage.meta.referenced', { date })];
      break;
    }
    case 'channel': {
      parts = [usage.senderName, date && t('detail.usage.meta.channelMessage', { date })];
      break;
    }
    case 'knowledgeBase': {
      parts =
        variant === 'delete'
          ? [t('detail.usage.meta.removedFromLibrary')]
          : [date && t('detail.usage.meta.added', { date })];
      break;
    }
    default: {
      parts = [date && t('detail.usage.meta.referenced', { date })];
    }
  }
  return parts.filter(Boolean).join(' · ');
};
