import { ICON_SIZE } from '@lobechat/const/iconSize';
import { ToolResult, ToolResultList, ToolResultRow } from '@lobechat/shared-tool-ui/tool-result';
import type { CrawlPluginState } from '@lobechat/types';
import type { CrawlErrorResult, CrawlSuccessResult } from '@lobechat/web-crawler';
import { ActionIcon, Spin, stopPropagation } from '@lobehub/ui';
import { ExternalLink } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import WebFavicon from '@/components/WebFavicon';
import { useChatStore } from '@/store/chat';

import { WebBrowsingManifest } from '../../../manifest';

interface PagesContentProps {
  messageId?: string;
  results?: CrawlPluginState['results'];
  urls?: string[];
}

const shortUrl = (url: string) => url.replace(/^https?:\/\/(?:www\.)?/i, '').replace(/\/$/, '');

// The model writes these, so an address may not parse.
const favicon = (url: string) => {
  try {
    new URL(url);
  } catch {
    return undefined;
  }
  return <WebFavicon size={ICON_SIZE.xs} url={url} />;
};

/** Pages that were read, or are being read: one row each, whatever their number. */
const PagesContent = memo<PagesContentProps>(({ results, messageId, urls }) => {
  const { t } = useTranslation('plugin');
  const [openToolUI, togglePageContent] = useChatStore((s) => [s.openToolUI, s.togglePageContent]);

  if (!results || results.length === 0) {
    const reading = (urls ?? []).filter(Boolean);
    if (reading.length === 0) return null;

    return (
      <ToolResult>
        <ToolResultList>
          {reading.map((url, index) => (
            <ToolResultRow
              icon={favicon(url)}
              key={`${url}_${index}`}
              meta={<Spin size={'small'} />}
              title={shortUrl(url)}
            />
          ))}
        </ToolResultList>
      </ToolResult>
    );
  }

  return (
    <ToolResult>
      <ToolResultList>
        {results.map((result) => {
          const { originalUrl } = result;
          // Results stored before v2 keep the page on the result itself.
          const page = (result.data || result) as Partial<CrawlSuccessResult & CrawlErrorResult>;

          if (page.errorType || page.errorMessage)
            return (
              <ToolResultRow
                error={page.errorMessage || page.content}
                icon={favicon(originalUrl)}
                key={originalUrl}
                title={shortUrl(originalUrl)}
              />
            );

          // `length` is pinned to the crawled body; `content` may be a preview.
          const length = page.length ?? page.content?.length;

          return (
            <ToolResultRow
              description={page.description || page.content?.slice(0, 120)}
              descriptionRows={2}
              icon={favicon(originalUrl)}
              key={originalUrl}
              meta={!!length && t('search.crawPages.characters', { count: length })}
              title={page.title || shortUrl(originalUrl)}
              actions={
                <a
                  href={page.url || originalUrl}
                  rel={'noreferrer'}
                  target={'_blank'}
                  onClick={stopPropagation}
                >
                  <ActionIcon
                    icon={ExternalLink}
                    size={'small'}
                    title={t('search.crawPages.openPage')}
                  />
                </a>
              }
              onClick={
                messageId
                  ? () => {
                      openToolUI(messageId, WebBrowsingManifest.identifier);
                      togglePageContent(originalUrl);
                    }
                  : undefined
              }
            />
          );
        })}
      </ToolResultList>
    </ToolResult>
  );
});

PagesContent.displayName = 'WebPagesContent';

export default PagesContent;
