import type { UIChatMessage } from '@lobechat/types';

import {
  collectDocumentReads,
  isDocumentTool,
} from '../../../processors/RevokedDocumentResultFilter';
import {
  type AgentDocumentInjectionPosition,
  collectInjectedDocumentRefs,
  currentUserMessageOf,
  listedChanges,
} from '../../../providers/AgentDocumentInjector/shared';
import {
  contextReplayFileIds,
  contextReplayMessageIds,
  contextReplaySnapshots,
} from '../../../utils/contextReplayMessages';
import {
  hasBakedContext,
  lostOnlyDeletedLibraries,
  mayHoldLibraryText,
} from '../../../utils/deletedLibraries';
import { filterMemorySources, memorySourceIds } from '../../../utils/memorySources';
import { collectNamedDocumentIds } from '../../../utils/namedDocumentIds';
import type { MessagesEngineParams } from '../types';

// Losing these changes what the next call may say, not who may read the conversation.
// A historical document read is withheld by replacing that one tool result
// (RevokedDocumentResultFilter), so a deleted knowledge-base file does not drop the history.
const withholdableSourceTypes = new Set([
  'document-read',
  'memory',
  'memory-persona',
  'unverified-memory',
  'skill',
  'tool',
]);
export const isWithholdableContextSource = (source: string) =>
  withholdableSourceTypes.has(source.split(':')[0]);

/**
 * The agent documents each injector puts into this prompt. Documents the prompt does not show
 * (past the index caps, inside a collapsed folder, at a manual position) are not its sources.
 * One that a tool returned instead is recorded as `ToolNamedDocuments`.
 */
const agentDocumentSources = (params: MessagesEngineParams, messages: UIChatMessage[]) => {
  const documents = params.agentDocuments ?? [];
  // Chat mode injects no agent document.
  const enabled = params.enableAgentMode !== false;
  const context = { currentUserMessage: currentUserMessageOf(messages) };
  const at = (...positions: AgentDocumentInjectionPosition[]) =>
    enabled
      ? collectInjectedDocumentRefs(documents, positions, context).map((ref) => `document:${ref}`)
      : [];

  // A change note names documents the index may no longer list. One that is no longer among the
  // agent's documents either has only its title in the note, and that stays.
  const known = new Set(documents.map((doc) => doc.id));
  const noted = enabled
    ? messages
        .flatMap((message) => listedChanges(params.agentDocumentChanges?.[message.id] ?? []))
        .filter((change) => known.has(change.id))
        .map((change) => `document:${change.id}`)
    : [];

  return {
    AgentDocumentChangesInjector: [...new Set(noted)],
    AgentDocumentContextInjector: at('before-first-user'),
    AgentDocumentMessageInjector: at('after-first-user', 'context-end'),
    SystemDocumentSources: at('before-system', 'system-append', 'system-replace'),
  };
};

