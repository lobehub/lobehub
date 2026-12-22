import { buildGoalOverviewPrompt } from '@lobechat/prompts';
import type { InitialGoalOverviewContext } from '@lobechat/types';
import debug from 'debug';

import { BaseProcessor } from '../base/BaseProcessor';
import type { Message, PipelineContext, ProcessorOptions } from '../types';

const log = debug('context-engine:provider:GoalContextSyntheticInjector');

/**
 * Fixed ids: the pair sits after the last user message and stays there for every step of the run,
 * so the tool-call id is part of the prompt-cache prefix. A per-step timestamp would change it on
 * each step and miss the cache for everything after it. One pair per request, so constants are unique.
 */
const SYNTHETIC_TOOL_CALL_ID = 'synthetic-getGoalContext';
const SYNTHETIC_ASSISTANT_ID = 'synthetic-assistant-goal';
const SYNTHETIC_TOOL_ID = 'synthetic-tool-goal';

export interface GoalContextSyntheticInjectorConfig {
  enabled?: boolean;
  /**
   * Structured snapshot of the viewed goal — the injector owns rendering it
   * into the synthetic `getGoalContext` result body, so transports only ship
   * data and prompt wording stays in one place.
   */
  overview?: InitialGoalOverviewContext;
}

/**
 * Goal Context Synthetic Injector
 *
 * Injects a fake assistant(tool_call getGoalContext) + tool(result) pair after
 * the last user message, carrying the goal-page overview as environment
 * information.
 *
 * Why a tool pair rather than appending to the user message: environment state
 * the product injects is not something the user said. As a tool result it is
 * clearly machine-provided, survives user-message rendering untouched, and
 * keeps the action→feedback shape models already handle for tool output.
 */
export class GoalContextSyntheticInjector extends BaseProcessor {
  readonly name = 'GoalContextSyntheticInjector';

  constructor(
    private config: GoalContextSyntheticInjectorConfig,
    options: ProcessorOptions = {},
  ) {
    super(options);
  }

  protected async doProcess(context: PipelineContext): Promise<PipelineContext> {
    if (!this.config.enabled || !this.config.overview) {
      log('Disabled or no overview, skipping');
      return this.markAsExecuted(context);
    }

    const clonedContext = this.cloneContext(context);

    let lastUserIdx = -1;
    for (let i = clonedContext.messages.length - 1; i >= 0; i--) {
      if (clonedContext.messages[i].role === 'user') {
        lastUserIdx = i;
        break;
      }
    }

    if (lastUserIdx === -1) {
      log('No user message found, skipping');
      return this.markAsExecuted(context);
    }

    const assistantMsg: Message = {
      content: '',
      id: SYNTHETIC_ASSISTANT_ID,
      role: 'assistant',
      tool_calls: [
        {
          function: {
            arguments: '{}',
            name: 'getGoalContext',
          },
          id: SYNTHETIC_TOOL_CALL_ID,
          type: 'function',
        },
      ],
    };

    const toolMsg: Message = {
      content: buildGoalOverviewPrompt(this.config.overview),
      id: SYNTHETIC_TOOL_ID,
      role: 'tool',
      tool_call_id: SYNTHETIC_TOOL_CALL_ID,
    };

    clonedContext.messages.splice(lastUserIdx + 1, 0, assistantMsg, toolMsg);

    log('Injected synthetic getGoalContext pair after user message %d', lastUserIdx);
    return this.markAsExecuted(clonedContext);
  }
}
