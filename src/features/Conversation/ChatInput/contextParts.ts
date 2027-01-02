import type { TurnContext } from '@lobechat/types';

type Part = NonNullable<TurnContext['sections'][number]['children']>[number];

/** Names of the providers that write into a request. */
const partLabels = {
  ActiveTopicDocumentContextInjector: 'turn.context.part.references',
  AgentAccountContextInjector: 'turn.context.part.account',
  AgentBuilderContextInjector: 'turn.context.part.builder',
  AgentDocumentBeforeSystemInjector: 'turn.context.part.documents',
  AgentDocumentChangesInjector: 'turn.context.part.documents',
  AgentDocumentContextInjector: 'turn.context.part.documents',
  AgentDocumentMessageInjector: 'turn.context.part.documents',
  AgentDocumentSystemAppendInjector: 'turn.context.part.documents',
  AgentDocumentSystemReplaceInjector: 'turn.context.part.documents',
  AgentIdentityInjector: 'turn.context.part.identity',
  AgentManagementContextInjector: 'turn.context.part.management',
  BotPlatformContextInjector: 'turn.context.part.bot',
  ConnectorOwnershipInjector: 'turn.context.part.connectors',
  DiscordContextProvider: 'turn.context.part.discord',
  DocumentReferenceContextInjector: 'turn.context.part.references',
  EvalContextSystemInjector: 'turn.context.part.eval',
  ExpertiseContextInjector: 'turn.context.part.expertise',
  GoalContextSyntheticInjector: 'turn.context.part.goal',
  GroupAgentBuilderContextInjector: 'turn.context.part.builder',
  GroupContextInjector: 'turn.context.part.group',
  InlineVisualsProvider: 'turn.context.part.visuals',
  KnowledgeInjector: 'turn.context.part.knowledge',
  ModelInfoProvider: 'turn.context.part.model',
  PlanInjector: 'turn.context.part.plan',
  ProjectContextInjector: 'turn.context.part.project',
  ProjectInstructionsInjector: 'turn.context.part.project',
  SelectedSkillInjector: 'turn.context.part.skills',
  SelectedToolInjector: 'turn.context.part.tools',
  SkillChangesInjector: 'turn.context.part.skills',
  SkillContextProvider: 'turn.context.part.skills',
  SkillImportRouteInjector: 'turn.context.part.skills',
  SystemRoleInjector: 'turn.context.part.role',
  TodoInjector: 'turn.context.part.plan',
  ToolDiscoveryProvider: 'turn.context.part.discovery',
  ToolSystemRoleProvider: 'turn.context.part.tools',
  TopicReferenceContextInjector: 'turn.context.part.references',
  UserMemoryInjector: 'turn.context.part.memory',
  WorkspaceContextInjector: 'turn.context.part.workspace',
  conversation: 'turn.context.part.conversation',
  other: 'turn.context.other',
} as const;

/** What a provider writes is shown under a name people know. A provider without
 * one of its own, such as the settings of the run, counts as run context. */
export const partLabelKey = (id: string) =>
  Object.hasOwn(partLabels, id)
    ? partLabels[id as keyof typeof partLabels]
    : 'turn.context.part.runtime';

/** The parts of a section, largest first, one for each name: several providers
 * can write about the same thing, such as the skills and their changes. */
export const mergeParts = (parts: Part[]): Part[] => {
  const byLabel = new Map<string, Part>();
  for (const part of parts) {
    if (part.tokens <= 0) continue;
    const key = partLabelKey(part.id);
    const same = byLabel.get(key);
    byLabel.set(
      key,
      same
        ? {
            ...same,
            // Items must add up to their part, so what has none goes under "other".
            children: mergeItems(same, part),
            tokens: same.tokens + part.tokens,
          }
        : part,
    );
  }
  return [...byLabel.values()].sort((a, b) => b.tokens - a.tokens);
};

const mergeItems = (a: Part, b: Part): Part['children'] => {
  if (!a.children?.length && !b.children?.length) return undefined;
  const items = new Map<string, NonNullable<Part['children']>[number]>();
  for (const part of [a, b]) {
    const own = part.children?.length
      ? part.children
      : [{ estimated: part.estimated, id: 'other', label: 'other', tokens: part.tokens }];
    for (const item of own) {
      const same = items.get(item.id);
      items.set(item.id, same ? { ...same, tokens: same.tokens + item.tokens } : item);
    }
  }
  return [...items.values()].sort((x, y) => y.tokens - x.tokens);
};