/** Coarse dependencies deliberately include the entire visible input ancestry. */
export const prepareContextReplay = async (
  params: MessagesEngineParams,
): Promise<MessagesEngineParams> => {
  const replay = params.contextReplay;
  if (!replay) return params;
  const prior = contextReplaySnapshots(params.messages);
  const boundary =
    replay.committedSnapshot?.historyStartId ??
    prior.findLast((snapshot) => snapshot.historyStartId)?.historyStartId;
  const start = boundary
    ? params.messages.findIndex((message) => contextReplayMessageIds([message]).includes(boundary))
    : -1;
  const visibleMessages = start >= 0 ? params.messages.slice(start) : params.messages;
  const documents = agentDocumentSources(params, visibleMessages);
  const namedIds = replay.findHeldDocuments ? collectNamedDocumentIds(visibleMessages) : [];
  const heldDocuments = (namedIds.length > 0 && (await replay.findHeldDocuments?.(namedIds))) || {};
  // Only documents the prompt is built from. A run's saved tool output and the documents it just
  // created are bindings as well, and the next agent of a group, which does not hold them, would
  // judge them revoked and drop the history.
  const listedIds = new Set(params.agentDocuments?.map((doc) => doc.id));
  const toolNamedIds = new Set(
    Object.values(heldDocuments)
      .flat()
      .filter((id) => listedIds.has(id)),
  );
  const knowledge = [
    ...(params.knowledge?.fileContents ?? []).map((file) => `file:${file.fileId}`),
    ...(params.knowledge?.knowledgeBases ?? []).map((kb) => `knowledgeBase:${kb.id}`),
  ];
  const initial = params.initialContext;
  const sources: Record<string, string[]> = {
    Attachments: contextReplayFileIds(visibleMessages).map((id) => `file:${id}`),
    HistoricalDocumentReads: collectDocumentReads(visibleMessages).map(
      (read) => `document-read:${read.documentId}`,
    ),
    ...documents,
    ToolNamedDocuments: [...toolNamedIds].map((id) => `document:${id}`),
    ActiveTopicDocumentContextInjector: initial?.activeTopicDocument
      ? [
          `document:${initial.activeTopicDocument.agentDocumentId ?? initial.activeTopicDocument.documentId}`,
        ]
      : [],
    DocumentReferenceContextInjector: (params.documentReferences ?? []).map(
      (ref) => `document:${ref.documentId}`,
    ),
    TopicReferenceContextInjector: (params.topicReferences ?? []).map(
      (ref) => `topic:${ref.topicId}`,
    ),
    GoalContextSyntheticInjector: initial?.goalOverview?.goalId
      ? [`goal:${initial.goalOverview.goalId}`]
      : [],
    KnowledgeInjector: knowledge,
    UserMemoryInjector: await memorySourceIds(params.userMemory),
    SkillContextProvider: (params.skillsConfig?.enabledSkills ?? []).map(
      (skill) => `skill:${skill.identifier}`,
    ),
    ToolSystemRoleProvider: (params.toolsConfig?.manifests ?? []).map(
      (tool) => `tool:${tool.identifier}`,
    ),
    ...replay.sourceIdsByProvider,
  };
  const historical = contextReplaySnapshots(visibleMessages);
  const sourceIds = [
    ...new Set([
      ...Object.values(sources).flat(),
      ...Object.values(documents).flat(),
      ...collectDocumentReads(visibleMessages).map((read) => `document-read:${read.documentId}`),
      ...historical.flatMap((snapshot) => snapshot.sourceIds),
      ...(replay.committedSnapshot?.sourceIds ?? []),
    ]),
  ];
  const localSources = new Set(Object.values(sources).flat());
  const localTypes = new Set(['unverified-memory', 'skill', 'tool']);
  const remoteSources = sourceIds.filter((source) => !localTypes.has(source.split(':')[0]));
  const checkedRevoked = [
    ...(replay.revokedSourceIds ?? []),
    ...(replay.validateSources ? await replay.validateSources(remoteSources) : []),
  ];
  // A withheld read is replaced in its own tool result, in the scope of the agent the replay
  // check ran for (or a member whose own revocation set the host supplied). Anything else still
  // resets the history: a read that also survives inside an unsanitized compressed group (its
  // summary may restate the content), or one issued by another group member whose own access
  // this check did not judge.
  const memberScopes = new Set(
    (params.revokedDocumentReads ?? []).flatMap((reads) => (reads.agentId ? [reads.agentId] : [])),
  );
  const scopeOf = (agentId?: string) =>
    agentId && memberScopes.has(agentId) ? agentId : undefined;
  const actorScope = scopeOf(replay.actorId);
  const revokedReadsByScope = new Map<string | undefined, Set<string>>();
  for (const reads of params.revokedDocumentReads ?? []) {
    revokedReadsByScope.set(
      reads.agentId,
      new Set([
        ...reads.documentIds,
        ...(reads.agentDocumentReadIds ?? []),
        ...(reads.unverifiedIds ?? []),
      ]),
    );
  }
  const isReadWithheldByParams = (read: { agentId?: string; documentId: string }) =>
    revokedReadsByScope.get(scopeOf(read.agentId))?.has(read.documentId) ?? false;
  const actorWithheldDocs = revokedReadsByScope.get(actorScope) ?? new Set<string>();

  const compressedGroups = visibleMessages.filter((message) => message.role === 'compressedGroup');
  const compressedReads = new Set<string>();
  const unsanitizedCompressedMemberReads: { agentId?: string; documentId: string }[] = [];
  for (const group of compressedGroups) {
    const { compressedMessages, metadata, pinnedMessages } = group as {
      compressedMessages?: unknown[];
      metadata?: { withheldDocumentReads?: unknown };
      pinnedMessages?: unknown[];
    };
    const alreadyWithheld = new Set(
      Array.isArray(metadata?.withheldDocumentReads)
        ? metadata.withheldDocumentReads.filter((id): id is string => typeof id === 'string')
        : [],
    );
    const memberReads = collectDocumentReads([
      ...(compressedMessages ?? []),
      ...(pinnedMessages ?? []),
    ]);
    for (const read of memberReads) {
      if (!alreadyWithheld.has(read.documentId)) {
        compressedReads.add(`document-read:${read.documentId}`);
        unsanitizedCompressedMemberReads.push(read);
      }
    }
    for (const source of contextReplaySnapshots([group]).flatMap(
      (snapshot) => snapshot.sourceIds,
    )) {
      if (
        !source.startsWith('document-read:') ||
        !alreadyWithheld.has(source.slice('document-read:'.length))
      ) {
        compressedReads.add(source);
      }
    }
  }
  const visibleReads = collectDocumentReads(visibleMessages);
  const deniedParamReads = [
    ...visibleReads
      .filter(isReadWithheldByParams)
      .map((read) => `document-read:${read.documentId}`),
    ...unsanitizedCompressedMemberReads
      .filter(isReadWithheldByParams)
      .map((read) => `document-read:${read.documentId}`),
    ...[...actorWithheldDocs]
      .filter(
        (id) =>
          !visibleReads.some((read) => read.documentId === id && !isReadWithheldByParams(read)),
      )
      .map((id) => `document-read:${id}`),
  ];
  const denied = new Set([
    ...checkedRevoked,
    ...sourceIds.filter(
      (source) =>
        !params.userMemory?.enabled &&
        (source.startsWith('memory:') || source.startsWith('memory-persona:')),
    ),
    ...sourceIds.filter(
      (source) => localTypes.has(source.split(':')[0]) && !localSources.has(source),
    ),
    // Only the historical read: RevokedDocumentResultFilter replaces that tool result.
    // Denying it as a `document:` source too made every agent that once read a
    // since-deleted document reset its history on every later turn, because
    // `document:` is not withholdable. A bound document still in use is checked
    // through its own `document:` source by `validateSources`.
    ...deniedParamReads,
  ]);
  const replaceable = (source: string) => {
    if (compressedReads.has(source)) return false;
    const reads = visibleReads.filter((read) => `document-read:${read.documentId}` === source);
    // A read no longer visible (before the history boundary, or inside a compressed group that
    // already withheld it before summarizing) has nothing left to replace, so withholding it is
    // enough. Match the recorded reader, not its filter scope: without member sets every reader
    // shares the fallback scope, which would hide another member's read as the actor's.
    return reads.every(
      (read) =>
        isReadWithheldByParams(read) ||
        (!!replay.actorId && read.agentId === replay.actorId) ||
        (!actorScope && !read.agentId),
    );
  };
  const revoked = new Set(
    [...denied].filter(
      (source) =>
        !isWithholdableContextSource(source) ||
        (source.startsWith('document-read:') && !replaceable(source)),
    ),
  );
  if (
    replay.committedSnapshot?.invalidated ||
    replay.committedSnapshot?.sourceIds.some((source) => revoked.has(source))
  ) {
    throw new Error(
      'Context source access changed; start a new invocation instead of retrying revoked input',
    );
  }
  const latestUserIndex = visibleMessages.findLastIndex((message) => message.role === 'user');
  const latestUser = latestUserIndex >= 0 ? visibleMessages[latestUserIndex] : undefined;
  // A reset drops the history before the latest user turn but keeps that turn's own
  // assistant and tool messages. Without them every step of the run sees the same input
  // and repeats the same tool call until the repeat guard stops it. Output that depended
  // on a revoked source still goes, with every tool result of the same call.
  const answeredFromRevoked = (message: UIChatMessage) =>
    contextReplaySnapshots([message]).some(
      (snapshot) =>
        snapshot.invalidated || snapshot.sourceIds.some((source) => revoked.has(source)),
    );
  const dependsOnRevoked = (message: UIChatMessage) =>
    answeredFromRevoked(message) ||
    collectDocumentReads([message]).some(
      ({ documentId }) =>
        revoked.has(`document-read:${documentId}`) || revoked.has(`document:${documentId}`),
    );
  const currentTurn = (messages: UIChatMessage[]) => {
    const lastRevokedAnswer = messages.findLastIndex(answeredFromRevoked);
    // The binding of a deleted document cannot be looked up any more. So a document tool's result
    // that an answer from a revoked source could see goes when it names any id that is not a
    // document of the agent now. Later results stay: dropping them on every step would make the
    // run repeat its calls.
    const namesRevokedDocument = (message: UIChatMessage, index: number) =>
      collectNamedDocumentIds([message]).some(
        (id) =>
          [id, ...(heldDocuments[id] ?? [])].some((ref) => revoked.has(`document:${ref}`)) ||
          (!heldDocuments[id] &&
            !!replay.findHeldDocuments &&
            index < lastRevokedAnswer &&
            isDocumentTool(message.plugin?.identifier)),
      );
    const revokedCalls = new Set(
      messages
        .filter(
          (message, index) =>
            message.role === 'tool' &&
            (dependsOnRevoked(message) || namesRevokedDocument(message, index)),
        )
        .flatMap((message) => (message.tool_call_id ? [message.tool_call_id] : [])),
    );
    const droppedCalls = new Set<string>();
    return messages.filter((message) => {
      if (message.role === 'tool')
        return !(message.tool_call_id && droppedCalls.has(message.tool_call_id));
      const calls = (message.tools ?? []).map((tool) => tool.id);
      if (!dependsOnRevoked(message) && !calls.some((id) => revokedCalls.has(id))) return true;
      for (const id of calls) droppedCalls.add(id);
      return false;
    });
  };
  const lostAccess = revoked.size > 0 || historical.some((snapshot) => snapshot.invalidated);
  const keptByReset =
    latestUser && (replay.resetHistory || lostAccess)
      ? currentTurn(visibleMessages.slice(latestUserIndex + 1))
      : [];
  // Nobody lost the right to read a deleted library. When nothing a reset would drop can hold its
  // text, only the library itself is withheld. A reset would also drop the call that deleted it,
  // and the run would repeat that call.
  const onlyWithheld =
    revoked.size > 0 &&
    !replay.resetHistory &&
    !historical.some((snapshot) => snapshot.invalidated) &&
    !(latestUser && hasBakedContext(latestUser)) &&
    !visibleMessages.some(
      (message) =>
        message !== latestUser &&
        !keptByReset.includes(message) &&
        mayHoldLibraryText(message, replay.actorId),
    ) &&
    (await lostOnlyDeletedLibraries([...revoked], replay.findDeletedSources));
  const reset = !onlyWithheld && (replay.resetHistory || lostAccess);
  const messages = reset
    ? latestUser
      ? [
          {
            ...latestUser,
            content:
              typeof latestUser.content === 'string'
                ? latestUser.content
                    .replaceAll(
                      /<!-- SYSTEM CONTEXT \(NOT PART OF USER QUERY\) -->[\s\S]*?<!-- END SYSTEM CONTEXT -->/g,
                      '',
                    )
                    .trim()
                : latestUser.content,
          },
          ...keptByReset.map((message) => ({ ...message })),
        ]
      : []
    : visibleMessages;
  if (reset)
    replay.onHistoryReset?.({
      invalidatedSnapshots: historical.filter((snapshot) => snapshot.invalidated).length,
      keptMessages: messages.length,
      requested: !!replay.resetHistory,
      revokedSourceIds: [...revoked],
      totalMessages: params.messages.length,
    });
  if (reset)
    for (const message of messages) {
      for (const key of ['fileList', 'imageList', 'audioList', 'videoList'] as const) {
        if (message[key])
          (message as unknown as Record<string, unknown>)[key] = message[key]?.filter(
            (file) => !revoked.has(`file:${file.id}`),
          );
      }
    }
  const allowed = (source: string) => !denied.has(source);
  const allowedProviderSource = (source: string) =>
    allowed(source) &&
    !(source.startsWith('document:') && actorWithheldDocs.has(source.slice('document:'.length)));
  // Shared answers retain their provenance even when the next actor has its own private baseline.
  sources.InheritedInputSources = reset
    ? []
    : historical.flatMap((snapshot) => snapshot.sourceIds).filter(allowed);
  // Reads that failed the replay check are withheld in the actor's scope only.
  const withheldReads = checkedRevoked
    .filter((source) => source.startsWith('document-read:') && !revoked.has(source))
    .map((source) => source.slice('document-read:'.length));
  const revokedDocumentReads =
    withheldReads.length === 0
      ? params.revokedDocumentReads
      : [
          ...(params.revokedDocumentReads ?? []).map((reads) =>
            reads.agentId === actorScope
              ? { ...reads, documentIds: [...new Set([...reads.documentIds, ...withheldReads])] }
              : reads,
          ),
          ...(actorScope || params.revokedDocumentReads?.some((reads) => !reads.agentId)
            ? []
            : [{ documentIds: withheldReads }]),
        ];
  const updated: MessagesEngineParams = {
    ...params,
    revokedDocumentReads,
    userMemory: await filterMemorySources(params.userMemory, denied),
    historySummary: undefined,
    messages,
    ...(reset && {
      historySummary: undefined,
      agentDocumentChanges: undefined,
      skillChanges: undefined,
    }),
    ...(sources.ProjectContextInjector?.some((id) => !allowed(id)) && {
      projectInstructions: undefined,
    }),
    agentDocuments: params.agentDocuments?.filter(
      (doc) => !doc.id || allowedProviderSource(`document:${doc.id}`),
    ),
    documentReferences: params.documentReferences?.filter((ref) =>
      allowedProviderSource(`document:${ref.documentId}`),
    ),
    topicReferences: params.topicReferences?.filter((ref) => allowed(`topic:${ref.topicId}`)),
    knowledge: {
      fileContents: params.knowledge?.fileContents?.filter((file) =>
        allowed(`file:${file.fileId}`),
      ),
      knowledgeBases: params.knowledge?.knowledgeBases?.filter((kb) =>
        allowed(`knowledgeBase:${kb.id}`),
      ),
    },
    initialContext: {
      ...initial,
      ...(sources.ProjectContextInjector?.some((id) => !allowed(id)) && {
        projectContext: undefined,
      }),
      ...(sources.TaskManagerContextInjector?.some((id) => !allowed(id)) && {
        taskManager: undefined,
      }),
      ...(sources.ActiveTopicDocumentContextInjector.some((id) => !allowedProviderSource(id)) && {
        activeTopicDocument: undefined,
      }),
      ...(sources.GoalContextSyntheticInjector.some((id) => !allowed(id)) && {
        goalOverview: undefined,
      }),
    },
    contextReplay: {
      ...replay,
      injectableDocumentRefs: new Set(
        Object.values(documents)
          .flat()
          .filter(allowedProviderSource)
          .map((source) => source.slice('document:'.length)),
      ),
      injectedSourcesOnly: historical.every((snapshot) => snapshot.injectedSourcesOnly),
      historyStartId: reset ? latestUser?.id : boundary,
      withheldSourceIds: [...denied].filter(
        (source) => isWithholdableContextSource(source) || (onlyWithheld && revoked.has(source)),
      ),
      sourceIdsByProvider: Object.fromEntries(
        Object.entries(sources).map(([key, ids]) => [key, ids.filter(allowedProviderSource)]),
      ),
    },
  };
  return updated;
};
