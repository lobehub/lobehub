import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';

import { hasApiKeyScope, isFullAccessApiKey } from '@/const/apiKeyScope';
import { asrRouter } from '@/server/routers/lambda/asr';
import {
  INLINE_TTS_AUDIO_FORMATS,
  MAX_VOICE_CLONE_AUDIO_BYTES,
  resolveTTSModelRef,
  resolveVoiceCloneTarget,
  TTSProviderError,
  TTSRequestError,
  TTSService,
} from '@/server/services/tts';

import { BaseController, TRPC_CODE_TO_STATUS } from '../common/base.controller';
import { ApiException, detailsFromZodIssues } from '../common/errors';
import type { SpeechRequest } from '../types/audio.type';
import { SpeechRequestSchema, VoiceCloneFieldsSchema } from '../types/audio.type';
import {
  MAX_TRANSCRIPTION_UPLOAD_BYTES,
  TranscriptionFieldsSchema,
} from '../types/generation.type';

/**
 * A provider failure (bad key, quota, upstream outage) reaches us as a tRPC
 * INTERNAL_SERVER_ERROR without a message, its model-runtime payload
 * (`{ errorType, error }`) in `cause`. Answer a 500 `upstream_error` with the
 * provider's reason instead of an empty 500 (not a 502: the edge in front of
 * the app replaces a 502's body with its own error page).
 */
const toTranscriptionProviderError = (error: unknown): unknown => {
  if (!(error instanceof Error) || error.name !== 'TRPCError') return error;
  const cause = (error as Error & { cause?: unknown }).cause as
    { error?: { message?: unknown }; errorType?: unknown; message?: unknown } | undefined;
  if (typeof cause?.errorType !== 'string') return error;

  const reason =
    (typeof cause.error?.message === 'string' && cause.error.message) ||
    (typeof cause.message === 'string' && cause.message) ||
    cause.errorType;
  return new ApiException(
    500,
    'upstream_error',
    `Transcription provider error (${cause.errorType}): ${reason}`,
  );
};

const validationError = (message: string, path: string) =>
  new ApiException(400, 'validation_error', `Invalid request: ${path} ${message}`, [
    { message, path },
  ]);

type OpenAIErrorType =
  | 'authentication_error'
  | 'invalid_request_error'
  | 'permission_error'
  | 'rate_limit_error'
  | 'server_error'
  | 'upstream_error';

/** Usage headers are custom, so browsers only expose them when listed here. */
const USAGE_HEADERS = [
  'X-LobeHub-Audio-Format',
  'X-LobeHub-Cost',
  'X-LobeHub-Provider',
  'X-LobeHub-Usage-Characters',
  'X-LobeHub-Usage-Tokens',
];

const isInlineFormat = (format: string): format is (typeof INLINE_TTS_AUDIO_FORMATS)[number] =>
  (INLINE_TTS_AUDIO_FORMATS as readonly string[]).includes(format);

const errorTypeForStatus = (status: number): OpenAIErrorType => {
  if (status === 401) return 'authentication_error';
  if (status === 403) return 'permission_error';
  if (status === 429) return 'rate_limit_error';
  if (status >= 400 && status < 500) return 'invalid_request_error';
  return 'server_error';
};

/**
 * OpenAI-compatible text-to-speech, so external apps (desktop pets, bots) can call
 * LobeHub with an OpenAI SDK pointed at `/api/v1`.
 */
