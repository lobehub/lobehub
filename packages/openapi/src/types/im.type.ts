import { z } from 'zod';

import type { registerAgentInterventionLiveActivity } from '@/business/server/notification/liveActivity';

import { dateTimeSchema } from './common.type';

/**
 * The IM channel: a messaging-app view of one agent conversation.
 *
 * Unlike `/responses` (token stream) this surface is asynchronous and
 * whole-message: sending only acknowledges receipt, the agent works in the
 * background, and its replies become visible to `sync` only once they are
 * complete. Clients learn about progress from three facts — new whole messages,
 * whether the agent is "typing" (a run is in flight), and how far the agent has
 * read the user's messages.
 */

const ImSendFieldsSchema = z.object({
  /**
   * The agent the user is talking to. With `groupId` it must be a member of
   * that group; the group's supervisor still runs the turn.
   */
  agentId: z.string().min(1).optional(),
  /**
   * Client-minted id for the user message (`msg_…`). Makes the send idempotent:
   * retrying with the same id returns the original receipt instead of starting
   * a second run.
   */
  clientMessageId: z
    .string()
    .regex(/^msg_[\w-]{8,64}$/, 'clientMessageId must look like msg_<8-64 url-safe chars>')
    .optional(),
  /** The message text. */
  content: z.string().trim().max(100_000),
  /** Already-uploaded files to attach to this turn. */
  fileIds: z.array(z.string().min(1)).max(10).optional(),
  /** The group chat the user is talking to; its supervisor orchestrates the members. */
  groupId: z.string().min(1).optional(),
  /** The conversation to continue; omit to start a new one for the agent or group. */
  topicId: z.string().min(1).nullish(),
});

// A union rather than .refine() so the generated spec and SDK require a target too.
export const ImSendRequestSchema = z
  .union([
    ImSendFieldsSchema.extend({ agentId: z.string().min(1) }),
    ImSendFieldsSchema.extend({ groupId: z.string().min(1) }),
  ])
  .refine((input) => input.content.length > 0 || !!input.fileIds?.length, {
    message: 'A message needs text or an attachment',
  });
export type ImSendRequest = z.infer<typeof ImSendRequestSchema>;

export const ImTopicParamSchema = z.object({
  topicId: z.string().min(1),
});
export type ImTopicParam = z.infer<typeof ImTopicParamSchema>;

/** Hard ceiling on a long-poll, comfortably below serverless request limits. */
export const IM_SYNC_MAX_WAIT_MS = 25_000;

export const ImSyncQuerySchema = z.object({
  /**
   * Opaque cursor returned by the previous `sync`; omit for the full history.
   * `<epoch micros>_<message id>` — the id breaks ties between rows written in
   * the same microsecond, which a timestamp-only cursor would skip.
   */
  cursor: z
    .string()
    .regex(/^\d+(_[\w-]{1,128})?$/, 'cursor must be the value returned by a previous sync')
    .optional(),
  /** Max messages to return when there is no cursor (latest N). */
  limit: z.coerce.number().int().min(1).max(200).optional(),
  /**
   * The `state` string from the previous response. A long-poll returns early
   * when the server's state differs (a new message, the agent started or stopped
   * typing, it read more, or the unread count moved).
   */
  state: z.string().max(200).optional(),
  /** Long-poll up to this many ms when nothing changed; 0 answers immediately. */
  waitMs: z.coerce.number().int().min(0).max(IM_SYNC_MAX_WAIT_MS).optional(),
});
export type ImSyncQuery = z.infer<typeof ImSyncQuerySchema>;

export const ImReadRequestSchema = z.object({
  /** The newest agent message the user has seen. */
  messageId: z.string().min(1),
});
export type ImReadRequest = z.infer<typeof ImReadRequestSchema>;

export interface ImMessage {
  /** The agent that wrote the message; null on user messages. */
  agentId: string | null;
  content: string;
  createdAt: string;
  /** Set when the agent's turn failed; the client shows a retry affordance. */
  error: boolean;
  files?: ImAttachment[];
  id: string;
  role: 'assistant' | 'user';
}

export interface ImAttachment {
  fileType: string;
  id: string;
  name: string;
  size: number;
  url: string;
}

export interface ImSendResult {
  /** `false` when this was an idempotent retry of an already-received message. */
  accepted: boolean;
  /** The agent run that will answer; null on an idempotent retry. */
  operationId: string | null;
  topicId: string;
  userMessage: ImMessage;
}

export interface ImSyncResult {
  /** Pass back as `cursor` to receive only what is new. */
  cursor: string;
  /** Whole messages newer than the cursor, oldest first. */
  messages: ImMessage[];
  /** The newest user message the agent has picked up (the "read" receipt). */
  readUpTo: { messageId: string; readAt: string } | null;
  /** Pass back as `state` to long-poll for a change. */
  state: string;
  /** The agent is working on a reply ("typing…"). */
  typing: boolean;
  /** Agent messages newer than the user's read cursor. */
  unread: number;
}

export const PushTokenParamSchema = z.object({
  deviceId: z.string().min(1).max(200),
});
export type PushTokenParam = z.infer<typeof PushTokenParamSchema>;

