import type { CredsInputRequest, RequestCredsInputLinkParams } from '@lobechat/builtin-tool-creds';

import { WorkspaceMemberModel } from '@/database/models/workspaceMember';
import type { LobeChatDatabase } from '@/database/type';
import { redisService } from '@/server/services/redis';

/**
 * Who may answer a credential request: the scope the run reads its
 * credentials from. A personal request belongs to the user the run ran for;
 * a workspace request to the workspace, so any member may open it, and the
 * credential store itself refuses a member who cannot manage its credentials
 * (`workspace:update:all`, the gate on every credential write).
 */
export const canAnswerCredsInputRequest = (
  request: Pick<CredsInputRequest, 'userId' | 'workspaceId'>,
  caller: { isWorkspaceMember: boolean; userId: string },
): boolean => (request.workspaceId ? caller.isWorkspaceMember : caller.userId === request.userId);

/** What the page may know about a request: never the owner, never a value (there is none). */
export interface CredsInputRequestView {
  description?: string;
  expiresAt: number;
  fieldNames: string[];
  key: string;
  name: string;
  type: CredsInputRequest['type'];
  workspaceId: string | null;
}

export type CredsInputRequestLookup =
  | { status: 'expired' }
  | { status: 'forbidden' }
  | { request: CredsInputRequestView; status: 'pending' | 'submitted' };

const toView = (request: CredsInputRequest): CredsInputRequestView => ({
  description: request.description,
  expiresAt: request.expiresAt,
  fieldNames: request.fieldNames,
  key: request.key,
  name: request.name,
  type: request.type,
  workspaceId: request.workspaceId,
});

export class CredsInputRequestService {
  constructor(
    private readonly db: LobeChatDatabase,
    private readonly userId: string,
  ) {}

  /** Store the request behind a new secure-form link for the run's credential scope. */
  static issue(
    args: RequestCredsInputLinkParams,
    owner: { agentId?: string; userId: string; workspaceId?: string | null },
  ) {
    return redisService.credsInputRequest.issue({
      agentId: owner.agentId,
      description: args.description,
      fieldNames: args.fieldNames,
      key: args.key,
      name: args.name,
      type: args.type,
      userId: owner.userId,
      workspaceId: owner.workspaceId ?? null,
    });
  }

  async lookup(token: string): Promise<CredsInputRequestLookup> {
    const request = await redisService.credsInputRequest.read(token);
    // An expired request and an unknown token read the same: nothing to tell apart.
    if (!request || request.expiresAt <= Date.now()) return { status: 'expired' };
    if (!(await this.canAnswer(request))) return { status: 'forbidden' };

    return { request: toView(request), status: request.submittedAt ? 'submitted' : 'pending' };
  }

  /**
   * Record that the caller saved the credential through the link. The values
   * went from the page to the credential store directly; this only flips the
   * request so the link reports it was used.
   */
  async complete(token: string): Promise<CredsInputRequestLookup> {
    const found = await this.lookup(token);
    if (found.status !== 'pending') return found;

    const marked = await redisService.credsInputRequest.markSubmitted(token);
    return marked ? { ...found, status: 'submitted' } : { status: 'expired' };
  }

  private async canAnswer(request: CredsInputRequest) {
    const isWorkspaceMember = request.workspaceId
      ? !!(await new WorkspaceMemberModel(this.db, this.userId).getMember(
          request.workspaceId,
          this.userId,
        ))
      : false;
    return canAnswerCredsInputRequest(request, { isWorkspaceMember, userId: this.userId });
  }
}