export class AudioController extends BaseController {
  /**
   * POST /api/v1/audio/speech
   * Body: SpeechRequest. Returns the audio bytes, or an OpenAI-style `{ error }` body.
   */
  async handleSpeech(c: Context): Promise<Response> {
    try {
      const parsed = SpeechRequestSchema.safeParse(await c.req.json().catch(() => undefined));
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        return this.openAIError(
          c,
          400,
          issue ? `${issue.path.join('.') || 'body'}: ${issue.message}` : 'Invalid JSON body',
          issue?.path.join('.'),
        );
      }

      const body: SpeechRequest = parsed.data;
      if (body.stream_format === 'sse') {
        return this.openAIError(c, 400, 'stream_format "sse" is not supported', 'stream_format');
      }
      if (body.response_format && !isInlineFormat(body.response_format)) {
        return this.openAIError(
          c,
          400,
          `response_format "${body.response_format}" is not supported; use one of ${INLINE_TTS_AUDIO_FORMATS.join(', ')}`,
          'response_format',
        );
      }

      const { model, provider } = resolveTTSModelRef(body.model, body.provider);
      const params = {
        ...body.params,
        ...(body.response_format && { format: body.response_format as 'mp3' | 'opus' | 'aac' }),
        ...(body.speed !== undefined && { speed: body.speed }),
        ...(body.instructions !== undefined && { instructions: body.instructions }),
      };

      const db = await this.getDatabase();
      const service = new TTSService(db, this.getUserId(c)!, this.getWorkspaceId(c));
      const result = await service.synthesize({
        input: body.input,
        model,
        params,
        provider,
        voice: typeof body.voice === 'string' ? body.voice : body.voice?.id,
      });

      const headers: Record<string, string> = {
        'Access-Control-Expose-Headers': USAGE_HEADERS.join(', '),
        'Content-Type': result.mimeType,
        'X-LobeHub-Audio-Format': result.format,
        'X-LobeHub-Provider': provider,
      };
      const { usage } = result;
      if (usage?.inputCharacters !== undefined) {
        headers['X-LobeHub-Usage-Characters'] = String(usage.inputCharacters);
      }
      if (usage?.totalTokens !== undefined) {
        headers['X-LobeHub-Usage-Tokens'] = String(usage.totalTokens);
      }
      if (usage?.cost !== undefined) headers['X-LobeHub-Cost'] = String(usage.cost);

      return new Response(result.audio, { headers, status: 200 });
    } catch (error) {
      return this.handleSpeechError(c, error);
    }
  }

  /**
   * POST /api/v1/audio/transcriptions
   * multipart/form-data: `file` (or `fileId`), `model`, optional `provider`,
   * `language`, `prompt`, `response_format`. Answers `{ text }`.
   */
  async handleTranscription(c: Context): Promise<Response> {
    try {
      const form = await c.req.parseBody().catch(() => {
        throw validationError('must be multipart/form-data', 'body');
      });
      const { file, ...rest } = form;
      const fields = TranscriptionFieldsSchema.safeParse(
        Object.fromEntries(
          Object.entries(rest).filter(([, value]) => typeof value === 'string' && value !== ''),
        ),
      );
      if (!fields.success) {
        const details = detailsFromZodIssues('body', fields.error.issues);
        throw new ApiException(
          400,
          'validation_error',
          `Invalid request: ${details[0]?.path} ${details[0]?.message}`,
          details,
        );
      }

      const upload = file instanceof File ? file : undefined;
      if (Boolean(upload) === Boolean(fields.data.fileId)) {
        throw validationError('provide exactly one of `file` or `fileId`', 'body.file');
      }
      if (upload && upload.size === 0) throw validationError('is empty', 'body.file');
      if (upload && upload.size > MAX_TRANSCRIPTION_UPLOAD_BYTES) {
        throw new ApiException(
          413,
          'payload_too_large',
          `Audio uploads are limited to ${MAX_TRANSCRIPTION_UPLOAD_BYTES / 1024 / 1024} MB; upload the file to /files and pass fileId instead`,
        );
      }

      // Transcribing a stored file reads it: a restricted key needs `file:read` too.
      // `asr.transcribe` has the same rule, but it reads the key's scopes from its
      // context, and the caller below leaves them out — passing them would also
      // re-apply the tRPC `asr` namespace rule (`model:invoke`) on top of the
      // `generation:write` scope this route already checked.
      const scopes = c.get('apiKeyScopes') as string[] | null | undefined;
      if (
        fields.data.fileId &&
        scopes !== undefined &&
        !isFullAccessApiKey(scopes) &&
        !hasApiKeyScope(scopes, 'file:read')
      ) {
        throw new HTTPException(403, {
          message: `insufficient_scope: ${c.get('authType') === 'apikey' ? 'this API key' : 'this access token'} is missing required scope 'file:read'`,
        });
      }

      const { fileId, language, model, prompt, provider, response_format } = fields.data;
      const result = await asrRouter
        .createCaller({ userId: this.getUserId(c)!, workspaceId: this.getWorkspaceId(c) })
        .transcribe({
          ...(upload
            ? {
                audioBase64: Buffer.from(await upload.arrayBuffer()).toString('base64'),
                fileName: upload.name || 'audio',
                mimeType: upload.type || undefined,
              }
            : { fileId }),
          language,
          model,
          prompt,
          ...(provider ? { provider } : {}),
          responseFormat: response_format,
        });

      return c.json({ text: result.text });
    } catch (error) {
      return this.handleError(c, toTranscriptionProviderError(error));
    }
  }

  /**
   * POST /api/v1/audio/voices/clone
   * multipart/form-data: `file`, `name`, optional `provider`, `model`, `text`, `description`, `voice_id`.
   */
  async handleVoiceClone(c: Context): Promise<Response> {
    try {
      const form = await c.req.parseBody().catch(() => {
        throw validationError('must be multipart/form-data', 'body');
      });
      const { file, ...rest } = form;
      const fields = VoiceCloneFieldsSchema.safeParse(
        Object.fromEntries(
          Object.entries(rest).filter(([, value]) => typeof value === 'string' && value !== ''),
        ),
      );
      if (!fields.success) {
        const details = detailsFromZodIssues('body', fields.error.issues);
        throw new ApiException(
          400,
          'validation_error',
          `Invalid request: ${details[0]?.path} ${details[0]?.message}`,
          details,
        );
      }

      const upload = file instanceof File ? file : undefined;
      if (!upload) throw validationError('is required', 'body.file');
      if (upload.size === 0) throw validationError('is empty', 'body.file');
      if (upload.size > MAX_VOICE_CLONE_AUDIO_BYTES) {
        throw new ApiException(
          413,
          'payload_too_large',
          `Reference audio is limited to ${MAX_VOICE_CLONE_AUDIO_BYTES / 1024 / 1024} MB`,
        );
      }

      const target = resolveVoiceCloneTarget(fields.data.provider, fields.data.model);
      const db = await this.getDatabase();
      const service = new TTSService(db, this.getUserId(c)!, this.getWorkspaceId(c));
      const result = await service.cloneVoice({
        audio: new Uint8Array(await upload.arrayBuffer()),
        description: fields.data.description,
        fileName: upload.name || 'voice-sample',
        mimeType: upload.type || undefined,
        model: target.model,
        name: fields.data.name,
        provider: target.provider,
        text: fields.data.text,
        voiceId: fields.data.voice_id,
      });

      return c.json(result, 200);
    } catch (error) {
      if (error instanceof TTSRequestError) {
        return this.handleError(
          c,
          new ApiException(
            error.reason === 'invalid_params' ? 400 : 501,
            error.reason === 'invalid_params' ? 'validation_error' : 'feature_unavailable',
            error.message,
          ),
        );
      }
      if (error instanceof TTSProviderError) {
        const status = error.errorType === 'RateLimitExceeded' ? 429 : 500;
        return this.handleError(
          c,
          new ApiException(
            status,
            status === 429 ? 'rate_limited' : 'upstream_error',
            error.message,
          ),
        );
      }
      return this.handleError(c, error);
    }
  }

  private handleSpeechError(c: Context, error: unknown): Response {
    if (error instanceof TTSRequestError) {
      return this.openAIError(c, 400, error.message, undefined, error.reason);
    }
    if (error instanceof TTSProviderError) {
      console.error('[audio/speech] provider error:', error.detail ?? error);
      if (error.errorType === 'RateLimitExceeded') {
        return this.openAIError(c, 429, error.message, undefined, error.errorType);
      }
      return this.openAIError(c, 500, error.message, undefined, error.errorType, 'upstream_error');
    }
    if (error instanceof HTTPException) return this.openAIError(c, error.status, error.message);
    if (error instanceof Error && error.name === 'TRPCError') {
      // Server-side guards (budget, workspace access) refuse with tRPC codes.
      const code = (error as Error & { code?: string }).code;
      const status =
        (code && TRPC_CODE_TO_STATUS[code]) || (code === 'PAYMENT_REQUIRED' ? 402 : 500);
      return this.openAIError(c, status, error.message, undefined, code);
    }

    console.error('[audio/speech] unexpected error:', error);
    return this.openAIError(
      c,
      500,
      error instanceof Error && error.message ? error.message : 'Text-to-speech failed',
    );
  }

  private openAIError(
    c: Context,
    status: number,
    message: string,
    param?: string,
    code?: string,
    type: OpenAIErrorType = errorTypeForStatus(status),
  ): Response {
    return c.json(
      {
        error: {
          code: code ?? null,
          message,
          param: param || null,
          type,
        },
      },
      status as any,
    );
  }
}
