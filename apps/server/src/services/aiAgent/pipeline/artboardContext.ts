import { LobeActivatorIdentifier } from '@lobechat/builtin-tool-activator';
import { ArtboardApiName, ArtboardIdentifier } from '@lobechat/builtin-tool-artboard';
import debug from 'debug';

import type { ArtboardService } from '@/server/services/artboard';

import type { ProjectContextDeps } from './projectContext';

const log = debug('lobe-server:ai-agent-service');

const loadService = async (deps: ProjectContextDeps): Promise<ArtboardService> => {
  // Lazy-loaded on purpose: ArtboardService depends on TaskService, which
  // imports this agent pipeline (`task -> aiAgent -> pipeline -> here -> artboard`),
  // so a static import would close that cycle.
  const { ArtboardService: Service } = await import('@/server/services/artboard');
  return new Service(deps.db, deps.userId, deps.workspaceId);
};

const commentsBlock = async (service: ArtboardService, topicId: string) => {
  const notices = await service.unreadCommentNotices(topicId);
  if (!notices.length) return;
  return [
    '<artboard_comments>',
    `The user left comments on an artboard of this conversation that you have not read yet. Read them with ${ArtboardApiName.listArtboardComments} before you answer.`,
    ...notices.map(
      ({ id, threads, title }) =>
        `- ${id} "${title}": ${threads} unread comment thread${threads === 1 ? '' : 's'}`,
    ),
    '</artboard_comments>',
  ].join('\n');
};

/**
 * What `adeck` checks when a turn ends: the artboards an earlier turn left with errors. Neither
 * agent engine can hold a turn open, so the next turn starts with them instead.
 */
const checkBlock = async (service: ArtboardService, topicId: string) => {
  const notices = await service.checkNotices(topicId);
  if (!notices.length) return;
  return [
    '<artboard_check>',
    `An artboard of this conversation was left with errors, so the user cannot finalize it. Fix them with ${ArtboardApiName.updateArtboard} and run ${ArtboardApiName.checkArtboard} before you hand it over again.`,
    ...notices.flatMap(({ errors, id, title }) => [
      `- ${id} "${title}":`,
      ...errors.map((line) => `  ${line}`),
    ]),
    '</artboard_check>',
  ].join('\n');
};

/**
 * Whether the run can work on an artboard: the tool is enabled, or one activation away. A tool an
 * earlier turn activated is not enabled when the next turn starts, only activatable, so the
 * enabled set alone misses every conversation that already has a board. Activating takes the
 * activator, which a run without tools (a model without function calling) does not have. A shared
 * Agent's visitor counts only an enabled tool.
 */
export const canReachArtboardTool = ({
  enabledToolIds,
  manifestMap,
  visitor,
}: {
  enabledToolIds: string[] | undefined;
  manifestMap: Record<string, unknown>;
  visitor: boolean;
}) =>
  !!enabledToolIds?.includes(ArtboardIdentifier) ||
  (!visitor &&
    ArtboardIdentifier in manifestMap &&
    !!enabledToolIds?.includes(LobeActivatorIdentifier));

export const buildArtboardContextPrompt = async (
  deps: ProjectContextDeps,
  topicId: string | undefined,
): Promise<string | undefined> => {
  if (!topicId) return;

  const read = async (part: typeof commentsBlock, what: string) => {
    try {
      return await part(await loadService(deps), topicId);
    } catch (error) {
      log('execAgent: failed to read artboard %s for %s: %O', what, topicId, error);
    }
  };
  const blocks = await Promise.all([read(commentsBlock, 'comments'), read(checkBlock, 'check')]);
  const prompt = blocks.filter(Boolean).join('\n\n');
  return prompt || undefined;
};
