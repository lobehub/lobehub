import type {
  CreateLiveSurfaceInput,
  LiveSurfaceToolState,
  RepairLiveSurfaceScriptInput,
} from '@lobechat/types';
import { A2UI_TOOL_IDENTIFIER } from '@lobehub/a2ui/records';
import {
  A2UI_DOCS_TOOL_NAME,
  A2UI_TOOL_NAME,
  type A2uiDocsParams,
  type A2uiToolParams,
  type A2uiToolState,
} from '@lobehub/a2ui/tool';

export const A2uiIdentifier = A2UI_TOOL_IDENTIFIER;

export const A2uiApiName = {
  createLiveSurface: 'createLiveSurface',
  readCardDocs: A2UI_DOCS_TOOL_NAME,
  renderUI: A2UI_TOOL_NAME,
  repairLiveSurfaceScript: 'repairLiveSurfaceScript',
} as const;

/** Component or function names from the card guide's index, to read in full. */
export type ReadCardDocsParams = A2uiDocsParams;

/** A2UI 1.0 messages for one surface: createSurface, updateComponents, updateDataModel. */
export type RenderUIParams = A2uiToolParams;

/** What the Render draws, and what a Channel reply carries once published. */
export type RenderUIState = A2uiToolState | LiveSurfaceToolState;

/** Tool params for creating an immutable-skeleton, sandbox-refreshed LiveSurface. */
export type CreateLiveSurfaceToolParams = Omit<CreateLiveSurfaceInput, 'sandbox'> & {
  sandbox: Omit<CreateLiveSurfaceInput['sandbox'], 'runtime'> & {
    runtime?: CreateLiveSurfaceInput['sandbox']['runtime'];
  };
};

/** Tool params for repairing only the fetch script of an existing LiveSurface. */
export type RepairLiveSurfaceScriptToolParams = Omit<RepairLiveSurfaceScriptInput, 'sandbox'> & {
  sandbox: Omit<RepairLiveSurfaceScriptInput['sandbox'], 'runtime'> & {
    runtime?: RepairLiveSurfaceScriptInput['sandbox']['runtime'];
  };
};
