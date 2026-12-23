import { BaseExecutor, type BuiltinToolContext, type BuiltinToolResult } from '@lobechat/types';

import {
  A2uiApiName,
  A2uiIdentifier,
  type CreateLiveSurfaceToolParams,
  type ReadCardDocsParams,
  type RenderUIParams,
  type RepairLiveSurfaceScriptToolParams,
} from '../../types';

/** Where the card tool runs: the package runtime on a server, or a forwarder to it in a browser. */
export interface A2uiToolRuntime {
  createLiveSurface?: (params: CreateLiveSurfaceToolParams) => Promise<BuiltinToolResult>;
  readCardDocs: (params: ReadCardDocsParams) => Promise<BuiltinToolResult>;
  renderUI: (params: RenderUIParams) => Promise<BuiltinToolResult>;
  repairLiveSurfaceScript?: (
    params: RepairLiveSurfaceScriptToolParams,
  ) => Promise<BuiltinToolResult>;
}

export class A2uiExecutor extends BaseExecutor<typeof A2uiApiName> {
  readonly identifier = A2uiIdentifier;
  protected readonly apiEnum = A2uiApiName;

  private runtime: A2uiToolRuntime;

  constructor(runtime: A2uiToolRuntime) {
    super();
    this.runtime = runtime;
  }

  renderUI = async (params: RenderUIParams, _ctx: BuiltinToolContext): Promise<BuiltinToolResult> =>
    this.runtime.renderUI(params);

  readCardDocs = async (
    params: ReadCardDocsParams,
    _ctx: BuiltinToolContext,
  ): Promise<BuiltinToolResult> => this.runtime.readCardDocs(params);

  createLiveSurface = async (
    params: CreateLiveSurfaceToolParams,
    _ctx: BuiltinToolContext,
  ): Promise<BuiltinToolResult> => {
    if (!this.runtime.createLiveSurface) {
      return {
        content: 'LiveSurface creation is unavailable in this runtime; use renderUI instead.',
        success: false,
      };
    }
    return this.runtime.createLiveSurface(params);
  };

  repairLiveSurfaceScript = async (
    params: RepairLiveSurfaceScriptToolParams,
    _ctx: BuiltinToolContext,
  ): Promise<BuiltinToolResult> => {
    if (!this.runtime.repairLiveSurfaceScript) {
      return {
        content: 'LiveSurface script repair is unavailable in this runtime.',
        success: false,
      };
    }
    return this.runtime.repairLiveSurfaceScript(params);
  };
}
