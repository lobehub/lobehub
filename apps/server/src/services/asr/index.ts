import { DEFAULT_SYSTEM_AGENT_CONFIG } from '@lobechat/const';
import type { SystemAgentItem, UserSystemAgentConfig } from '@lobechat/types';
import { RequestTrigger } from '@lobechat/types';
import { TRPCError } from '@trpc/server';

import { FileModel } from '@/database/models/file';
import { UserModel } from '@/database/models/user';
import type { LobeChatDatabase } from '@/database/type';
import { appEnv } from '@/envs/app';
import { parseSystemAgent } from '@/server/globalConfig/parseSystemAgent';
import { initModelRuntimeFromDB } from '@/server/modules/ModelRuntime';
import { FileService } from '@/server/services/file';

/** Audio ready to hand to a speech-to-text model. */
export interface AsrAudio {
  bytes: Uint8Array;
  fileName: string;
  mimeType?: string;
}

/** The stored file row fields a transcription reads. */
export interface AsrStoredFile {
  fileType: string;
  name: string;
  url: string;
}

/**
 * Extensions by audio MIME type. Speech-to-text APIs such as OpenAI's detect the format from the
 * file name, so a recording stored without one (a mobile upload named `voice`) gets it here.
 */
const AUDIO_EXTENSIONS: Record<string, string> = {
  'audio/aac': 'm4a',
  'audio/flac': 'flac',
  'audio/m4a': 'm4a',
  'audio/mp3': 'mp3',
  'audio/mp4': 'm4a',
  'audio/mpeg': 'mp3',
  'audio/ogg': 'ogg',
  'audio/wav': 'wav',
  'audio/wave': 'wav',
  'audio/webm': 'webm',
  'audio/x-m4a': 'm4a',
  'audio/x-wav': 'wav',
};
const KNOWN_EXTENSIONS = new Set([
  ...Object.values(AUDIO_EXTENSIONS),
  'mpeg',
  'mpga',
  'oga',
  'opus',
]);

/** The file name with the extension its MIME type implies, when it has no known one. */
export const audioFileName = (fileName: string, mimeType?: string) => {
  const extension = fileName.includes('.') ? fileName.split('.').pop()!.toLowerCase() : '';
  if (KNOWN_EXTENSIONS.has(extension)) return fileName;
  const implied = mimeType && AUDIO_EXTENSIONS[mimeType.toLowerCase().split(';')[0].trim()];
  return implied ? `${fileName}.${implied}` : fileName;
};

/** Whether a stored MIME type is audio, whatever its case. */
export const isAudioMimeType = (mimeType: string | null | undefined) =>
  !!mimeType && mimeType.toLowerCase().startsWith('audio/');

export interface AsrTranscribeParams {
  /** ISO-639-1 language code (e.g. `en`, `zh`). */
  language?: string;
  model: string;
  /** Optional text to guide the model's style. */
  prompt?: string;
  provider: string;
  responseFormat?: 'json' | 'srt' | 'text' | 'verbose_json' | 'vtt';
}

/**
 * Speech-to-text as a person: reads their stored audio and transcribes it with their provider
 * credentials (database config, else server env keys), in their workspace when one is given.
 * The `asr.transcribe` procedure and server-side callers (a Channel voice message) share it.
 */
export class AsrService {
  constructor(
    private readonly db: LobeChatDatabase,
    private readonly userId: string,
    private readonly workspaceId?: string,
  ) {}

  /**
   * The person's speech-to-text model: their `systemAgent.asr` setting, else the deployment's
   * `SYSTEM_AGENT=asr=…`, else the built-in default, field by field as the web client merges them.
   */
  resolveModel = async (): Promise<{ model: string; provider: string }> => {
    const settings = await new UserModel(this.db, this.userId).getUserSettings();
    const own: Partial<SystemAgentItem> | undefined = (
      settings?.systemAgent as Partial<UserSystemAgentConfig> | undefined
    )?.asr;
    const deployment = parseSystemAgent(appEnv.SYSTEM_AGENT).asr;
    const defaults = DEFAULT_SYSTEM_AGENT_CONFIG.asr;
    return {
      model: own?.model || deployment?.model || defaults.model,
      provider: own?.provider || deployment?.provider || defaults.provider,
    };
  };

  /**
   * A stored file's bytes, name and MIME type. Ownership is enforced by the user- and
   * workspace-scoped `FileModel`, so another person's file reads as missing.
   */
  readStoredAudio = async (fileId: string): Promise<AsrAudio> => {
    const fileItem = await new FileModel(this.db, this.userId, this.workspaceId).findById(fileId);
    if (!fileItem) {
      throw new TRPCError({ code: 'NOT_FOUND', message: `File "${fileId}" not found.` });
    }

    return this.readFileAudio(fileItem, fileId);
  };

  /**
   * The bytes of a file row the caller already authorized (e.g. a Channel attachment the
   * repository accepts), with its name and MIME type.
   */
  readFileAudio = async (fileItem: AsrStoredFile, fileId: string): Promise<AsrAudio> => {
    const fileService = new FileService(this.db, this.userId, this.workspaceId);
    let bytes: Uint8Array;
    try {
      bytes = await fileService.getFileByteArray(fileItem.url);
    } catch (error) {
      if ((error as { Code?: string }).Code === 'NoSuchKey') {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: `File "${fileId}" is no longer available in storage.`,
        });
      }
      throw error;
    }

    return { bytes, fileName: fileItem.name, mimeType: fileItem.fileType };
  };

  /** Transcribes the audio; throws `NOT_IMPLEMENTED` when the provider has no ASR. */
  transcribe = async (
    { bytes, fileName: storedName, mimeType }: AsrAudio,
    params: AsrTranscribeParams,
  ): Promise<{ text: string }> => {
    const fileName = audioFileName(storedName, mimeType);
    const runtime = await initModelRuntimeFromDB(
      this.db,
      this.userId,
      params.provider,
      this.workspaceId,
    );

    // `Uint8Array` is a valid BlobPart at runtime; the cast sidesteps the
    // `Uint8Array<ArrayBufferLike>` vs BlobPart generic mismatch in lib.dom.
    const file = new File([bytes as BlobPart], fileName, {
      type: mimeType || 'application/octet-stream',
    });

    const result = await runtime.transcribe(
      {
        file,
        fileName,
        language: params.language,
        model: params.model,
        prompt: params.prompt,
        responseFormat: params.responseFormat,
      },
      { metadata: { trigger: RequestTrigger.Asr }, user: this.userId },
    );

    if (!result) {
      throw new TRPCError({
        code: 'NOT_IMPLEMENTED',
        message: `Provider "${params.provider}" does not support ASR.`,
      });
    }

    return result;
  };
}
