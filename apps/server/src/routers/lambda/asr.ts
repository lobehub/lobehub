import { hasApiKeyScope, isFullAccessApiKey } from '@lobechat/const/apiKeyScope';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import {
  requireWorkspaceRoleWhenScoped,
  wsCompatProcedure,
} from '@/business/server/trpc-middlewares/workspaceAuth';
import { router } from '@/libs/trpc/lambda';
import { serverDatabase } from '@/libs/trpc/lambda/middleware';
import { AsrService } from '@/server/services/asr';

// Transcription spends provider quota — workspace viewers (read-only, no model
// invoke permission) are gated out; personal mode passes through unrestricted.
const asrProcedure = wsCompatProcedure
  .use(serverDatabase)
  .use(requireWorkspaceRoleWhenScoped('member'));

// Inline base64 is only for short clips. The whole request must fit inside the
// platform body limit (≈4.5MB on serverless deploys) and base64 inflates bytes
// by ~4/3, so cap the decoded audio well under that — anything larger should be
// uploaded and passed as `fileId`.
const MAX_INLINE_AUDIO_BYTES = 3 * 1024 * 1024;
// base64 length ≈ ceil(bytes / 3) * 4; validating the string length lets us
// reject oversized payloads before allocating/decoding them.
const MAX_INLINE_AUDIO_BASE64_CHARS = Math.ceil(MAX_INLINE_AUDIO_BYTES / 3) * 4;

export const asrRouter = router({
  /**
   * Automatic Speech Recognition (speech-to-text).
   *
   * Accepts the audio either as an already-uploaded `fileId` (preferred — the
   * server streams the bytes from storage, nothing large travels over tRPC) or
   * inline as base64 for short clips (capped at `MAX_INLINE_AUDIO_BYTES`;
   * larger payloads are rejected with guidance to upload and pass `fileId`).
   *
   * Note on base64: tRPC here uses an `httpLink` + superjson (JSON only), which
   * has no binary representation for a `Buffer`/`Uint8Array` — a raw buffer would
   * serialize to a per-byte JSON object, far worse than base64. So inline bytes
   * stay base64; use `fileId` to avoid inlining entirely.
   *
   * Transcription is a single request/response (not streamed), so a mutation is
   * the right shape.
   */
  transcribe: asrProcedure
    .input(
      z
        .object({
          /** Base64-encoded audio bytes (short clips only). Mutually exclusive with `fileId`. */
          audioBase64: z
            .string()
            .min(1)
            .max(MAX_INLINE_AUDIO_BASE64_CHARS, {
              message: `Inline audio is limited to ${MAX_INLINE_AUDIO_BYTES / 1024 / 1024}MB. Upload the file and pass \`fileId\` instead.`,
            })
            .optional(),
          /** Already-uploaded audio file id. Mutually exclusive with `audioBase64`. */
          fileId: z.string().min(1).optional(),
          /** Original file name (base64 path); its extension helps format detection. */
          fileName: z.string().optional(),
          /** ISO-639-1 language code (e.g. `en`, `zh`). */
          language: z.string().optional(),
          /** Audio mime type (base64 path, e.g. `audio/mp4`). */
          mimeType: z.string().optional(),
          model: z.string().min(1),
          /** Optional text to guide the model's style. */
          prompt: z.string().optional(),
          provider: z.string().default('openai'),
          responseFormat: z.enum(['json', 'srt', 'text', 'verbose_json', 'vtt']).optional(),
        })
        .refine((d) => Boolean(d.fileId) !== Boolean(d.audioBase64), {
          message: 'Provide exactly one of `fileId` or `audioBase64`.',
        }),
    )
    .mutation(async ({ ctx, input }): Promise<{ text: string }> => {
      const workspaceId = ctx.workspaceId ?? undefined;

      // the `fileId` path reads a stored file's bytes — a restricted key needs
      // `file:read` on top of the namespace's `model:invoke` to use it
      if (
        input.fileId &&
        ctx.apiKeyScopes !== undefined &&
        !isFullAccessApiKey(ctx.apiKeyScopes) &&
        !hasApiKeyScope(ctx.apiKeyScopes, 'file:read')
      ) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message:
            "This API key cannot transcribe a stored file ('fileId'): missing required scope 'file:read'.",
        });
      }

      const asr = new AsrService(ctx.serverDB, ctx.userId, workspaceId);
      const audio = input.fileId
        ? await asr.readStoredAudio(input.fileId)
        : {
            bytes: new Uint8Array(Buffer.from(input.audioBase64!, 'base64')),
            fileName: input.fileName || 'audio',
            mimeType: input.mimeType,
          };

      return asr.transcribe(audio, input);
    }),
});

export type AsrRouter = typeof asrRouter;
