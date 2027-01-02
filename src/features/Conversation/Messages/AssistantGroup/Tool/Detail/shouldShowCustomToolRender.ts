import {
  GroupManagementApiName,
  GroupManagementIdentifier,
} from '@lobechat/builtin-tool-group-management';
import {
  ImageGenerationApiName,
  ImageGenerationIdentifier,
} from '@lobechat/builtin-tool-image-generation';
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
 * Failed image-generation calls keep their custom render so task-level error
 * states (such as plan/tier access cards, quota recovery cards, or pre-task
 * structured error alerts) render instead of dumping raw tool arguments and text.
 */
const isFailedImageGenerationCall = ({
  apiName,
  identifier,
}: Pick<CustomToolRenderInput, 'apiName' | 'identifier'>): boolean =>
  identifier === ImageGenerationIdentifier &&
  (apiName === ImageGenerationApiName.generateImage ||
    apiName === ImageGenerationApiName.getImageGenerationStatus);

/**
 * A step of a group's flow whose member failed or was stopped: the run's card
 * says who, keeps what the others delivered and stays the place to go on from.
 */
const isFailedFlowStep = ({
  apiName,
  identifier,
  result,
}: Omit<CustomToolRenderInput, 'showCustomToolRender'>): boolean =>
  identifier === GroupManagementIdentifier &&
  apiName === GroupManagementApiName.runFlowStep &&
  !!result.state?.flow?.stepId;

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
    isFailedCrawlWithResults({ apiName, identifier, result }) ||
    isFailedImageGenerationCall({ apiName, identifier }) ||
    isFailedFlowStep({ apiName, identifier, result })
  );
};
