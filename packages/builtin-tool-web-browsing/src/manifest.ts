import type { BuiltinToolManifest } from '@lobechat/types';

import { CRAWL_MAX_URLS } from './const';
import { buildSearchApiSpec } from './resolveManifest';
import { systemPrompt } from './systemRole';
import { WebBrowsingApiName } from './types';

export { resolveWebBrowsingManifest } from './resolveManifest';

export const WebBrowsingManifest: BuiltinToolManifest = {
  api: [
    {
      ...buildSearchApiSpec(),
      maxCallsPerOperation: 10,
      name: WebBrowsingApiName.search,
    },
    {
      description: 'Crawl one absolute http(s) HTML/text webpage URL.',
      name: WebBrowsingApiName.crawlSinglePage,
      parameters: {
        additionalProperties: false,
        properties: {
          offset: {
            description:
              'Omit on first read. To continue a truncated page without saving it again, use the 1-based line number in the result, including 1.',
            minimum: 1,
            type: 'integer',
          },
          url: {
            description: 'Absolute http(s) URL to crawl',
            type: 'string',
          },
        },
        required: ['url'],
        type: 'object',
      },
    },
    {
      description: 'Crawl multiple absolute http(s) HTML/text webpage URLs.',
      name: WebBrowsingApiName.crawlMultiPages,
      parameters: {
        additionalProperties: false,
        properties: {
          urls: {
            items: {
              description: 'Absolute http(s) URL to crawl',
              type: 'string',
            },
            maxItems: CRAWL_MAX_URLS,
            minItems: 1,
            type: 'array',
          },
        },
        required: ['urls'],
        type: 'object',
      },
    },
    {
      description:
        'View the actual visual content of one public image URL, for example to confirm details of a search candidate image.',
      name: WebBrowsingApiName.fetchSingleImage,
      parameters: {
        additionalProperties: false,
        properties: {
          url: {
            description:
              'Public http(s) URL of the image to view (for example an imgSrc or thumbnail URL from search results).',
            type: 'string',
          },
        },
        required: ['url'],
        type: 'object',
      },
    },
    {
      description: `View 1 to ${CRAWL_MAX_URLS} public image URLs at once to compare and pick the best candidate image.`,
      name: WebBrowsingApiName.fetchMultiImage,
      parameters: {
        additionalProperties: false,
        properties: {
          urls: {
            description: `1 to ${CRAWL_MAX_URLS} public http(s) image URLs to view and compare (for example imgSrc or thumbnail URLs from search results).`,
            items: {
              type: 'string',
            },
            maxItems: CRAWL_MAX_URLS,
            minItems: 1,
            type: 'array',
          },
        },
        required: ['urls'],
        type: 'object',
      },
    },
  ],
  identifier: 'lobe-web-browsing',
  meta: {
    avatar: '🌐',
    description:
      'Search the web for current information and crawl web pages to extract content. Supports automatic engine selection, categories, and time ranges.',
    readme:
      'Search the web for current information and crawl web pages to extract content. Supports automatic engine selection, categories, and time ranges for comprehensive research.',
    title: 'Web Browsing',
  },
  systemRole: systemPrompt(),
  type: 'builtin',
};
