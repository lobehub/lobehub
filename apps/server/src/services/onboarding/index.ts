import { BUILTIN_AGENT_SLUGS } from '@lobechat/builtin-agents';
import { CURRENT_ONBOARDING_VERSION } from '@lobechat/const';
import { OnboardingUnderstandingRepository } from '@lobechat/database';
import type { UserAgentOnboarding, UserOnboarding } from '@lobechat/types';
import { MAX_ONBOARDING_STEPS } from '@lobechat/types';
import { and, eq } from 'drizzle-orm';

import { AgentModel } from '@/database/models/agent';
import { TopicModel } from '@/database/models/topic';
import { UserModel } from '@/database/models/user';
import { messages, threads, topics } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { notShareVisitorTopic, notShareVisitorTopicRef } from '@/database/utils/shareVisitor';
import { notTrashed } from '@/database/utils/softDelete';
import { KeyVaultsGateKeeper } from '@/server/modules/KeyVaultsEncrypt';
import { AgentService } from '@/server/services/agent';
import { UnderstandingSourceStore } from '@/server/services/understanding/sourceStore';

const AGENT_ONBOARDING_VERSION = 1;

export class OnboardingService {
  private readonly agentModel: AgentModel;
  private readonly agentService: AgentService;
  private cachedInboxAgentId?: string;
  private readonly topicModel: TopicModel;
  private readonly understandingRepository: OnboardingUnderstandingRepository;
  private readonly userId: string;
  private readonly userModel: UserModel;

  constructor(
    private readonly db: LobeChatDatabase,
    userId: string,
  ) {
    this.userId = userId;
    this.agentModel = new AgentModel(db, userId);
    this.agentService = new AgentService(db, userId);
    this.topicModel = new TopicModel(db, userId);
    this.understandingRepository = new OnboardingUnderstandingRepository(db, userId);
    this.userModel = new UserModel(db, userId);
  }

  getInboxAgentId = async (): Promise<string> => {
    if (this.cachedInboxAgentId) return this.cachedInboxAgentId;

    const inboxAgent = await this.agentModel.getBuiltinAgent(BUILTIN_AGENT_SLUGS.inbox);

    if (!inboxAgent?.id) {
      throw new Error('Inbox agent not found');
    }

    this.cachedInboxAgentId = inboxAgent.id;

    return inboxAgent.id;
  };

  private transferToInbox = async (topicId: string): Promise<void> => {
    const inboxAgentId = await this.getInboxAgentId();
    // Use the creator-scoped lookup so an `activeTopicId` pointing at an
    // agent-share visitor topic (which lives under the creator's userId with
    // a non-null `senderId`) resolves to nothing and turns the transfer into
    // a no-op. The `notShareVisitor*` predicates below keep the write guarded
    // as defense in depth even if a caller ever bypasses the lookup.
    const topic = await this.topicModel.findOwnTopicById(topicId);

    if (!topic || topic.agentId === inboxAgentId) return;

    await this.db.transaction(async (tx) => {
      const [updatedTopic] = await tx
        .update(topics)
        .set({ agentId: inboxAgentId, updatedAt: topics.updatedAt })
        .where(
          and(
            eq(topics.id, topicId),
            eq(topics.userId, this.userId),
            notTrashed(topics.isDeleted),
            notShareVisitorTopic(),
          ),
        )
        .returning({ id: topics.id });

      // The topic may have been trashed after the creator-scoped pre-read.
      // The guarded update is the transaction's serialization point: when it
      // loses that race, do not re-parent children behind the hidden topic.
      if (!updatedTopic) return;

      await tx
        .update(messages)
        .set({ agentId: inboxAgentId, updatedAt: messages.updatedAt })
        .where(
          and(
            eq(messages.topicId, topicId),
            eq(messages.userId, this.userId),
            notTrashed(messages.isDeleted),
            notShareVisitorTopicRef(messages.topicId),
          ),
        );

      await tx
        .update(threads)
        .set({ agentId: inboxAgentId, updatedAt: threads.updatedAt })
        .where(
          and(
            eq(threads.topicId, topicId),
            eq(threads.userId, this.userId),
            notTrashed(threads.isDeleted),
            notShareVisitorTopicRef(threads.topicId),
          ),
        );
    });
  };

  /** Keeps only the persisted fields; anything else in the stored JSON is dropped on the next save. */
  private ensureState = (state?: UserAgentOnboarding): UserAgentOnboarding => {
    if (!state || (state.version ?? 0) < AGENT_ONBOARDING_VERSION) {
      return { version: AGENT_ONBOARDING_VERSION };
    }

    return {
      ...(state.activeTopicId && { activeTopicId: state.activeTopicId }),
      ...(state.finishedAt && { finishedAt: state.finishedAt }),
      version: state.version,
    };
  };

  private saveState = async (state: UserAgentOnboarding) => {
    const normalizedState = this.ensureState(state);

    await this.userModel.updateUser({ agentOnboarding: normalizedState });

    return normalizedState;
  };

  private getUserState = async () => {
    return this.userModel.getUserState(KeyVaultsGateKeeper.getUserKeyVaults);
  };

