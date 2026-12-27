import { lambdaClient } from '@/libs/trpc/client';

interface UpsertCrawledDocumentParams {
  content: string;
  /** Crawler content type; `json` bodies get wrapped in a fenced code block before persisting. */
  contentType?: 'json';
  description?: string;
  title: string;
  topicId?: string;
  url: string;
}

export interface StoreRemoteImageResult {
  bytes?: number;
  error?: string;
  fileId?: string;
  mediaType?: string;
  sourceUrl: string;
  url: string;
}

export type StoreRemoteImageInput =
  | {
      url: string;
    }
  | {
      dataUrl: string;
      sourceUrl: string;
    };

class WebBrowsingService {
  upsertCrawledDocument = async (params: UpsertCrawledDocumentParams) => {
    return lambdaClient.webBrowsing.upsertCrawledDocument.mutate(params);
  };

  storeRemoteImages = async (
    items: StoreRemoteImageInput[],
  ): Promise<{ results: StoreRemoteImageResult[] }> => {
    return lambdaClient.webBrowsing.storeRemoteImages.mutate({ items });
  };
}

export const webBrowsingService = new WebBrowsingService();
