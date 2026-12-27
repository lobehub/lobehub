import { formatContextSelections } from '@lobechat/prompts';
import type { ContextSelection, PageSelection } from '@lobechat/types';
import debug from 'debug';

import { BaseEveryUserContentProvider } from '../base/BaseEveryUserContentProvider';
import type { Message, ProcessorOptions } from '../types';

const log = debug('context-engine:provider:ContextSelectionsInjector');

const fromLegacyPageSelections = (
  selections: PageSelection[] | undefined,
): ContextSelection[] | undefined =>
  selections?.map((selection) => ({
    content: selection.content,
    id: selection.id,
    lineRange:
      selection.startLine === undefined
        ? undefined
        : { endLine: selection.endLine ?? selection.startLine, startLine: selection.startLine },
    pageId: selection.pageId,
    source: 'page',
    title: selection.title,
    xml: selection.xml,
  }));

export interface ContextSelectionsInjectorConfig {
  /** Whether generic contextSelections injection is enabled */
  enabled?: boolean;
  mcpAppsEnabled?: boolean;
}

/**
 * Injects generic user-attached context selections into each user message that owns them.
 *
 * A message quote identifies what the user is replying to. Keep it with that turn's
 * question, even on replay. Other attachments stay in the system context block.
 */
export class ContextSelectionsInjector extends BaseEveryUserContentProvider {
  readonly name = 'ContextSelectionsInjector';

  constructor(
    private config: ContextSelectionsInjectorConfig = {},
    options: ProcessorOptions = {},
  ) {
    super(options);
  }

  protected buildContentForMessage(message: Message, index: number) {
    if (!this.config.enabled) {
      return null;
    }

    const contextSelections =
      (message.metadata?.contextSelections as ContextSelection[] | undefined) ??
      fromLegacyPageSelections(message.metadata?.pageSelections as PageSelection[] | undefined);

    if (!contextSelections || contextSelections.length === 0) {
      return null;
    }

    const replies = contextSelections.filter((selection) => selection.source === 'message');
    const background = contextSelections.filter(
      (selection) =>
        selection.source !== 'message' &&
        (selection.source !== 'mcpApp' || this.config.mcpAppsEnabled),
    );
    if (!replies.length && !background.length) return null;

    log(
      `Building generic context selections for message at index ${index} with ${contextSelections.length} selections`,
    );

    return {
      content: formatContextSelections(background),
      contextType: 'user_context_selections',
      userContentPrefix: formatContextSelections(replies),
    };
  }
}
