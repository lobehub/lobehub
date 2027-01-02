import type { ModelUsage } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import type { TTSAudioFormat } from 'model-bank';
import { z } from 'zod';

import {
  requireWorkspaceRoleWhenScoped,
  wsCompatProcedure,
} from '@/business/server/trpc-middlewares/workspaceAuth';
import { router } from '@/libs/trpc/lambda';
import { serverDatabase } from '@/libs/trpc/lambda/middleware';
import {
  INLINE_TTS_AUDIO_FORMATS,
  MAX_INLINE_VOICE_CLONE_AUDIO_BYTES,
  resolveTTSModelRef,
  resolveVoiceCloneTarget,
  type TTSCloneVoiceResult,
  TTSProviderError,
  TTSRequestError,
  TTSService,
} from '@/server/services/tts';

const MAX_INLINE_AUDIO_BASE64_CHARS = Math.ceil(MAX_INLINE_VOICE_CLONE_AUDIO_BYTES / 3) * 4;

const ttsParamsInput = z
  .object({
    emotion: z.string().min(1).optional(),
    format: z
      .enum(INLINE_TTS_AUDIO_FORMATS, {
        message: `params.format must be one of ${INLINE_TTS_AUDIO_FORMATS.join(', ')} for inline audio`,
      })
      .optional(),
    instructions: z.string().optional(),
    pitch: z.number().optional(),
    sampleRate: z.number().int().positive().optional(),
    speed: z.number().positive().optional(),
    volume: z.number().optional(),
  })
  .strict();

const synthesizeInput = z.object({
  input: z.string().min(1),
  model: z.string().min(1),
  /** Standard TTS params, checked against the model card when it declares them. */
  params: ttsParamsInput.optional(),
  /** Defaults to the provider of the model's built-in card, then OpenAI. */
  provider: z.string().min(1).optional(),
  /** @deprecated Use `params.speed`. */
  speed: z.number().min(0.25).max(4).optional(),
  /** Defaults to the model card's default voice. */
  voice: z.string().min(1).optional(),
});

const cloneVoiceInput = z.object({
  /** Base64-encoded reference audio clip (up to 3 MB decoded). */
  audioBase64: z
    .string()
    .min(1)
    .max(MAX_INLINE_AUDIO_BASE64_CHARS, {
      message: `Inline reference audio is limited to ${MAX_INLINE_VOICE_CLONE_AUDIO_BYTES / 1024 / 1024} MB.`,
    }),
  description: z.string().max(500).optional(),
  fileName: z.string().min(1).max(255).optional(),
  mimeType: z.string().min(1).max(100).optional(),
  /** Optional target model (e.g. `speech-2.8-turbo`, `fishaudio/s2.1-pro`). */
  model: z.string().min(1).optional(),
  /** Human-readable name for the cloned voice. */
  name: z.string().trim().min(1).max(100),
  /** Normalize reference audio loudness before cloning when supported by the provider. */
  normalizeVolume: z.boolean().optional(),
  /** Target provider (e.g. `minimax`, `fishaudio`, `elevenlabs`, `qwen`). */
  provider: z.string().min(1).optional(),
  /** Remove background noise / BGM from the reference clip when supported by the provider. */
  removeBackgroundNoise: z.boolean().optional(),
  /** Optional transcript or preview text for providers that support it. */
  text: z.string().max(1000).optional(),
  /** Optional custom voice id for providers that accept one (e.g. MiniMax). */
  voiceId: z.string().min(1).max(256).optional(),
});

const ttsProcedure = wsCompatProcedure
  .use(serverDatabase)
  .use(requireWorkspaceRoleWhenScoped('member'));

const rethrowTTSError = (error: unknown, provider?: string): never => {
  if (error instanceof TTSRequestError) {
    throw new TRPCError({
      code: error.reason === 'invalid_params' ? 'BAD_REQUEST' : 'NOT_IMPLEMENTED',
      message: error.message,
    });
  }
  if (error instanceof TTSProviderError) {
    throw new TRPCError({
      // Exposed to clients as `error.data.errorData`, so they can show the localized
      // runtime error (e.g. `modelRuntime:InvalidProviderAPIKey`) for `errorType`.
      cause: {
        data: { errorType: error.errorType, provider },
        detail: error.detail,
      },
      code: error.errorType === 'RateLimitExceeded' ? 'TOO_MANY_REQUESTS' : 'INTERNAL_SERVER_ERROR',
      message: error.message,
    });
  }
  throw error;
};

const decodeAudioBase64 = (raw: string): Uint8Array => {
  const cleaned = raw.replaceAll(/\s+/g, '');
  if (!cleaned || cleaned.length % 4 !== 0 || !/^[\d+/A-Za-z]+={0,2}$/.test(cleaned)) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: 'audioBase64 is not valid base64.',
    });
  }
  const bytes = Buffer.from(cleaned, 'base64');
  if (bytes.byteLength === 0) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: 'Reference audio is empty.',
    });
  }
  if (bytes.byteLength > MAX_INLINE_VOICE_CLONE_AUDIO_BYTES) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: `Inline reference audio is limited to ${MAX_INLINE_VOICE_CLONE_AUDIO_BYTES / 1024 / 1024} MB.`,
    });
  }
  return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
};

export const ttsRouter = router({
  cloneVoice: ttsProcedure
    .input(cloneVoiceInput)
    .mutation(async ({ ctx, input }): Promise<TTSCloneVoiceResult> => {
      const service = new TTSService(ctx.serverDB, ctx.userId, ctx.workspaceId ?? undefined);
      const target = resolveVoiceCloneTarget(input.provider, input.model);

      try {
        const audio = decodeAudioBase64(input.audioBase64);
        return await service.cloneVoice({
          audio,
          description: input.description,
          fileName: input.fileName,
          mimeType: input.mimeType,
          model: target.model,
          name: input.name,
          normalizeVolume: input.normalizeVolume,
          provider: target.provider,
          removeBackgroundNoise: input.removeBackgroundNoise,
          text: input.text,
          voiceId: input.voiceId,
        });
      } catch (error) {
        return rethrowTTSError(error, input.provider ?? target.provider);
      }
    }),

  synthesize: ttsProcedure.input(synthesizeInput).mutation(
    async ({
      ctx,
      input,
    }): Promise<{
      audioBase64: string;
      format: TTSAudioFormat;
      mimeType: string;
      usage?: ModelUsage;
    }> => {
      const service = new TTSService(ctx.serverDB, ctx.userId, ctx.workspaceId ?? undefined);

      try {
        // Without a provider, `lobehub/speech-2.8-hd` splits into provider and model, and a
        // bare id takes the provider of its built-in card (`gemini-3.8-flash-tts` → google).
        const ref = resolveTTSModelRef(input.model, input.provider);
        const result = await service.synthesize({ ...input, ...ref });

        return {
          audioBase64: Buffer.from(result.audio).toString('base64'),
          format: result.format,
          mimeType: result.mimeType,
          usage: result.usage,
        };
      } catch (error) {
        return rethrowTTSError(error, input.provider);
      }
    },
  ),
});
