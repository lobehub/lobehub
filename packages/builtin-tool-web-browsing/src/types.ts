import type { SearchImageRegion, SearchParams } from '@lobechat/types';

export { buildImageRefCandidates, matchImageRef, resolveCurrentUserMessageId } from './imageRef';

export const WebBrowsingApiName = {
  crawlMultiPages: 'crawlMultiPages',
  crawlSinglePage: 'crawlSinglePage',
  fetchMultiImage: 'fetchMultiImage',
  fetchSingleImage: 'fetchSingleImage',
  search: 'search',
} as const;

export type WebBrowsingApiNameType = (typeof WebBrowsingApiName)[keyof typeof WebBrowsingApiName];

export interface WebBrowsingSearchImage {
  ref?: string;
  region?: SearchImageRegion;
  url?: string;
}

export interface WebBrowsingSearchQuery extends Omit<SearchParams, 'image'> {
  image?: WebBrowsingSearchImage;
  query?: string;
}