  /**
   * Returns the active onboarding topic, creating it when missing. The topic carries the
   * `onboardingSession` metadata that Understanding and task recommendations attach to.
   */
  private ensureTopic = async (state: UserAgentOnboarding, agentId: string) => {
    if (state.activeTopicId) {
      const topic = await this.topicModel.findById(state.activeTopicId);

      if (topic) {
        if (!topic.metadata?.onboardingSession) {
          const now = new Date().toISOString();
          await this.topicModel.updateMetadata(topic.id, {
            onboardingSession: {
              ...(state.finishedAt && { finishedAt: state.finishedAt }),
              lastActiveAt: now,
              startedAt: now,
              version: AGENT_ONBOARDING_VERSION,
            },
          });
        }

        return topic.id;
      }
    }

    const now = new Date().toISOString();
    const topic = await this.topicModel.create({
      agentId,
      metadata: {
        onboardingSession: {
          lastActiveAt: now,
          startedAt: now,
          version: AGENT_ONBOARDING_VERSION,
        },
      },
      title: 'Onboarding',
      trigger: 'chat',
    });

    return topic.id;
  };

  getOrCreateState = async () => {
    const builtinAgent = await this.agentService.getBuiltinAgent(BUILTIN_AGENT_SLUGS.webOnboarding);

    if (!builtinAgent?.id) {
      throw new Error('Failed to initialize onboarding agent');
    }

    const userState = await this.getUserState();
    const state = this.ensureState(userState.agentOnboarding);
    const topicId = await this.ensureTopic(state, builtinAgent.id);
    const nextState =
      topicId === state.activeTopicId
        ? state
        : await this.saveState({ ...state, activeTopicId: topicId });

    return {
      agentId: builtinAgent.id,
      agentOnboarding: nextState,
      topicId,
    };
  };

  private safeTransferToInbox = async (topicId?: string): Promise<void> => {
    if (!topicId) return;

    try {
      await this.transferToInbox(topicId);
    } catch (error) {
      console.error('[OnboardingService] Failed to transfer topic to inbox:', error);
    }
  };

  finishOnboarding = async () => {
    const state = this.ensureState((await this.getUserState()).agentOnboarding);
    const inboxAgentId = await this.getInboxAgentId();

    if (state.finishedAt) {
      await this.safeTransferToInbox(state.activeTopicId);

      return {
        agentId: inboxAgentId,
        content: 'Agent onboarding already completed.',
        finishedAt: state.finishedAt,
        success: true,
        topicId: state.activeTopicId,
      };
    }

    const finishedAt = new Date().toISOString();

    await this.userModel.updateUser({
      agentOnboarding: {
        ...state,
        finishedAt,
        version: AGENT_ONBOARDING_VERSION,
      },
      onboarding: {
        currentStep: MAX_ONBOARDING_STEPS,
        finishedAt,
        version: CURRENT_ONBOARDING_VERSION,
      },
    });

    if (state.activeTopicId) {
      const topic = await this.topicModel.findById(state.activeTopicId);
      await this.topicModel.updateMetadata(state.activeTopicId, {
        onboardingSession: {
          finishedAt,
          lastActiveAt: finishedAt,
          startedAt: topic?.metadata?.onboardingSession?.startedAt ?? finishedAt,
          version: AGENT_ONBOARDING_VERSION,
        },
      });
    }

    await this.safeTransferToInbox(state.activeTopicId);

    return {
      agentId: inboxAgentId,
      content: 'Agent onboarding completed successfully.',
      finishedAt,
      success: true,
      topicId: state.activeTopicId,
    };
  };

  private cleanupUnderstandingReset = async (sessionId: string): Promise<void> => {
    try {
      await new UnderstandingSourceStore().deleteSession({ sessionId, userId: this.userId });
    } catch (error) {
      console.error('[OnboardingService] Failed to delete Understanding session data:', error);
    }
  };

  private resetUnderstandingData = async (state?: UserAgentOnboarding): Promise<void> => {
    const activeTopicId = this.ensureState(state).activeTopicId;
    if (!activeTopicId) return;

    const understandingCleanup = await this.understandingRepository.removeForReset(activeTopicId);
    if (understandingCleanup) await this.cleanupUnderstandingReset(understandingCleanup.id);
  };

  /**
   * Updates the classic onboarding cursor and invalidates generated data on a fresh run.
   *
   * Use when:
   * - Persisting normal onboarding step navigation
   * - Restarting at the welcome step or moving to a new onboarding version
   *
   * Expects:
   * - The complete classic onboarding state accepted by the user router
   *
   * Returns:
   * - The underlying user update result
   */
  updateOnboarding = async (input: UserOnboarding) => {
    const previousState = await this.getUserState();
    const isRestart = input.currentStep === 1;
    const isVersionChange = previousState.onboarding?.version !== input.version;

    if (isRestart || isVersionChange) {
      await this.resetUnderstandingData(previousState.agentOnboarding);
    }

    return this.userModel.updateUser({ onboarding: input });
  };
}
