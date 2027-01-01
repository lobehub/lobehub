import { timingSafeEqual } from 'node:crypto';

import {
  buildMappedBusinessModelFields,
  resolveBusinessModelMapping,
} from '@lobechat/business-model-runtime';
import { ModelRuntime, type VideoGenerationUsage } from '@lobechat/model-runtime';
import {
  AsyncTaskError,
  AsyncTaskErrorType,
  AsyncTaskStatus,
  FileSource,
  type VideoGenerationAsset,
  type VideoGenerationTaskMetadata,
} from '@lobechat/types';
import debug from 'debug';
import { eq } from 'drizzle-orm';
import type { Context } from 'hono';
import type { BlankEnv } from 'hono/types';
import { type RuntimeVideoGenParams } from 'model-bank';

import { chargeAfterGenerate } from '@/business/server/video-generation/chargeAfterGenerate';
import { notifyVideoCompleted } from '@/business/server/video-generation/notifyVideoCompleted';
import { AsyncTaskModel } from '@/database/models/asyncTask';
import { GenerationModel } from '@/database/models/generation';
import { generationBatches } from '@/database/schemas';
import { getServerDB } from '@/database/server';
import { initModelRuntimeFromDB } from '@/server/modules/ModelRuntime';
import { GenerationService } from '@/server/services/generation';
import { VideoGenerationService } from '@/server/services/generation/video';
import { measureVideoOutputUsage } from '@/server/services/generation/videoOutputUsage';
import { generationProviderConfig } from '@/server/services/generation/visitor';
import { sanitizeFileName } from '@/utils/sanitizeFileName';

const log = debug('lobe-video:webhook');

/** Constant-time string comparison that handles different lengths safely */
const safeCompare = (a: string, b: string): boolean => {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
};

/**
 * Async video generation callback, one route per provider (`/video/:provider`).
 */
