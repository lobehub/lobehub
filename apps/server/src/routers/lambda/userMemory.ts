import {
  AsyncTaskError,
  AsyncTaskErrorType,
  AsyncTaskStatus,
  AsyncTaskType,
  CreateUserMemoryIdentitySchema,
  MemorySourceType,
  UpdateUserMemoryIdentitySchema,
  type UserMemoryExtractionMetadata,
} from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { withScopedPermission } from '@/business/server/trpc-middlewares/rbacPermission';
import { wsCompatProcedure } from '@/business/server/trpc-middlewares/workspaceAuth';
import { AsyncTaskModel, initUserMemoryExtractionMetadata } from '@/database/models/asyncTask';
import { TopicModel } from '@/database/models/topic';
import {
  UserMemoryActivityModel,
  UserMemoryContextModel,
  UserMemoryContextStoryModel,
  UserMemoryIdentityModel,
  UserMemoryModel,
  UserMemoryPreferenceModel,
} from '@/database/models/userMemory';
import {
  UserPersonaModel,
  UserPersonaVersionNotFoundError,
  UserPersonaVersionSnapshotMissingError,
} from '@/database/models/userMemory/persona';
import { appEnv } from '@/envs/app';
import { router } from '@/libs/trpc/lambda';
import { serverDatabase } from '@/libs/trpc/lambda/middleware';
import { parseMemoryExtractionConfig } from '@/server/globalConfig/parseMemoryExtractionConfig';
import {
  buildWorkflowPayloadInput,
  MemoryExtractionWorkflowService,
  normalizeMemoryExtractionPayload,
} from '@/server/services/memory/userMemory/extract';
import { PersonaDocumentService } from '@/server/services/memory/userMemory/persona/document';

import { userMemoryEntityRouter } from './userMemoryEntity';

const userMemoryProcedure = wsCompatProcedure.use(serverDatabase).use(async (opts) => {
  const { ctx } = opts;
  const wsId = ctx.workspaceId ?? undefined;

  return opts.next({
    ctx: {
      activityModel: new UserMemoryActivityModel(ctx.serverDB, ctx.userId),
      asyncTaskModel: new AsyncTaskModel(ctx.serverDB, ctx.userId, wsId),
      contextModel: new UserMemoryContextModel(ctx.serverDB, ctx.userId),
      contextStoryModel: new UserMemoryContextStoryModel(ctx.serverDB, ctx.userId),
      identityModel: new UserMemoryIdentityModel(ctx.serverDB, ctx.userId),
      personaDocumentService: new PersonaDocumentService(ctx.serverDB, ctx.userId),
      personaModel: new UserPersonaModel(ctx.serverDB, ctx.userId),
      preferenceModel: new UserMemoryPreferenceModel(ctx.serverDB, ctx.userId),
      topicModel: new TopicModel(ctx.serverDB, ctx.userId, wsId),
      userMemoryModel: new UserMemoryModel(ctx.serverDB, ctx.userId),
    },
  });
});
const userMemoryWriteProcedure = userMemoryProcedure.use(withScopedPermission('message:create'));
const personalUserMemoryProcedure = userMemoryProcedure.use(async ({ ctx, next }) => {
  if (ctx.workspaceId) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'Persona is available only in personal scope',
    });
  }
  return next();
});
const personalUserMemoryWriteProcedure = personalUserMemoryProcedure.use(
  withScopedPermission('message:create'),
);

const userMemoryExtractionInputSchema = z.object({
  fromDate: z.coerce.date().optional(),
  toDate: z.coerce.date().optional(),
});

const userMemoryExtractionTaskInputSchema = z
  .object({
    taskId: z.string().uuid().optional(),
  })
  .optional();

// NOTICE(@nekomeowww): Memory extraction time scales with topic count. We estimate
// an average of ~5 minutes per topic to derive a dynamic timeout budget.
const USER_MEMORY_EXTRACTION_TIMEOUT_PER_TOPIC_MS = 5 * 60 * 1000;

const getUserMemoryExtractionTimeoutMs = (metadata: UserMemoryExtractionMetadata) => {
  const totalTopics = metadata.progress.totalTopics;

  if (!Number.isFinite(totalTopics) || !totalTopics || totalTopics <= 0) return null;

  return totalTopics * USER_MEMORY_EXTRACTION_TIMEOUT_PER_TOPIC_MS;
};

