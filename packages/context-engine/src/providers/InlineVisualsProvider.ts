import { inlineVisualsPrompt } from '@lobechat/prompts';
import debug from 'debug';

import { BaseSystemRoleProvider } from '../base/BaseSystemRoleProvider';
import type { PipelineContext, ProcessorOptions } from '../types';

declare module '../types' {
  interface PipelineContextMetadataOverrides {
    inlineVisualsInjected?: boolean;
  }
}

const log = debug('context-engine:provider:InlineVisualsProvider');

export const A2UI_TOOL_ID = 'lobe-a2ui';

export interface InlineVisualsProviderConfig {
  enabled?: boolean;
}

export class InlineVisualsProvider extends BaseSystemRoleProvider {
  readonly name = 'InlineVisualsProvider';

  constructor(
    private config: InlineVisualsProviderConfig = {},
    options: ProcessorOptions = {},
  ) {
    super(options);
  }

  protected buildSystemRoleContent(_context: PipelineContext): string | null {
    if (!this.config.enabled) {
      log('Inline visuals disabled, skipping');
      return null;
    }
    return inlineVisualsPrompt;
  }

  protected onInjected(context: PipelineContext): void {
    context.metadata.inlineVisualsInjected = true;
  }
}
