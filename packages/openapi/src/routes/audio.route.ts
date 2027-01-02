import { Hono } from 'hono';
import type { DescribeRouteOptions } from 'hono-openapi';
import { describeRoute, resolver } from 'hono-openapi';

import { MAX_VOICE_CLONE_AUDIO_BYTES } from '@/server/services/tts';
import { getAllScopePermissions } from '@/utils/rbac';

import { errorResponse, routeDoc } from '../common/openapi';
import { AudioController } from '../controllers/audio.controller';
import { requireAuth } from '../middleware/auth';
import { requireAnyPermissionWithApiKeyScope } from '../middleware/permission-check';
import { SpeechRequestSchema, VoiceCloneResponseSchema } from '../types/audio.type';
import {
  MAX_TRANSCRIPTION_UPLOAD_BYTES,
  TRANSCRIPTION_FORMATS,
  TranscriptionSchema,
} from '../types/generation.type';

type RouteResponse = NonNullable<DescribeRouteOptions['responses']>[string];

/** Synthesis errors use OpenAI's error body, so OpenAI SDKs surface the message. */
const openAIError = (description: string): RouteResponse => ({
  content: {
    'application/json': {
      schema: {
        properties: {
          error: {
            properties: {
              code: { type: ['string', 'null'] },
              message: { type: 'string' },
              param: { type: ['string', 'null'] },
              type: { type: 'string' },
            },
            required: ['message', 'type'],
            type: 'object',
          },
        },
        required: ['error'],
        type: 'object',
      },
    },
  },
  description,
});

const app = new Hono();
// The success body is the audio bytes, not JSON, which `routeDoc` (JSON-only)
// cannot express — so this route declares its responses with `describeRoute`.
// Synthesis and transcription spend model credits: members need the invoke
// permission, API keys `generation:write`. Speech shipped gated by
// `model:invoke`, so keys issued with that scope keep working there.
const requireSpeechGeneration = requireAnyPermissionWithApiKeyScope(
  getAllScopePermissions('AI_MODEL_INVOKE'),
  'generation:write',
  'You do not have permission to synthesize speech',
  { legacyApiKeyScopes: ['model:invoke'] },
);
const requireTranscriptionGeneration = requireAnyPermissionWithApiKeyScope(
  getAllScopePermissions('AI_MODEL_INVOKE'),
  'generation:write',
);

app.post(
  '/speech',
  describeRoute({
    description:
      'OpenAI-compatible text-to-speech. Point an OpenAI SDK at `/api/v1` and call `audio.speech.create`. ' +
      '`model` takes `provider/model` (for example `lobehub/speech-2.8-hd`) or a bare model id; ' +
      'the optional `provider` and `params` (emotion, pitch, volume, sampleRate) are LobeHub extensions. ' +
      'Returns the audio bytes; usage is reported in `X-LobeHub-*` headers. ' +
      'API keys need the `generation:write` scope (keys issued with `model:invoke` are also accepted). ' +
      "Synthesis errors use OpenAI's `{ error: { message, type, code, param } }` body; " +
      'authentication and permission errors use the platform `ApiError` envelope.',
    // The handler validates the body itself (to answer OpenAI-shaped errors),
    // so the schema is declared here rather than through `zValidator`.
    requestBody: {
      content: { 'application/json': { schema: resolver(SpeechRequestSchema) as never } },
      required: true,
    },
    responses: {
      200: {
        content: {
          'audio/aac': { schema: { format: 'binary', type: 'string' } },
          'audio/mpeg': { schema: { format: 'binary', type: 'string' } },
          'audio/opus': { schema: { format: 'binary', type: 'string' } },
        },
        description: 'Synthesized audio',
      },
      400: openAIError('Invalid request, unsupported format or invalid params'),
      // Raised by `requireAuth` / the permission gate before the handler runs.
      401: errorResponse(401),
      402: openAIError('Insufficient balance'),
      403: errorResponse(403),
      429: openAIError('Upstream provider rate limit'),
      500: openAIError('Text-to-speech failed, or the upstream provider failed (`upstream_error`)'),
    },
    summary: 'Create speech',
    tags: ['audio'],
  }),
  requireAuth,
  requireSpeechGeneration,
  async (c) => new AudioController().handleSpeech(c),
);