export const PushTokenRegisterRequestSchema = z.object({
  appVersion: z.string().max(64).optional(),
  /** Expo push token, `ExponentPushToken[…]`. */
  expoToken: z.string().min(1).max(512),
  locale: z.string().max(32).optional(),
  platform: z.enum(['ios', 'android']),
});
export type PushTokenRegisterRequest = z.infer<typeof PushTokenRegisterRequestSchema>;

export const PushTokenUnregisterQuerySchema = z.object({
  /** The token being retired; scopes the delete to the row this device owns. */
  expoToken: z.string().min(1).max(512).optional(),
});
export type PushTokenUnregisterQuery = z.infer<typeof PushTokenUnregisterQuerySchema>;

export const LiveActivityRegisterRequestSchema = z.object({
  /** ActivityKit's local activity id, kept for diagnostics and token rotation. */
  activityId: z.string().min(1).max(200),
  /** Durable intervention identity the activity tracks. */
  activityKey: z.string().min(1).max(200),
  apnsEnvironment: z.enum(['sandbox', 'production']),
  /** The agent run whose intervention the activity shows. */
  operationId: z.string().min(1).max(200),
  /** ActivityKit update push token. */
  pushToken: z.string().min(1).max(512),
});
export type LiveActivityRegisterRequest = z.infer<typeof LiveActivityRegisterRequestSchema>;

// ==================== Response Schemas ====================

type ShapeOf<T> = Record<keyof T, z.ZodType>;

const ImAttachmentSchema = z
  .object({
    fileType: z.string(),
    id: z.string(),
    name: z.string(),
    size: z.number().int().min(0),
    /** Absolute, fetchable URL. */
    url: z.string(),
  } satisfies ShapeOf<ImAttachment>)
  .strict();

/** One chat bubble of the IM channel — whole, never a partial stream. */
export const ImMessageSchema = z
  .object({
    /** The agent that wrote the message; null on user messages. */
    agentId: z.string().nullable(),
    content: z.string(),
    createdAt: dateTimeSchema,
    /** Set when the agent's turn failed; the client shows a retry affordance. */
    error: z.boolean(),
    /** Present only when the message carries attachments. */
    files: z.array(ImAttachmentSchema).optional(),
    id: z.string(),
    role: z.enum(['assistant', 'user']),
  } satisfies ShapeOf<ImMessage>)
  .strict()
  .meta({ id: 'ImMessage' });

export const ImSendResultSchema = z
  .object({
    /** `false` when this was an idempotent retry of an already-received message. */
    accepted: z.boolean(),
    /** The agent run that will answer; null on an idempotent retry. */
    operationId: z.string().nullable().meta({
      description:
        'The agent run that will answer (null on an idempotent retry); follow it with `GET /runs/{id}`.',
    }),
    topicId: z.string(),
    userMessage: ImMessageSchema,
  } satisfies ShapeOf<ImSendResult>)
  .strict()
  .meta({ id: 'ImSendResult' });

export const ImSyncResultSchema = z
  .object({
    /** Pass back as `cursor` to receive only what is new. */
    cursor: z.string(),
    /** Whole messages newer than the cursor, oldest first. */
    messages: z.array(ImMessageSchema),
    /** The newest user message the agent has picked up (the "read" receipt). */
    readUpTo: z.object({ messageId: z.string(), readAt: dateTimeSchema }).strict().nullable(),
    /** Pass back as `state` to long-poll for a change. */
    state: z.string(),
    /** The agent is working on a reply ("typing…"). */
    typing: z.boolean(),
    /** Agent messages newer than the user's read cursor. */
    unread: z.number().int().min(0),
  } satisfies ShapeOf<ImSyncResult>)
  .strict()
  .meta({ id: 'ImSyncResult' });

export interface ImReadResult {
  /** Agent messages still newer than the read cursor. */
  unread: number;
}

export const ImReadResultSchema = z
  .object({ unread: z.number().int().min(0) } satisfies ShapeOf<ImReadResult>)
  .strict()
  .meta({ id: 'ImReadResult' });

export interface PushTokenRegistration {
  deviceId: string;
  platform: string;
}

export const PushTokenRegistrationSchema = z
  .object({
    deviceId: z.string(),
    /** `ios` or `android`. */
    platform: z.string(),
  } satisfies ShapeOf<PushTokenRegistration>)
  .strict()
  .meta({ id: 'PushTokenRegistration' });

/** Derived, not imported: the Cloud overlay of this module only re-exports its functions. */
export type LiveActivityRegistration = Awaited<
  ReturnType<typeof registerAgentInterventionLiveActivity>
>;

export const LiveActivityRegistrationSchema = z
  .object({
    /**
     * Current state of the intervention, so a token registered late can end
     * its activity at once. `unavailable` when the deployment has no Live
     * Activity support.
     */
    interventionStatus: z.enum([
      'approved',
      'cancelled',
      'mixed',
      'pending',
      'rejected',
      'resolving',
      'resolved',
      'session_ended',
      'skipped',
      'stopped',
      'timed_out',
      'unavailable',
    ] satisfies LiveActivityRegistration['interventionStatus'][]),
    /** `true` once no part of the intervention is still waiting on the user. */
    interventionTerminal: z.boolean(),
  } satisfies ShapeOf<LiveActivityRegistration>)
  .strict()
  .meta({ id: 'LiveActivityRegistration' });
