import {
  ImageGenerationApiName,
  ImageGenerationIdentifier,
} from '@lobechat/builtin-tool-image-generation';
import { LobeAgentApiName, LobeAgentIdentifier } from '@lobechat/builtin-tool-lobe-agent';
import { WebBrowsingApiName, WebBrowsingManifest } from '@lobechat/builtin-tool-web-browsing';
import { describe, expect, it } from 'vitest';

import { shouldShowCustomToolRender } from './shouldShowCustomToolRender';

describe('shouldShowCustomToolRender', () => {
  const subAgent = {
    apiName: LobeAgentApiName.callSubAgent,
    identifier: LobeAgentIdentifier,
    showCustomToolRender: true,
  };

  it('keeps the custom renderer for a failed sub-agent with a preserved thread', () => {
    expect(
      shouldShowCustomToolRender({
        ...subAgent,
        result: { error: { message: 'Child failed' }, state: { threadId: 'thd_saved' } },
      }),
    ).toBe(true);
  });

  it('keeps the custom PageContent card for a failed crawl carrying structured results', () => {
    expect(
      shouldShowCustomToolRender({
        apiName: WebBrowsingApiName.crawlSinglePage,
        identifier: WebBrowsingManifest.identifier,
        result: {
          error: { message: 'Blocked', type: 'BlockedPageError' },
          state: { results: [{ crawler: 'jina', data: { errorType: 'BlockedPageError' } }] },
        },
        showCustomToolRender: true,
      }),
    ).toBe(true);
  });

  it('uses the generic error renderer when there is no child thread to open', () => {
    expect(shouldShowCustomToolRender({ ...subAgent, result: { error: 'Child failed' } })).toBe(
      false,
    );
  });

  it('keeps the custom renderer for failed generateImage and getImageGenerationStatus calls', () => {
    expect(
      shouldShowCustomToolRender({
        apiName: ImageGenerationApiName.generateImage,
        identifier: ImageGenerationIdentifier,
        result: { error: { message: 'Image failed' } },
        showCustomToolRender: true,
      }),
    ).toBe(true);
    expect(
      shouldShowCustomToolRender({
        apiName: ImageGenerationApiName.getImageGenerationStatus,
        identifier: ImageGenerationIdentifier,
        result: { error: { message: 'Status failed' } },
        showCustomToolRender: true,
      }),
    ).toBe(true);
    expect(
      shouldShowCustomToolRender({
        apiName: ImageGenerationApiName.listImageModels,
        identifier: ImageGenerationIdentifier,
        result: { error: { message: 'List failed' } },
        showCustomToolRender: true,
      }),
    ).toBe(false);
  });

  it('keeps generic error rendering for other tools', () => {
    expect(
      shouldShowCustomToolRender({
        ...subAgent,
        apiName: LobeAgentApiName.createTodos,
        result: { error: 'Todo update failed', state: { threadId: 'thd_saved' } },
      }),
    ).toBe(false);
  });

  it('keeps the custom renderer for a failed generateImage call with generation records', () => {
    expect(
      shouldShowCustomToolRender({
        apiName: ImageGenerationApiName.generateImage,
        identifier: ImageGenerationIdentifier,
        result: {
          error: { message: 'One or more image generations failed.' },
          state: {
            generations: [{ asyncTaskId: 'task-1', generationId: 'gen-1', status: 'error' }],
          },
        },
        showCustomToolRender: true,
      }),
    ).toBe(true);

    expect(
      shouldShowCustomToolRender({
        apiName: ImageGenerationApiName.generateImage,
        identifier: ImageGenerationIdentifier,
        result: {
          error: { message: 'Invalid arguments' },
          state: { generations: [] },
        },
        showCustomToolRender: true,
      }),
    ).toBe(true);
  });

  it("keeps a run's card when a step of the flow failed", () => {
    const call = { apiName: 'runFlowStep', identifier: 'builtin-group-management' };
    const error = { message: 'Request was aborted.' };
    expect(
      shouldShowCustomToolRender({
        ...call,
        result: { error, state: { flow: { runId: 'run_1', stepId: 'draft' } } },
        showCustomToolRender: true,
      }),
    ).toBe(true);
    // Refused before anything ran: there is no run to show.
    expect(
      shouldShowCustomToolRender({ ...call, result: { error }, showCustomToolRender: true }),
    ).toBe(false);
  });

  it('respects the caller setting and ordinary success results', () => {
    expect(shouldShowCustomToolRender({ ...subAgent, result: {} })).toBe(true);
    expect(
      shouldShowCustomToolRender({
        ...subAgent,
        result: { error: 'Child failed', state: { threadId: 'thd_saved' } },
        showCustomToolRender: false,
      }),
    ).toBe(false);
  });
});
