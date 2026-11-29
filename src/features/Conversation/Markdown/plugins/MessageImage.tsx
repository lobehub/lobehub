import { ActionIcon, Flexbox, Image } from '@lobehub/ui';
import { RotateCw } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import type { ExtraProps } from 'react-markdown';
import type { Plugin } from 'unified';
import { visit } from 'unist-util-visit';

import { useClientDataSWR } from '@/libs/swr';
import { projectFileService } from '@/services/projectFile';
import { messageImagePath } from '@/utils/messageImagePath';

import type { MarkdownElementProps } from './type';

export const messageImageTag = 'lobeMessageImage';

export const rehypeMessageImage: Plugin = () => (tree) => {
  visit(tree, 'element', (element) => {
    const node = element as NonNullable<ExtraProps['node']>;
    const { src } = node.properties;
    if (node.tagName === 'img' && typeof src === 'string' && messageImagePath(src)) {
      node.tagName = messageImageTag;
      node.properties = { alt: node.properties.alt, imageSource: src };
    }
  });
};

export const MessageImage = memo<
  MarkdownElementProps<{ alt?: string; imageSource: string }> & { pending: boolean }
>(({ id, node, pending }) => {
  const { t } = useTranslation(['file', 'common']);
  const { alt, imageSource: src } = node.properties;
  const { data, error, mutate } = useClientDataSWR(
    !pending && src && ['messageImagePreview', id, src],
    () => projectFileService.getMessageImagePreview(id, src),
    { dedupingInterval: 2000, revalidateIfStale: false, revalidateOnFocus: false },
  );
  if (data) return <Image alt={alt} src={data} style={{ maxWidth: '100%' }} variant="borderless" />;
  if (!error) return <span aria-busy>{alt || t('common:loading')}</span>;
  return (
    <Flexbox horizontal align="center" gap={4}>
      <span>
        {alt && `${alt} · `}
        {t('imageViewer.loadFailed')}
      </span>
      <ActionIcon
        aria-label={t('common:retry')}
        icon={RotateCw}
        title={t('common:retry')}
        onClick={() => void mutate()}
      />
    </Flexbox>
  );
});
