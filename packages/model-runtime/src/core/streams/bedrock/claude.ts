import type { InvokeModelWithResponseStreamResponse } from '@aws-sdk/client-bedrock-runtime';

import type { ChatStreamCallbacks } from '../../../types';
import { nanoid } from '../../../utils/uuid';
import { transformAnthropicStream } from '../../protocols/anthropicMessages/stream';
import { eventCallbacksStage, modelEventStage, sseEncoderStage } from '../events';
import { fuseStages } from '../fuse';
import type { StreamContext } from '../protocol';
import { tokenSpeedStage } from '../protocol';
import { createBedrockStream } from './common';

export const AWSBedrockClaudeStream = (
  res: InvokeModelWithResponseStreamResponse | ReadableStream,
  options?: {
    callbacks?: ChatStreamCallbacks;
    inputStartAt?: number;
    payload?: Parameters<typeof transformAnthropicStream>[2];
  },
): ReadableStream<Uint8Array> => {
  const streamStack: StreamContext = {
    id: 'chat_' + nanoid(),
    pricingOptions: options?.payload?.pricingOptions,
  };

  const stream = res instanceof ReadableStream ? res : createBedrockStream(res);

  const transformWithPayload: typeof transformAnthropicStream = (chunk, ctx) =>
    transformAnthropicStream(chunk, ctx, options?.payload, options?.callbacks?.onProviderAction);

  return stream.pipeThrough(
    fuseStages<any, Uint8Array>([
      tokenSpeedStage(transformWithPayload, {
        inputStartAt: options?.inputStartAt,
        streamStack,
      }),
      // Same Messages event contract as `AnthropicStream`: closing without a terminal event is a truncation.
      modelEventStage((c) => c, streamStack, { requireTerminalEvent: true }),
      eventCallbacksStage(options?.callbacks, { streamStack }),
      sseEncoderStage(),
    ]),
  );
};
