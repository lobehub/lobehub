import { renderRuntimeAdditionalContextFragment } from '@lobechat/context-engine';
import type {
  HeteroBuiltinTools,
  HeteroCallerTool,
  RuntimeAdditionalContextFragment,
} from '@lobechat/types';

const LOBE_CC_TOOL_NAMES = new Set(['ask_user_question', 'lobehub_exec', 'lobehub_search']);

export interface HeteroCallerToolPlan {
  builtinTools?: HeteroBuiltinTools;
  callerTools?: HeteroCallerTool[];
  conflict?: string;
  systemPromptContext?: string;
  turnContext?: string;
}

const render = (fragments: RuntimeAdditionalContextFragment[]) =>
  fragments.map(renderRuntimeAdditionalContextFragment).join('\n\n') || undefined;

export const planHeteroCallerTools = (input: {
  appendsSystemPrompt: boolean;
  builtinTools?: HeteroBuiltinTools;
  callerContexts?: RuntimeAdditionalContextFragment[];
  callerTools?: HeteroCallerTool[];
}): HeteroCallerToolPlan => {
  const callerTools = input.callerTools?.length ? input.callerTools : undefined;
  const builtinTools = input.builtinTools ?? (callerTools ? 'none' : undefined);
  const contexts = input.callerContexts ?? [];
  const stable = contexts.filter((fragment) => fragment.placement === 'stable_prefix');
  const tail = contexts.filter((fragment) => fragment.placement !== 'stable_prefix');
  const seen = new Set<string>();
  const duplicated = new Set<string>();
  for (const { name } of callerTools ?? []) (seen.has(name) ? duplicated : seen).add(name);
  const shadowed =
    builtinTools === 'none'
      ? []
      : (callerTools ?? []).filter((tool) => LOBE_CC_TOOL_NAMES.has(tool.name)).map((t) => t.name);

  return {
    ...(builtinTools && { builtinTools }),
    ...(callerTools && { callerTools }),
    ...(shadowed.length > 0 && {
      conflict: `Caller tools cannot use names LobeHub mounts next to them: ${shadowed.join(', ')}`,
    }),
    ...(duplicated.size > 0 && {
      conflict: `Caller tool names must be unique: ${[...duplicated].join(', ')}`,
    }),
    ...(input.appendsSystemPrompt
      ? { systemPromptContext: render(stable), turnContext: render(tail) }
      : { turnContext: render(contexts) }),
  };
};
