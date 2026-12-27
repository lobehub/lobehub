import debug from 'debug';

import { BaseProcessor } from '../base/BaseProcessor';
import type { PipelineContext, ProcessorOptions } from '../types';

declare module '../types' {
  interface PipelineContextMetadataOverrides {
    inputTemplateProcessed?: number;
  }
}

const log = debug('context-engine:processor:InputTemplateProcessor');

export interface InputTemplateConfig {
  /** Input message template string */
  inputTemplate?: string;
}

const TEXT_PLACEHOLDER = /\{\{\s*text\s*\}\}/g;

/**
 * Substitute `{{text}}` literally.
 *
 * This used to go through `es-toolkit/compat`'s `template()`, which only had
 * `interpolate` overridden — `<% %>` evaluation and `<%- %>` escaping stayed
 * enabled. The template is user-authored text, and on the server path it now
 * reaches a process with credentials, so a template like
 * `<%- JSON.stringify(process.env) %>` would have run on the host. A plain
 * string replacement has no expressions to evaluate.
 *
 * The replacer is a function so `$&` / `$1` in the user's own text stay
 * literal instead of being read as replacement patterns.
 */
const applyTemplate = (templateText: string, text: string): string =>
  templateText.replace(TEXT_PLACEHOLDER, () => text);

/**
 * Input Template Processor
 * Responsible for applying input message templates to user messages
 */
export class InputTemplateProcessor extends BaseProcessor {
  readonly name = 'InputTemplateProcessor';

  constructor(
    private config: InputTemplateConfig,
    options: ProcessorOptions = {},
  ) {
    super(options);
  }

  protected async doProcess(context: PipelineContext): Promise<PipelineContext> {
    const clonedContext = this.cloneContext(context);

    // Skip processing if no template is configured
    if (!this.config.inputTemplate) {
      log('No input template configured, skipping processing');
      return this.markAsExecuted(clonedContext);
    }

    const templateText = this.config.inputTemplate;
    let processedCount = 0;

    log(`Applying input template: ${templateText}`);

    // Process each message
    for (let i = 0; i < clonedContext.messages.length; i++) {
      const message = clonedContext.messages[i];

      // Only apply template to what the human typed — not to a background
      // sub-agent's report, which arrives as a user message from that sub-agent
      if (message.role !== 'user' || message.metadata?.subAgentCallback) continue;

      // A multimodal message carries parts, not text: there is nowhere to put
      // the template, and stringifying the parts would corrupt them.
      const originalContent = message.content;
      if (typeof originalContent !== 'string') continue;

      const processedContent = applyTemplate(templateText, originalContent);

      if (processedContent !== originalContent) {
        clonedContext.messages[i] = {
          ...message,
          content: processedContent,
        };
        processedCount++;
        log(`Applied template to message ${message.id}`);
      }
    }

    // Update metadata
    clonedContext.metadata.inputTemplateProcessed = processedCount;

    log(`Input template processing completed, processed ${processedCount} messages`);

    return this.markAsExecuted(clonedContext);
  }
}
