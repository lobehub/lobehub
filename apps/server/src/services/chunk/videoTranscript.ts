import { RequestTrigger, type UserSystemAgentConfig } from '@lobechat/types';
import { isTranscriptVideo } from '@lobechat/utils/isChunkingUnsupported';
import { z } from 'zod';

import { UserModel } from '@/database/models/user';
import type { LobeChatDatabase } from '@/database/type';
import { normalizeWorkspaceId } from '@/database/utils/workspace';
import { appEnv } from '@/envs/app';
import { parseSystemAgent } from '@/server/globalConfig/parseSystemAgent';
import { initModelRuntimeFromDB } from '@/server/modules/ModelRuntime';

const segmentsSchema = z
  .array(
    z.object({
      end: z.number().positive().max(359_999),
      start: z.number().nonnegative(),
      text: z.string().trim().min(1).max(4000),
    }),
  )
  .min(1)
  .max(50_000);

const timestamp = (seconds: number) =>
  [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map((n) => String(n).padStart(2, '0'))
    .join(':');

export const buildTranscript = (input: unknown) => {
  const parsed = segmentsSchema.safeParse(input);
  if (!parsed.success)
    throw new Error('No usable timestamps. Select an ASR model that returns timed segments.');

  // Join short consecutive utterances. Some providers overlap neighboring segments.
  const ranges: z.infer<typeof segmentsSchema> = [];
  let previousStart = -1;
  for (const { end, start, text } of parsed.data) {
    if (start < previousStart || end <= start) throw new Error('Invalid video timestamps.');
    previousStart = start;
    const last = ranges.at(-1);
    if (
      last &&
      start - last.end <= 2 &&
      end - last.start <= 30 &&
      last.text.length + text.length < 400
    ) {
      last.end = Math.max(last.end, end);
      last.text += ' ' + text;
    } else {
      ranges.push({ end, start, text });
    }
  }

  // Preserve precise seconds for seeking and a readable range for saved chat citations.
  const chunks = ranges.map(({ end, start, text }, index) => ({
    index,
    metadata: { endTime: end, startTime: start },
    text: `[${timestamp(Math.floor(start))}–${timestamp(Math.ceil(end))}] ${text}`,
    type: 'DocumentChunk' as const,
  }));
  return { chunks, content: chunks.map((chunk) => chunk.text).join('\n') };
};

interface TranscribeVideoParams {
  bytes: Uint8Array;
  db: LobeChatDatabase;
  fileType: string;
  signal: AbortSignal;
  userId: string;
  workspaceId?: string;
}

export const transcribeVideo = async ({
  bytes,
  db,
  fileType,
  signal,
  userId,
  workspaceId,
}: TranscribeVideoParams) => {
  signal.throwIfAborted();
  if (!isTranscriptVideo(fileType)) throw new Error('Unsupported video format.');

  // Never send a shared workspace video to a member's personal provider.
  const settings = normalizeWorkspaceId(workspaceId)
    ? undefined
    : await new UserModel(db, userId).getUserSettings();
  const personal = (settings?.systemAgent as Partial<UserSystemAgentConfig> | undefined)?.asr;
  const config =
    personal?.provider && personal.model ? personal : parseSystemAgent(appEnv.SYSTEM_AGENT).asr;
  if (!config?.model || !config.provider) {
    throw new Error('Configure an ASR model with timestamp support before indexing videos.');
  }

  // Send the original container only to the configured ASR runtime. A generic filename
  // preserves the extension without disclosing the user's filename to the provider.
  const file = new File([bytes as BlobPart], 'video.' + fileType.slice('video/'.length), {
    type: fileType,
  });
  let segments;
  try {
    const runtime = await initModelRuntimeFromDB(db, userId, config.provider, workspaceId);
    signal.throwIfAborted();
    const result = await runtime.transcribe(
      { file, model: config.model, responseFormat: 'verbose_json' },
      { metadata: { trigger: RequestTrigger.Asr }, signal, user: userId },
    );
    segments = result?.segments;
  } catch {
    signal.throwIfAborted();
    // Provider errors can contain private input. Do not persist them on the file task.
    throw new Error('Video transcription failed. Check the ASR model, file size and format.');
  }
  signal.throwIfAborted();
  return buildTranscript(segments);
};