export const videoWebhook = async (c: Context<BlankEnv, '/video/:provider'>) => {
  const provider = c.req.param('provider');

  let body: any;
  let rawBody: string;
  try {
    rawBody = await c.req.text();
    body = JSON.parse(rawBody);
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  log('Received video webhook for provider: %s, body: %O', provider, body);

  let asyncTaskModel: AsyncTaskModel | undefined;
  let asyncTaskId: string | undefined;
  let asyncTaskUserId: string | undefined;
  let asyncTaskWorkspaceId: string | undefined;
  let asyncTaskMetadata: VideoGenerationTaskMetadata | undefined;
  let claimed = false;

  try {
    const runtime = ModelRuntime.initializeWithProvider(provider, {
      apiKey: 'webhook-placeholder',
    });
    const url = new URL(c.req.url);
    const webhookResult = await runtime.handleCreateVideoWebhook({
      body,
      headers: Object.fromEntries(c.req.raw.headers.entries()),
      model: url.searchParams.get('model') ?? undefined,
      rawBody,
      url: c.req.url,
    });

    if (!webhookResult) {
      return c.json({ error: `Provider ${provider} does not support video webhook` }, 400);
    }

    // Skip intermediate statuses (e.g. queued, running)
    if (webhookResult.status === 'pending') {
      log('Skipping intermediate status for provider: %s', provider);
      return c.json({ success: true });
    }

    log('Webhook parse result: %O', webhookResult);

    const db = await getServerDB();

    // Find asyncTask by inferenceId
    const asyncTask = await AsyncTaskModel.findByInferenceId(db, webhookResult.inferenceId);
    if (!asyncTask) {
      log('AsyncTask not found for inferenceId: %s', webhookResult.inferenceId);
      return c.json(
        { error: `AsyncTask not found for inferenceId: ${webhookResult.inferenceId}` },
        404,
      );
    }

    // Verify webhook token to prevent forged callbacks
    const token = url.searchParams.get('token');
    const metadata = asyncTask.metadata as VideoGenerationTaskMetadata | undefined;
    const expectedToken = metadata?.webhookToken;

    if (!expectedToken || !token || !safeCompare(token, expectedToken)) {
      log('Webhook token verification failed for asyncTask: %s', asyncTask.id);
      return c.json({ error: 'Unauthorized' }, 401);
    }
    log('Webhook token verified for asyncTask: %s', asyncTask.id);

    asyncTaskId = asyncTask.id;
    asyncTaskUserId = asyncTask.userId;
    asyncTaskWorkspaceId = asyncTask.workspaceId ?? undefined;
    asyncTaskMetadata = metadata;

    log(
      'Found asyncTask: %s, userId: %s, status: %s',
      asyncTask.id,
      asyncTask.userId,
      asyncTask.status,
    );

    // Idempotency: skip if already in terminal state (provider may retry callbacks)
    if (
      asyncTask.status === AsyncTaskStatus.Success ||
      asyncTask.status === AsyncTaskStatus.Error
    ) {
      log('AsyncTask %s already in terminal state: %s, skipping', asyncTask.id, asyncTask.status);
      return c.json({ success: true });
    }

    const generationModel = new GenerationModel(
      db,
      asyncTask.userId,
      asyncTask.workspaceId ?? undefined,
    );
    const config = generationProviderConfig(
      metadata?.spendOrigin,
      provider,
      asyncTask.userId,
      asyncTaskWorkspaceId,
    );
    asyncTaskModel = new AsyncTaskModel(db, asyncTask.userId, asyncTaskWorkspaceId);

    // Find generation by asyncTaskId
    const generation = await generationModel.findByAsyncTaskId(asyncTask.id);
    if (!generation) {
      log('Generation not found for asyncTaskId: %s', asyncTask.id);
      // Deletion while the provider was running: reconcile the original hold only once.
      if (metadata?.spendOrigin?.visitorShare) {
        claimed = await AsyncTaskModel.claimVideoCompletion(db, asyncTask.id);
        if (!claimed) return c.json({ success: true });
        throw new Error('Video generation no longer exists');
      }
      return c.json({ error: `Generation not found for asyncTaskId: ${asyncTask.id}` }, 404);
    }

    log('Found generation: %s', generation.id);

    // Query batch to get model info for both error and success paths
    const batch = await db.query.generationBatches.findFirst({
      where: eq(generationBatches.id, generation.generationBatchId!),
    });
    if (
      metadata?.spendOrigin?.visitorShare &&
      (batch?.provider !== provider ||
        batch.userId !== asyncTask.userId ||
        batch.workspaceId !== asyncTask.workspaceId ||
        generation.userId !== asyncTask.userId ||
        generation.workspaceId !== asyncTask.workspaceId)
    )
      return c.json({ error: 'Invalid task scope' }, 403);
    const requestedModel = batch?.model ?? '';
    // Resolve mapping so spend log metadata and pricing lookup use the billed model id,
    // not the user-facing alias nor the provider-reported internal name.
    const { resolvedModelId } =
      requestedModel && !(metadata?.spendOrigin?.visitorShare && webhookResult.status === 'error')
        ? await resolveBusinessModelMapping(provider, requestedModel)
        : { resolvedModelId: requestedModel };

    const mappedModelFields = buildMappedBusinessModelFields({
      provider,
      requestedModelId: resolvedModelId === requestedModel ? undefined : requestedModel,
      resolvedModelId,
    });

    let result:
      | {
          error: string;
          inferenceId: string;
          status: 'error';
        }
      | {
          headers?: Record<string, string>;
          inferenceId: string;
          status: 'success';
          usage?: VideoGenerationUsage;
          videoUrl: string;
        };

    if (webhookResult.status === 'completed') {
      const userRuntime = await initModelRuntimeFromDB(
        db,
        asyncTask.userId,
        provider,
        asyncTask.workspaceId ?? undefined,
        ...config,
      );
      const pollResult = await userRuntime.handlePollVideoStatus(
        webhookResult.inferenceId,
        // Match the model id the route was pinned for at creation, not the user-facing alias.
        resolvedModelId,
        metadata?.route,
      );

      if (!pollResult) {
        throw new Error(`Provider ${provider} does not support video polling`);
      }

      if (pollResult.status === 'pending') {
        log(
          'Interaction completed but generated video file is still processing: %s',
          webhookResult.inferenceId,
        );
        return c.json({ error: 'Generated video file is still processing' }, 503);
      }

      const pollHeaders = 'headers' in pollResult ? pollResult.headers : undefined;

      result =
        pollResult.status === 'failed'
          ? {
              error: pollResult.error,
              inferenceId: webhookResult.inferenceId,
              status: 'error',
            }
          : {
              headers: pollHeaders,
              inferenceId: webhookResult.inferenceId,
              status: 'success',
              usage: pollResult.usage,
              videoUrl: pollResult.videoUrl,
            };
    } else {
      result = webhookResult;
    }

    claimed = await AsyncTaskModel.claimVideoCompletion(
      db,
      asyncTask.id,
      c.req.header('webhook-id') ?? undefined,
    );
    if (!claimed) {
      log('AsyncTask %s completion already claimed, skipping duplicate webhook', asyncTask.id);
      return c.json({ success: true });
    }

    // Handle error result: refund precharge and mark task as error
    if (result.status === 'error') {
      log('Video generation failed: %s', result.error);
      await asyncTaskModel.update(asyncTask.id, {
        error: new AsyncTaskError(AsyncTaskErrorType.ServerError, result.error),
        status: AsyncTaskStatus.Error,
      });

      try {
        await chargeAfterGenerate({
          isError: true,
          metadata: {
            ...metadata?.spendOrigin,
            asyncTaskId: asyncTask.id,
            generationBatchId: generation.generationBatchId!,
            topicId: batch?.generationTopicId,
            ...mappedModelFields,
          },
          model: resolvedModelId,
          prechargeResult: metadata?.precharge as any,
          provider,
          userId: asyncTask.userId,
          workspaceId: asyncTask.workspaceId ?? undefined,
        });
      } catch (refundError) {
        console.error('[video-webhook] Failed to refund precharge on error:', refundError);
      }

      return c.json({ success: true });
    }

    // Handle success result: download video → process → upload S3 → create asset and file
    const videoService = new VideoGenerationService(
      db,
      asyncTask.userId,
      asyncTask.workspaceId ?? undefined,
    );
    const processResult = await videoService.processVideoForGeneration(result.videoUrl, {
      headers: result.headers,
    });

    const asset: VideoGenerationAsset = {
      coverUrl: processResult.coverKey,
      duration: processResult.duration,
      height: processResult.height,
      interactionId: result.inferenceId,
      originalUrl: result.videoUrl.startsWith('data:') ? undefined : result.videoUrl,
      previousGenerationId: metadata?.previousGenerationId,
      thumbnailUrl: processResult.thumbnailKey,
      type: 'video',
      url: processResult.videoKey,
      width: processResult.width,
    };

    await generationModel.createAssetAndFile(
      generation.id,
      asset,
      {
        fileHash: processResult.fileHash,
        fileType: processResult.mimeType,
        name: `${sanitizeFileName(batch?.prompt ?? '', generation.id)}.mp4`,
        size: processResult.fileSize,
        url: processResult.videoKey,
      },
      FileSource.VideoGeneration,
    );

    // Before marking Success so the client's post-success topic refresh sees it
    if (batch?.generationTopicId) {
      await new GenerationService(
        db,
        asyncTask.userId,
        asyncTask.workspaceId ?? undefined,
      ).ensureTopicCover(batch.generationTopicId, processResult.thumbnailKey);
    }

    const duration = Date.now() - asyncTask.createdAt.getTime();

    await asyncTaskModel.update(asyncTask.id, {
      duration,
      status: AsyncTaskStatus.Success,
    });

    try {
      await notifyVideoCompleted({
        generationBatchId: generation.generationBatchId!,
        model: requestedModel,
        prompt: batch?.prompt ?? '',
        topicId: batch?.generationTopicId,
        userId: asyncTask.userId,
        workspaceId: asyncTask.workspaceId ?? undefined,
      });
    } catch (err) {
      console.error('[video-webhook] notification failed:', err);
    }

    // Charge after successful video generation
    try {
      await chargeAfterGenerate({
        computePriceParams: {
          duration: (batch?.config as RuntimeVideoGenParams)?.duration,
          generateAudio: (batch?.config as RuntimeVideoGenParams)?.generateAudio,
          resolution: (batch?.config as RuntimeVideoGenParams)?.resolution,
        },
        latency: duration,
        metadata: {
          ...metadata?.spendOrigin,
          asyncTaskId: asyncTask.id,
          generationBatchId: generation.generationBatchId!,
          topicId: batch?.generationTopicId,
          ...mappedModelFields,
        },
        model: resolvedModelId,
        prechargeResult: metadata?.precharge as any,
        provider,
        route: metadata?.route,
        usage: result.usage ?? measureVideoOutputUsage(resolvedModelId, processResult),
        userId: asyncTask.userId,
        workspaceId: asyncTask.workspaceId ?? undefined,
      });
    } catch (chargeError) {
      console.error('[video-webhook] Failed to charge after generate:', chargeError);
    }

    log('Video webhook processing completed successfully for generation: %s', generation.id);

    return c.json({ success: true });
  } catch (error) {
    console.error('[video-webhook] Processing failed:', error);
    // A failed pre-claim poll must not refund or overwrite a concurrent worker's result.
    if (asyncTaskMetadata?.spendOrigin?.visitorShare && !claimed)
      return c.json({ error: 'Unable to confirm video completion' }, 500);

    // Mark asyncTask as Error so the user sees failure instead of stuck "processing"
    if (asyncTaskModel && asyncTaskId) {
      try {
        await asyncTaskModel.update(asyncTaskId, {
          error: new AsyncTaskError(AsyncTaskErrorType.ServerError, (error as Error).message),
          status: AsyncTaskStatus.Error,
        });
      } catch (updateError) {
        console.error('[video-webhook] Failed to update asyncTask status:', updateError);
      }
    }

    // Refund precharge on unexpected failure
    if (asyncTaskUserId && asyncTaskMetadata?.precharge) {
      try {
        await chargeAfterGenerate({
          isError: true,
          metadata: {
            ...asyncTaskMetadata.spendOrigin,
            asyncTaskId: asyncTaskId ?? '',
            generationBatchId: '',
            modelId: '',
          },
          model: '',
          prechargeResult: asyncTaskMetadata.precharge as any,
          provider,
          userId: asyncTaskUserId,
          workspaceId: asyncTaskWorkspaceId,
        });
      } catch (refundError) {
        console.error('[video-webhook] Failed to refund precharge on failure:', refundError);
      }
    }

    return c.json({ error: (error as Error).message }, 500);
  }
};