app.post(
  '/transcriptions',
  routeDoc({
    data: TranscriptionSchema,
    description:
      'OpenAI-compatible speech-to-text: upload the audio as multipart/form-data and get `{ text }` back, so an OpenAI SDK pointed at `/api/v1` can call `audio.transcriptions.create`. ' +
      `Send the clip as \`file\` (up to ${MAX_TRANSCRIPTION_UPLOAD_BYTES / 1024 / 1024} MB), or the id of an uploaded file as \`fileId\` (the key then also needs \`file:read\`). ` +
      '`provider` (default `openai`) is a LobeHub extension. Billing follows the provider configuration, like the in-app voice input. ' +
      'The transcript is always returned as JSON `{ text }`, whatever `response_format` asks of the provider.',
    envelope: false,
    errors: [400, 404, 413],
    operationId: 'audio.createTranscription',
    requestBody: {
      content: {
        'multipart/form-data': {
          schema: {
            properties: {
              file: { description: 'The audio clip.', format: 'binary', type: 'string' },
              fileId: { description: 'An uploaded audio file, instead of `file`.', type: 'string' },
              language: { description: 'ISO-639-1 language code, e.g. `en`.', type: 'string' },
              model: { description: 'Transcription model, e.g. `whisper-1`.', type: 'string' },
              prompt: { description: "Text to guide the model's style.", type: 'string' },
              provider: { description: 'Provider id; defaults to `openai`.', type: 'string' },
              response_format: { enum: [...TRANSCRIPTION_FORMATS], type: 'string' },
            },
            required: ['model'],
            type: 'object',
          },
        },
      },
      required: true,
    },
    responseExample: { text: 'Remind me to water the plants at six.' },
    summary: 'Create a transcription',
    tags: ['audio'],
  }),
  requireAuth,
  requireTranscriptionGeneration,
  async (c) => new AudioController().handleTranscription(c),
);

app.post(
  '/voices/clone',
  routeDoc({
    data: VoiceCloneResponseSchema,
    description:
      'Clone a custom voice from a reference audio sample (`multipart/form-data`). ' +
      `Upload the clean speech clip as \`file\` (up to ${MAX_VOICE_CLONE_AUDIO_BYTES / 1024 / 1024} MB) ` +
      'with `name` and optional `provider` (`minimax`, `fishaudio`, `elevenlabs`), `model`, `text`, `description`, or `voice_id`. ' +
      'Returns `{ voiceId, name, provider, model?, demoAudio? }`; pass `voiceId` as `voice` to `/api/v1/audio/speech`.',
    envelope: false,
    errors: [400, 413, 501],
    operationId: 'audio.cloneVoice',
    requestBody: {
      content: {
        'multipart/form-data': {
          schema: {
            properties: {
              description: { description: 'Optional description of the voice.', type: 'string' },
              file: {
                description: 'Reference audio clip (mp3, wav, m4a, ogg).',
                format: 'binary',
                type: 'string',
              },
              model: {
                description: 'Optional target TTS model, e.g. `speech-2.8-turbo`.',
                type: 'string',
              },
              name: { description: 'Display name for the cloned voice.', type: 'string' },
              provider: {
                description: 'TTS provider id, e.g. `minimax`, `fishaudio`, `elevenlabs`.',
                type: 'string',
              },
              text: { description: 'Optional transcript or preview text.', type: 'string' },
              voice_id: {
                description: 'Optional custom voice id (for providers that accept one).',
                type: 'string',
              },
            },
            required: ['file', 'name'],
            type: 'object',
          },
        },
      },
      required: true,
    },
    responseExample: {
      model: 'speech-2.8-turbo',
      name: 'Character Voice',
      provider: 'minimax',
      voiceId: 'lobe0_1a2b3c4d5e6f7a8b',
    },
    summary: 'Clone a voice from reference audio',
    tags: ['audio'],
  }),
  requireAuth,
  requireSpeechGeneration,
  async (c) => new AudioController().handleVoiceClone(c),
);

export default app;
