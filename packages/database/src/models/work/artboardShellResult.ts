import {
  parseArtboardResultLine,
  type RegisterArtboardWorkParams,
  type SkillToolResultWorkInput,
  type WorkItem,
} from '@lobechat/types';
import { parseShellCommandSegments } from '@lobechat/utils/shellCommandParsing';

import { ArtboardModel } from '../artboard';
import { registerArtboardWork } from './artboard';
import type { WorkContext } from './context';

interface ShellRecord {
  command: string;
  exitCode?: number;
  output?: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const CLI_NAMES = new Set(['lh', 'lobe', 'lobehub']);
// Agents keep the CLI in a variable of their own choosing (`$LOBEHUB_CLI`,
// `LH=${LOBEHUB_CLI:-lh}; $LH …`); any variable followed by `artboard
// create|update` is taken as the CLI.
const SHELL_VARIABLE = /^\$(?:\{[A-Za-z_]\w*|[A-Za-z_]\w*)/;

const isCli = (token: string) =>
  SHELL_VARIABLE.test(token) || CLI_NAMES.has(token.split('/').at(-1)!);

/** A create whose output lost the board id carries no `artboardId`; the caller looks it up. */
type ArtboardShellChange = Pick<RegisterArtboardWorkParams, 'changeType'> & {
  artboardId?: string;
};

const artboardCallOf = (segment: string[]) => {
  const index = segment.findIndex((token, at) => isCli(token) && segment[at + 1] === 'artboard');
  if (index < 0) return undefined;
  const [verb, target] = segment.slice(index + 2);
  if (verb === 'create') return { changeType: 'created' as const };
  if (verb === 'update' && target) return { artboardId: target, changeType: 'updated' as const };
};

// `--json` output is often cut by `| head`, so read the first artboard id by
// pattern rather than parsing the whole document.
const JSON_ARTBOARD_ID = /"id"\s*:\s*"(art_[\w-]+)"/;

const idFromJson = (output: string) => {
  try {
    const parsed: unknown = JSON.parse(output);
    const artboard = isRecord(parsed) ? parsed.artboard : undefined;
    if (isRecord(artboard) && typeof artboard.id === 'string') return artboard.id;
  } catch {
    // Cut short: fall through to the pattern.
  }
  return JSON_ARTBOARD_ID.exec(output)?.[1];
};

export const parseArtboardShellChange = (record: ShellRecord): ArtboardShellChange | null => {
  if (record.exitCode !== undefined && record.exitCode !== 0) return null;
  const call = parseShellCommandSegments(record.command)
    ?.map(artboardCallOf)
    .find((found) => !!found);
  if (!call) return null;

  const output = record.output ?? '';
  const artboardId =
    call.artboardId ?? parseArtboardResultLine(output)?.artboardId ?? idFromJson(output.trim());
  if (artboardId) return { artboardId, changeType: call.changeType };
  return call.changeType === 'created' ? { changeType: 'created' } : null;
};

/** How long after a create its board still counts as the one the command made. */
const CREATED_LOOKUP_WINDOW_MS = 10 * 60 * 1000;

const asShellRecord = (data: unknown): ShellRecord | undefined =>
  isRecord(data) && typeof data.command === 'string'
    ? {
        command: data.command,
        exitCode: typeof data.exitCode === 'number' ? data.exitCode : undefined,
        output: typeof data.output === 'string' ? data.output : undefined,
      }
    : undefined;

/** A create whose output lost the id: the board this conversation made just now. */
const newestBoardOfConversation = async (artboards: ArtboardModel, topicId?: string | null) => {
  if (!topicId) return undefined;
  // By creation, not update: a later edit of an older board must not hide the new one.
  const newest = await artboards.findNewestCreatedInTopic(topicId);
  if (!newest) return undefined;
  const age = Date.now() - newest.createdAt.getTime();
  return age <= CREATED_LOOKUP_WINDOW_MS ? newest : undefined;
};

export const registerShellArtboardResult = async (
  ctx: WorkContext,
  params: SkillToolResultWorkInput & { toolIdentifier: string },
): Promise<WorkItem | null> => {
  const record = asShellRecord(params.data);
  const parsed = record && parseArtboardShellChange(record);
  if (!parsed) return null;

  const artboards = new ArtboardModel(ctx.db, ctx.userId, ctx.workspaceId);
  const board = parsed.artboardId
    ? await artboards.findById(parsed.artboardId)
    : await newestBoardOfConversation(artboards, params.topicId);
  if (!board) return null;

  const work: RegisterArtboardWorkParams = {
    agentId: params.agentId,
    artboardId: board.id,
    changeType: parsed.changeType,
    cumulativeCost: params.cumulativeCost,
    cumulativeUsage: params.cumulativeUsage,
    description: board.description,
    messageId: params.messageId,
    projectId: board.projectId,
    rootOperationId: params.rootOperationId,
    threadId: params.threadId,
    title: board.title,
    toolCallId: params.toolCallId,
    toolIdentifier: params.toolIdentifier,
    toolName: params.toolName,
    topicId: params.topicId,
  };
  return registerArtboardWork(ctx, work);
};
