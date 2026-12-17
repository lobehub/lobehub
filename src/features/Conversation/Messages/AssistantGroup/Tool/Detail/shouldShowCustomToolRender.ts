import { isCallSubAgentCall } from '@lobechat/builtin-tool-lobe-agent';
import { WebBrowsingManifest } from '@lobechat/builtin-tool-web-browsing';
import type { ChatToolResult } from '@lobechat/types';

interface CustomToolRenderInput {
  apiName: string;
  identifier: string;
  result: Pick<ChatToolResult, 'error' | 'state'>;
  showCustomToolRender?: boolean;
}

/**
 * A failed `callSubAgent` whose child thread was preserved keeps its custom
 * render: that card is the only entry to the sub-agent's work.
 */
const isFailedSubAgentWithThread = ({
  apiName,
  identifier,
  result,
}: Omit<CustomToolRenderInput, 'showCustomToolRender'>): boolean =>
  isCallSubAgentCall({ apiName, identifier }) && typeof result.state?.threadId === 'string';

/**
 * A failed crawl with structured per-URL results renders through `PageContent`
 * (`CrawlerResultCard` displays its own `<Alert>` error card + crawler meta).
 */
const isFailedCrawlWithResults = ({
  identifier,
  result,
}: Omit<CustomToolRenderInput, 'showCustomToolRender'>): boolean =>
  identifier === WebBrowsingManifest.identifier &&
  Array.isArray(result.state?.results) &&
  result.state.results.length > 0;

/**
 * Errored results fall back to the generic error view, except tools whose
 * custom render owns structured failure state.
 */
export const shouldShowCustomToolRender = ({
  apiName,
  identifier,
  result,
  showCustomToolRender,
}: CustomToolRenderInput): boolean => {
  if (!showCustomToolRender) return false;
  if (!result.error) return true;

  return (
    isFailedSubAgentWithThread({ apiName, identifier, result }) ||
    isFailedCrawlWithResults({ apiName, identifier, result })
  );
};
