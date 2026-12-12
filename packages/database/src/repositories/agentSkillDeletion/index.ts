import { AgentModel } from '../../models/agent';
import { AgentSkillModel } from '../../models/agentSkill';
import type { LobeChatDatabase } from '../../type';

/**
 * Deleting a skill and clearing the agents' settings for it are one unit of work. Once no skill
 * with that identifier is left in the library, every agent of the library's scope drops its entry,
 * so a later install starts from the default instead of switching itself back on where it was
 * enabled before. A workspace can hold several members' copies of one market skill; while one
 * remains, the agents keep their settings.
 */
export class AgentSkillDeletionRepository {
  constructor(
    private readonly db: LobeChatDatabase,
    private readonly userId: string,
    private readonly workspaceId?: string,
  ) {}

  deleteSkill = async (id: string): Promise<{ success: boolean }> =>
    this.db.transaction(async (tx) => {
      const skills = new AgentSkillModel(tx, this.userId, this.workspaceId);
      const { identifier, success } = await skills.delete(id);
      if (identifier && !(await skills.existsInLibrary(identifier)))
        await new AgentModel(tx, this.userId, this.workspaceId).removePluginFromLibraryAgents(
          identifier,
        );
      return { success };
    });
}
