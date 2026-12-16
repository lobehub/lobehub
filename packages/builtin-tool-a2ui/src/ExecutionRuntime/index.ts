import type {
  BuiltinServerRuntimeOutput,
  CreateLiveSurfaceResult,
  RepairLiveSurfaceScriptResult,
} from '@lobechat/types';
import { A2UI_CATALOG_ID, A2UI_VERSION } from '@lobehub/a2ui/constants';

import type {
  CreateLiveSurfaceToolParams,
  ReadCardDocsParams,
  RenderUIParams,
  RepairLiveSurfaceScriptToolParams,
} from '../types';

/** The processor (schemas, examples, validator) loads on first use, so the tool registry stays light. */
const processor = async () => (await import('@lobehub/a2ui/processor')).getA2uiProcessor();

export interface A2uiLiveSurfaceDelegate {
  createLiveSurface: (params: CreateLiveSurfaceToolParams) => Promise<CreateLiveSurfaceResult>;
  repairLiveSurfaceScript: (
    params: RepairLiveSurfaceScriptToolParams,
  ) => Promise<RepairLiveSurfaceScriptResult>;
}

/**
 * Validates and stores a card, reads component docs, and creates/repairs sandbox-backed
 * LiveSurfaces when a host delegate is supplied.
 */
export class A2uiExecutionRuntime {
  private readonly liveSurfaceDelegate?: A2uiLiveSurfaceDelegate;

  constructor(options?: { liveSurfaceDelegate?: A2uiLiveSurfaceDelegate }) {
    this.liveSurfaceDelegate = options?.liveSurfaceDelegate;
  }

  async renderUI(params: RenderUIParams): Promise<BuiltinServerRuntimeOutput> {
    return (await processor()).execute(params) as BuiltinServerRuntimeOutput;
  }

  async readCardDocs(params: ReadCardDocsParams): Promise<BuiltinServerRuntimeOutput> {
    return { content: (await processor()).docs(params), success: true };
  }

  async createLiveSurface(
    params: CreateLiveSurfaceToolParams,
  ): Promise<BuiltinServerRuntimeOutput> {
    if (!this.liveSurfaceDelegate) {
      return {
        content:
          'Live sandbox-backed surfaces are unavailable in this runtime (no sandbox active). Draw a static card with renderUI instead.',
        error: { message: 'LiveSurface delegate unavailable', type: 'LiveSurfaceUnavailable' },
        success: false,
      };
    }

    const result = await this.liveSurfaceDelegate.createLiveSurface(params);
    if (!result.success) {
      const details = result.error.details?.length
        ? `\nDetails:\n${result.error.details.map((line) => `- ${line}`).join('\n')}`
        : '';
      const stderr = result.logs?.stderr ? `\nstderr:\n${result.logs.stderr}` : '';
      return {
        content: `LiveSurface dry-run failed (${result.error.code}): ${result.error.message}${details}${stderr}`,
        error: result.error,
        success: false,
      };
    }

    const { run, snapshot, surface } = result;
    const dataModel = snapshot.latestOkDataModel;
    const record = {
      catalogId: A2UI_CATALOG_ID,
      fallback: surface.fallback,
      operations: dataModel
        ? [
            ...surface.operations,
            {
              updateDataModel: { path: '/', surfaceId: surface.id, value: dataModel },
              version: A2UI_VERSION,
            },
          ]
        : surface.operations,
      ...(surface.presentation ? { presentation: surface.presentation } : {}),
      surfaceId: surface.id,
      title: surface.title,
      version: A2UI_VERSION,
    };

    return {
      content: `Live report "${surface.title}" created (surfaceId: ${surface.id}, runId: ${run.id}). ${surface.fallback}`,
      state: {
        liveSurfaceId: surface.id,
        surface: record,
      },
      success: true,
    };
  }

  async repairLiveSurfaceScript(
    params: RepairLiveSurfaceScriptToolParams,
  ): Promise<BuiltinServerRuntimeOutput> {
    if (!this.liveSurfaceDelegate) {
      return {
        content: 'Live sandbox-backed surfaces are unavailable in this runtime.',
        error: { message: 'LiveSurface delegate unavailable', type: 'LiveSurfaceUnavailable' },
        success: false,
      };
    }

    const result = await this.liveSurfaceDelegate.repairLiveSurfaceScript(params);
    if (!result.success) {
      const details = result.error.details?.length
        ? `\nDetails:\n${result.error.details.map((line) => `- ${line}`).join('\n')}`
        : '';
      const stderr = result.logs?.stderr ? `\nstderr:\n${result.logs.stderr}` : '';
      return {
        content: `Script repair dry-run failed (${result.error.code}): ${result.error.message}${details}${stderr}`,
        error: result.error,
        success: false,
      };
    }

    return {
      content: `Repaired script for LiveSurface "${result.snapshot.surface.title}" (${result.snapshot.surface.id}); verified run ${result.run.id} passed all checks.`,
      state: {
        liveSurfaceId: result.snapshot.surface.id,
        runId: result.run.id,
      },
      success: true,
    };
  }
}