export const userMemoryRouter = router({
  // ============ Entity & Glossary Management ============
  entity: userMemoryEntityRouter,

  // ============ Identity CRUD ============
  createIdentity: userMemoryWriteProcedure
    .input(CreateUserMemoryIdentitySchema)
    .mutation(async ({ ctx, input }) => {
      return ctx.userMemoryModel.addIdentityEntry({
        base: {},
        identity: {
          description: input.description,
          episodicDate: input.episodicDate,
          relationship: input.relationship,
          role: input.role,
          tags: input.extractedLabels,
          type: input.type,
        },
      });
    }),

  // ============ Activity CRUD ============
  deleteActivity: userMemoryWriteProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      return ctx.activityModel.delete(input.id);
    }),

  /**
   * Delete the caller's persona without changing their memory entries.
   * Triggering workflow: PersonaHeader confirmation -> memoryCRUDService.deletePersona
   * -> userMemory.deletePersona -> UserPersonaModel.deletePersona.
   */
  deletePersona: personalUserMemoryWriteProcedure.mutation(async ({ ctx }) => {
    await ctx.personaModel.deletePersona();
    return { success: true };
  }),

  deleteAll: userMemoryWriteProcedure.mutation(async ({ ctx }) => {
    await ctx.userMemoryModel.deleteAll();
    await ctx.personaModel.deletePersona();

    // Reset all topics' userMemoryExtractStatus so they can be re-extracted
    // after memories are purged. Without this, isTopicExtracted() skips them
    // forever because the status remains 'completed' even though the memories
    // no longer exist. Fixes #18498
    await ctx.topicModel.resetMemoryExtractStatus();

    return { success: true };
  }),

  // ============ Context CRUD ============
  deleteContext: userMemoryWriteProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      return ctx.contextModel.delete(input.id);
    }),

  deleteIdentity: userMemoryWriteProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      return ctx.userMemoryModel.removeIdentityEntry(input.id);
    }),

  // ============ Preference CRUD ============
  deletePreference: userMemoryWriteProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      return ctx.preferenceModel.delete(input.id);
    }),

  getActivities: userMemoryProcedure.query(async ({ ctx }) => {
    return ctx.userMemoryModel.searchActivities({});
  }),

  getContexts: userMemoryProcedure.query(async ({ ctx }) => {
    return ctx.userMemoryModel.searchContexts({});
  }),

  /** Consolidated contexts as story cards, plus how many legacy contexts are left over. */
  getContextStories: userMemoryProcedure.query(async ({ ctx }) => {
    return ctx.contextStoryModel.listStories();
  }),

  /** One consolidated context with its dossiers and evidence; null when it is not a story. */
  getContextStory: userMemoryProcedure
    .input(z.object({ id: z.string() }))
    .query(async ({ ctx, input }) => {
      return ctx.contextStoryModel.getStory(input.id);
    }),

  getIdentities: userMemoryProcedure.query(async ({ ctx }) => {
    return ctx.userMemoryModel.getAllIdentities();
  }),

  getMemoryExtractionTask: userMemoryProcedure
    .input(userMemoryExtractionTaskInputSchema)
    .query(async ({ ctx, input }) => {
      const task = input?.taskId
        ? await ctx.asyncTaskModel.findById(input.taskId)
        : await ctx.asyncTaskModel.findActiveByType(
            AsyncTaskType.UserMemoryExtractionWithChatTopic,
          );

      if (!task || task.userId !== ctx.userId) return null;

      const metadata = initUserMemoryExtractionMetadata(
        task.metadata as UserMemoryExtractionMetadata | undefined,
      );

      const timeoutMs = getUserMemoryExtractionTimeoutMs(metadata);
      const taskCreatedAt = task.createdAt ? new Date(task.createdAt).getTime() : Number.NaN;
      const isActiveTask =
        task.status === AsyncTaskStatus.Pending || task.status === AsyncTaskStatus.Processing;

      if (
        isActiveTask &&
        timeoutMs !== null &&
        Number.isFinite(taskCreatedAt) &&
        Date.now() - taskCreatedAt > timeoutMs
      ) {
        const timeoutMinutes = Math.ceil(timeoutMs / (60 * 1000));
        const timeoutError = new AsyncTaskError(
          AsyncTaskErrorType.Timeout,
          `User memory extraction timed out after ${timeoutMinutes} minutes for ${metadata.progress.totalTopics} topics (estimated at 5 minutes per topic). Please retry.`,
        );

        await ctx.asyncTaskModel.update(task.id, {
          error: timeoutError,
          status: AsyncTaskStatus.Error,
        });

        return {
          error: timeoutError,
          id: task.id,
          metadata,
          status: AsyncTaskStatus.Error,
        };
      }

      return {
        error: task.error,
        id: task.id,
        metadata,
        status: task.status as AsyncTaskStatus,
      };
    }),

  // ============ Persona ============
  getPersona: userMemoryProcedure.query(async ({ ctx }) => {
    const latest = !ctx.workspaceId
      ? ((await ctx.personaDocumentService.ensureBackingDocument())?.persona ??
        (await ctx.personaModel.getLatestPersonaDocument()))
      : await ctx.personaModel.getLatestPersonaDocument();

    if (!latest) return null;

    return {
      content: latest.persona ?? '',
      documentId: latest.documentId ?? null,
      summary: latest.tagline ?? '',
    };
  }),

  listPersonaVersions: personalUserMemoryProcedure.query(async ({ ctx }) => {
    return ctx.personaDocumentService.listVersions();
  }),

  getPreferences: userMemoryProcedure.query(async ({ ctx }) => {
    return ctx.userMemoryModel.searchPreferences({});
  }),

  requestMemoryFromChatTopic: userMemoryWriteProcedure
    .input(userMemoryExtractionInputSchema)
    .mutation(async ({ ctx, input }) => {
      if (input.fromDate && input.toDate && input.fromDate > input.toDate) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: '`fromDate` cannot be later than `toDate`',
        });
      }

      const existingTask = await ctx.asyncTaskModel.findActiveByType(
        AsyncTaskType.UserMemoryExtractionWithChatTopic,
      );
      if (existingTask) {
        return {
          deduped: true,
          id: existingTask.id,
          metadata: existingTask.metadata as UserMemoryExtractionMetadata,
          status: existingTask.status as AsyncTaskStatus,
        };
      }

      const totalTopics = await ctx.topicModel.countTopicsForMemoryExtractor({
        endDate: input.toDate,
        ignoreExtracted: false,
        startDate: input.fromDate,
      });
      const metadata = initUserMemoryExtractionMetadata({
        progress: {
          completedTopics: 0,
          totalTopics,
        },
        range: {
          from: input.fromDate?.toISOString(),
          to: input.toDate?.toISOString(),
        },
        source: 'chat_topic',
      });

      const initialStatus = totalTopics === 0 ? AsyncTaskStatus.Success : AsyncTaskStatus.Pending;
      const taskId = await ctx.asyncTaskModel.create({
        metadata,
        status: initialStatus,
        type: AsyncTaskType.UserMemoryExtractionWithChatTopic,
      });

      if (totalTopics === 0) {
        return {
          deduped: false,
          id: taskId,
          metadata: metadata as UserMemoryExtractionMetadata,
          status: initialStatus as AsyncTaskStatus,
        };
      }

      const { webhook, upstashWorkflowExtraHeaders } = parseMemoryExtractionConfig();
      const baseUrl = webhook.baseUrl || appEnv.INTERNAL_APP_URL || appEnv.APP_URL;

      try {
        const { workflowRunId } = await MemoryExtractionWorkflowService.triggerProcessUsers(
          buildWorkflowPayloadInput(
            normalizeMemoryExtractionPayload({
              asyncTaskId: taskId,
              baseUrl,
              forceAll: false,
              forceTopics: false,
              fromDate: input.fromDate,
              mode: 'workflow',
              sources: [MemorySourceType.ChatTopic],
              toDate: input.toDate,
              userIds: [ctx.userId],
              userInitiated: true,
            }),
          ),
          { extraHeaders: upstashWorkflowExtraHeaders },
        );

        await ctx.asyncTaskModel.update(taskId, {
          metadata: {
            ...metadata,
            control: {
              upstash: {
                workflowRunIds: workflowRunId ? [workflowRunId] : [],
              },
            },
          } as UserMemoryExtractionMetadata,
        });
      } catch (error) {
        await ctx.asyncTaskModel.update(taskId, {
          error: new AsyncTaskError(
            AsyncTaskErrorType.TaskTriggerError,
            'Failed to schedule memory extraction workflow',
          ),
          status: AsyncTaskStatus.Error,
        });
        throw new TRPCError({
          cause: error,
          code: 'INTERNAL_SERVER_ERROR',
          message: 'Failed to trigger user memory extraction',
        });
      }

      return {
        deduped: false,
        id: taskId,
        metadata: metadata as UserMemoryExtractionMetadata,
        status: AsyncTaskStatus.Pending,
      };
    }),

  restorePersonaVersion: personalUserMemoryWriteProcedure
    .input(z.object({ historyId: z.string().trim().min(1).max(255) }).strict())
    .mutation(async ({ ctx, input }) => {
      try {
        const { document } = await ctx.personaDocumentService.restoreVersion(input.historyId);
        return { historyId: input.historyId, personaVersion: document.version };
      } catch (error) {
        if (error instanceof UserPersonaVersionNotFoundError) {
          throw new TRPCError({ code: 'NOT_FOUND', message: 'Persona version was not found' });
        }
        if (error instanceof UserPersonaVersionSnapshotMissingError) {
          throw new TRPCError({
            code: 'PRECONDITION_FAILED',
            message: 'Persona version snapshot is unavailable',
          });
        }
        throw error;
      }
    }),

  updateActivity: userMemoryWriteProcedure
    .input(
      z.object({
        data: z.object({
          narrative: z.string().optional(),
          notes: z.string().optional(),
          status: z.string().optional(),
        }),
        id: z.string(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      return ctx.activityModel.update(input.id, input.data);
    }),

  updateContext: userMemoryWriteProcedure
    .input(
      z.object({
        data: z.object({
          currentStatus: z.string().optional(),
          description: z.string().optional(),
          title: z.string().optional(),
        }),
        id: z.string(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      return ctx.contextModel.update(input.id, input.data);
    }),

  updateIdentity: userMemoryWriteProcedure
    .input(
      z.object({
        data: UpdateUserMemoryIdentitySchema,
        id: z.string(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      return ctx.userMemoryModel.updateIdentityEntry({
        identity: {
          description: input.data.description,
          episodicDate: input.data.episodicDate,
          relationship: input.data.relationship,
          role: input.data.role,
          tags: input.data.extractedLabels,
          type: input.data.type,
        },
        identityId: input.id,
      });
    }),

  updatePersona: personalUserMemoryWriteProcedure
    .input(
      z
        .object({
          content: z.string().optional(),
          operationId: z.string().trim().min(1).max(255).optional(),
          summary: z.string().nullable().optional(),
        })
        .strict()
        .refine((input) => input.content !== undefined || input.summary !== undefined, {
          message: 'At least one of content or summary must be provided',
        }),
    )
    .mutation(async ({ ctx, input }) => {
      let persona = input.content;

      if (persona === undefined) {
        const existing = await ctx.personaModel.getLatestPersonaDocument();
        if (!existing) {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: 'Persona was not found. Provide content to create one.',
          });
        }
        persona = existing.persona ?? '';
      }

      const saved = await ctx.personaDocumentService.savePersona({
        editedBy: 'user',
        operationId: input.operationId,
        persona,
        saveSource: 'manual',
        ...(input.summary !== undefined ? { tagline: input.summary } : {}),
      });

      return {
        content: saved.document.persona ?? '',
        documentId: saved.backingDocumentId,
        historyId: saved.historyId ?? null,
        summary: saved.document.tagline ?? '',
        version: saved.document.version,
      };
    }),

  updatePreference: userMemoryWriteProcedure
    .input(
      z.object({
        data: z.object({
          conclusionDirectives: z.string().optional(),
          suggestions: z.string().optional(),
        }),
        id: z.string(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      return ctx.preferenceModel.update(input.id, input.data);
    }),
});

export type UserMemoryRouter = typeof userMemoryRouter;
