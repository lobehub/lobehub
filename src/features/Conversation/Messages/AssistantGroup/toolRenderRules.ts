import { A2uiApiName, A2uiIdentifier } from '@lobechat/builtin-tool-a2ui';
import {
  GroupManagementApiName,
  GroupManagementIdentifier,
} from '@lobechat/builtin-tool-group-management';
import {
  ImageGenerationApiName,
  ImageGenerationIdentifier,
} from '@lobechat/builtin-tool-image-generation';
import { type ChatToolPayloadWithResult, normalizeBuiltinToolIdentifier } from '@lobechat/types';

import { getMcpAppFromState } from '@/libs/mcp/mcpApp';

const hasUploadedImages = (state: unknown): boolean =>
  !!(state as { images?: { url?: string }[] } | undefined)?.images?.some((image) => !!image.url);

const hasGeneratedImage = (state: unknown): boolean =>
  !!(state as { generations?: { asset?: unknown }[] } | undefined)?.generations?.some(
    (generation) => !!generation.asset,
  );

/**
 * Tools whose result IS an image the turn produced — a generated image, or a
 * Codex image output. These are the turn's deliverable, so a finished turn
 * carrying one must not fold it away.
 *
 * Deliberately excludes tools that merely READ an image (`readFile`, Claude
 * Code `Read`, the in-app browser's `screenshot`): a read is one ordinary step
 * among many, and letting it block the fold unfolded the whole process.
 */
export const isImageOutputTool = (tool: ChatToolPayloadWithResult): boolean => {
  // Image delivery failures must stay visible alongside successful outputs.
  if (tool.identifier === 'codex' && tool.apiName === 'image_output') return true;

  const state = tool.result?.state;
  if (!state) return false;

  return (
    tool.identifier === ImageGenerationIdentifier &&
    tool.apiName === ImageGenerationApiName.generateImage &&
    hasGeneratedImage(state)
  );
};

/**
 * A plan Codex proposed in plan mode (`proposed_plan`): the turn delivers the
 * plan, and its Execute plan / Keep discussing buttons, so neither folds away.
 */
export const isProposedPlanTool = (tool: ChatToolPayloadWithResult): boolean =>
  tool.identifier === 'codex' && tool.apiName === 'proposed_plan';

export const isDeliverableTool = (tool: ChatToolPayloadWithResult): boolean =>
  isImageOutputTool(tool) || isProposedPlanTool(tool);

const viewApis = new Map<string, Set<string>>([
  [
    GroupManagementIdentifier,
    new Set<string>([GroupManagementApiName.runFlowStep, GroupManagementApiName.updateFlow]),
  ],
]);

/**
 * A step of a group's flow: its card is there to be watched while members work,
 * so it shows from the moment the call is dispatched, long before a result.
 */
export const isLiveViewTool = (tool: ChatToolPayloadWithResult): boolean =>
  tool.identifier === GroupManagementIdentifier &&
  tool.apiName === GroupManagementApiName.runFlowStep &&
  !!(tool.result?.state as { flow?: { stepId?: string } } | undefined)?.flow;

/** Flow cards fill their top right corner themselves, so nothing may float over it. */
export const isFlowCardTool = (tool: ChatToolPayloadWithResult): boolean =>
  tool.identifier === GroupManagementIdentifier &&
  !!viewApis.get(tool.identifier)?.has(tool.apiName);

export const registerViewTool = (identifier: string, apiNames: string[]) => {
  viewApis.set(identifier, new Set([...(viewApis.get(identifier) ?? []), ...apiNames]));
};

const isA2uiCardTool = (tool: ChatToolPayloadWithResult): boolean =>
  tool.identifier === A2uiIdentifier &&
  tool.apiName === A2uiApiName.renderUI &&
  !!(tool.result?.state as { surface?: unknown } | undefined)?.surface;

const isRegisteredViewTool = (tool: ChatToolPayloadWithResult): boolean =>
  !!viewApis.get(normalizeBuiltinToolIdentifier(tool.identifier))?.has(tool.apiName) &&
  !!tool.result &&
  !tool.result.error;

export const isViewTool = (tool: ChatToolPayloadWithResult): boolean =>
  isA2uiCardTool(tool) || isLiveViewTool(tool) || isRegisteredViewTool(tool);

/**
 * Any tool whose result carries an image, output or read. Drives the workflow
 * breakout only: a read image still surfaces as its own row once the process is
 * unfolded, but no longer keeps that process from folding in the first place.
 */
export const isImageBearingTool = (tool: ChatToolPayloadWithResult): boolean =>
  isImageOutputTool(tool) || hasUploadedImages(tool.result?.state);

/**
 * Tools whose result renders an interactive MCP App view. Like a produced image,
 * the view is what the turn delivers, so it stays on screen after the turn
 * while the rest of the process folds.
 */
export const isMcpAppTool = (tool: ChatToolPayloadWithResult): boolean =>
  !!getMcpAppFromState(tool.result?.state);

/** Tools that surface on their own between collapsed workflow runs. */
export const isBreakoutTool = (tool: ChatToolPayloadWithResult): boolean =>
  isImageBearingTool(tool) || isMcpAppTool(tool) || isProposedPlanTool(tool) || isViewTool(tool);

/**
 * A tool that only READ an image (Claude Code `Read`, `readFile`, a browser
 * `screenshot`) without producing one. The user setting
 * `showImageReadPreview` decides whether these break out of the workflow
 * collapse and open their image by default, or fold in like any other call.
 */
export const isImageReadTool = (tool: ChatToolPayloadWithResult): boolean =>
  !isImageOutputTool(tool) && hasUploadedImages(tool.result?.state);

export interface BreakoutToolOptions {
  /**
   * User setting `showImageReadPreview`. Off folds image reads into the run;
   * produced images and MCP App views still break out.
   * @default true
   */
  showImageReads?: boolean;
}

/** Picks the breakout predicate for the user setting. */
export const getBreakoutPredicate = ({
  showImageReads = true,
}: BreakoutToolOptions): ((tool: ChatToolPayloadWithResult) => boolean) => {
  const isImageBreakout = showImageReads ? isImageBearingTool : isImageOutputTool;

  return (tool) =>
    isImageBreakout(tool) || isMcpAppTool(tool) || isProposedPlanTool(tool) || isViewTool(tool);
};
