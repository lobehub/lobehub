import debug from 'debug';

import { BaseEveryUserContentProvider } from '../base/BaseEveryUserContentProvider';
import type { Message, ProcessorOptions } from '../types';
import { isPromptUser } from '../utils/recordedCacheWindow';

const log = debug('context-engine:provider:SandboxChangesInjector');

/** Rendered cloud-sandbox change notes keyed by the user message each belongs to. */
export type SandboxChangesByMessage = Record<string, string>;

export interface SandboxChangesInjectorConfig {
  changes?: SandboxChangesByMessage;
  enabled?: boolean;
}

/**
 * Attaches each cloud-sandbox change note to the user message it belongs to.
 *
 * The sandbox workspace and uploaded-files blocks in message `[0]` render a
 * snapshot that stays fixed while the prompt cache is warm; these notes tell
 * the model what changed since. The host renders each note once, so it stays on
 * its own user message and replays identically on every later request.
 */
export class SandboxChangesInjector extends BaseEveryUserContentProvider {
  readonly name = 'SandboxChangesInjector';

  protected override acceptsMessage = isPromptUser;

  constructor(
    private config: SandboxChangesInjectorConfig,
    options: ProcessorOptions = {},
  ) {
    super(options);
  }

  protected buildContentForMessage(
    message: Message,
  ): { content: string; contextType: string } | null {
    if (this.config.enabled === false || !message.id) return null;

    const content = this.config.changes?.[message.id];
    if (!content) return null;

    log('Attaching sandbox changes to message %s', message.id);
    return { content, contextType: 'sandbox_changes' };
  }
}
