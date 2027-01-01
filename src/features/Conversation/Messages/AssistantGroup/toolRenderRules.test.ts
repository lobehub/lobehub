import { describe, expect, it } from 'vitest';

import {
  getBreakoutPredicate,
  isBreakoutTool,
  isDeliverableTool,
  isImageBearingTool,
  isImageOutputTool,
  isImageReadTool,
  isMcpAppTool,
  isViewTool,
  registerViewTool,
} from './toolRenderRules';

describe('isImageBearingTool', () => {
  const cc = (state?: unknown) =>
    ({
      apiName: 'Read',
      id: 't',
      identifier: 'claude-code',
      result: { content: 'x', id: 'r', state },
    }) as any;

  it('is true once a tool result carries an uploaded image', () => {
    expect(isImageBearingTool(cc({ images: [{ url: 'https://x/a.png' }] }))).toBe(true);
  });

  it('is false while the result is missing or the upload failed', () => {
    expect(isImageBearingTool(cc())).toBe(false);
    expect(isImageBearingTool(cc({ images: [{}] }))).toBe(false);
  });

  it('is true for a generateImage result with a finished asset', () => {
    expect(
      isImageBearingTool({
        apiName: 'generateImage',
        id: 't',
        identifier: 'lobe-image-generation',
        result: { content: 'x', id: 'r', state: { generations: [{ asset: { url: 'u' } }] } },
      } as any),
    ).toBe(true);
    expect(
      isImageBearingTool({
        apiName: 'generateImage',
        id: 't',
        identifier: 'lobe-image-generation',
        result: { content: 'x', id: 'r', state: { generations: [{ asset: null }] } },
      } as any),
    ).toBe(false);
  });
});

describe('isImageOutputTool', () => {
  it('is false for a tool that merely READ an image', () => {
    expect(
      isImageOutputTool({
        apiName: 'Read',
        id: 't',
        identifier: 'claude-code',
        result: { content: 'x', id: 'r', state: { images: [{ url: 'https://x/a.png' }] } },
      } as any),
    ).toBe(false);
  });

  it('is true for a Codex image output, including upload failures', () => {
    for (const state of [undefined, { images: [{ url: 'https://x/a.png' }] }]) {
      expect(
        isImageOutputTool({
          apiName: 'image_output',
          id: 't',
          identifier: 'codex',
          result: { content: 'x', id: 'r', state },
        } as any),
      ).toBe(true);
    }
  });

  it('is true for a generateImage result only once it carries a finished asset', () => {
    expect(
      isImageOutputTool({
        apiName: 'generateImage',
        id: 't',
        identifier: 'lobe-image-generation',
        result: { content: 'x', id: 'r', state: { generations: [{ asset: { url: 'u' } }] } },
      } as any),
    ).toBe(true);
    expect(
      isImageOutputTool({
        apiName: 'generateImage',
        id: 't',
        identifier: 'lobe-image-generation',
        result: { content: 'x', id: 'r', state: { generations: [{ asset: null }] } },
      } as any),
    ).toBe(false);
  });
});

describe('isMcpAppTool', () => {
  const mcp = (state?: unknown) =>
    ({
      apiName: 'get_weather',
      id: 't',
      identifier: 'weather-demo',
      result: { content: 'x', id: 'r', state },
    }) as any;
  const view = { mcpApp: { resourceUri: 'ui://weather/view' }, content: [] };

  it('is true once the result carries an MCP App view, on client and server-runtime shapes', () => {
    expect(isMcpAppTool(mcp(view))).toBe(true);
    expect(isMcpAppTool(mcp({ content: 'x', state: view, success: true }))).toBe(true);
  });

  it('is false while the result is missing or declares no ui:// view', () => {
    expect(isMcpAppTool(mcp())).toBe(false);
    expect(isMcpAppTool(mcp({ content: [] }))).toBe(false);
    expect(isMcpAppTool(mcp({ content: [], mcpApp: { resourceUri: 'https://x' } }))).toBe(false);
  });

  it('breaks out of collapsed workflow runs', () => {
    expect(isBreakoutTool(mcp(view))).toBe(true);
    expect(isBreakoutTool(mcp({ content: [] }))).toBe(false);
  });
});

describe('getBreakoutPredicate', () => {
  const imageRead = {
    apiName: 'Read',
    id: 't',
    identifier: 'claude-code',
    result: { content: 'x', id: 'r', state: { images: [{ url: 'https://x/a.png' }] } },
  } as any;
  const mcpApp = {
    apiName: 'get_weather',
    id: 't',
    identifier: 'weather-demo',
    result: { content: 'x', id: 'r', state: { mcpApp: { resourceUri: 'ui://weather/view' } } },
  } as any;

  it('breaks out image reads unless the user turned them off', () => {
    expect(isImageReadTool(imageRead)).toBe(true);
    expect(getBreakoutPredicate({})(imageRead)).toBe(true);
    expect(getBreakoutPredicate({ showImageReads: false })(imageRead)).toBe(false);
  });

  it('breaks out MCP App views whatever the image setting', () => {
    expect(getBreakoutPredicate({})(mcpApp)).toBe(true);
    expect(getBreakoutPredicate({ showImageReads: false })(mcpApp)).toBe(true);
  });
});

describe('Codex proposed plan', () => {
  const plan = { apiName: 'proposed_plan', id: 'plan-1', identifier: 'codex' } as any;

  it('is the turn deliverable, so a finished turn keeps it out of the fold', () => {
    expect(isDeliverableTool(plan)).toBe(true);
    expect(isDeliverableTool({ ...plan, apiName: 'command_execution' })).toBe(false);
  });

  it('breaks out of a collapsed run whatever the image setting', () => {
    expect(isBreakoutTool(plan)).toBe(true);
    expect(getBreakoutPredicate({ showImageReads: false })(plan)).toBe(true);
    expect(getBreakoutPredicate({})(plan)).toBe(true);
    expect(getBreakoutPredicate({})({ ...plan, identifier: 'claude-code' })).toBe(false);
  });
});

describe('views the turn delivers', () => {
  const card = (state?: unknown, apiName = 'renderUI') =>
    ({
      apiName,
      id: 'card-1',
      identifier: 'lobe-a2ui',
      result: { content: 'x', id: 'r', state },
    }) as any;
  const drawn = { surface: { operations: [], surfaceId: 'profile' } };

  it('is a card the Agent drew, not a failed draw or a docs read', () => {
    expect(isViewTool(card(drawn))).toBe(true);
    expect(isViewTool(card())).toBe(false);
    expect(isViewTool(card({}))).toBe(false);
    expect(isViewTool(card(undefined, 'readCardDocs'))).toBe(false);
  });

  it('is a registered API of another tool once its result settled without error', () => {
    registerViewTool('board-demo', ['createBoard']);
    const board = (apiName: string, result?: unknown) =>
      ({ apiName, id: 'b', identifier: 'board-demo', result }) as any;

    expect(isViewTool(board('createBoard', { content: 'x', id: 'r', state: { id: 'a' } }))).toBe(
      true,
    );
    expect(isViewTool(board('createBoard'))).toBe(false);
    expect(
      isViewTool(board('createBoard', { content: 'x', error: { message: 'no' }, id: 'r' })),
    ).toBe(false);
    expect(isViewTool(board('listBoards', { content: 'x', id: 'r', state: {} }))).toBe(false);
  });

  it('stays a view for a call saved under the id the tool had before its rename', () => {
    registerViewTool('builtin-app', ['createApp']);
    expect(
      isViewTool({
        apiName: 'createApp',
        id: 'a',
        identifier: 'lobe-app',
        result: { content: 'x', id: 'r', state: {} },
      } as any),
    ).toBe(true);
  });

  it('breaks out of a collapsed run, and leaves the fold to lifting', () => {
    expect(getBreakoutPredicate({})(card(drawn))).toBe(true);
    expect(getBreakoutPredicate({ showImageReads: false })(card(drawn))).toBe(true);
    expect(isBreakoutTool(card(drawn))).toBe(true);
    expect(isDeliverableTool(card(drawn))).toBe(false);
  });
});
