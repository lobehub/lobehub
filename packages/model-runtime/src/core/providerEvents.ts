import { Stream as AnthropicStream } from '@anthropic-ai/sdk/streaming';
import { Stream as OpenAIStream } from 'openai/streaming';

const LF = 10;
const CR = 13;
const COLON = 58;

/**
 * Tells of every line that arrives in a stream of server-sent events and is not blank, and takes
 * the comments out.
 *
 * A comment is the sign of life of a provider that has nothing to say yet: some relays send
 * `: keepalive` while a model thinks, without the blank line that would end an event. The rest
 * of the stream stays the same. Some parsers lose an event that comes right after a comment.
 *
 * The Go engine has the same rules in `go/pkg/modelruntime/stream_sse.go`.
 */
export const observeProviderEvents = (onEvent?: () => void) => {
  // Where the last chunk ended. A comment that ends in `\r` may still have a `\n` to come.
  let place: 'afterComment' | 'comment' | 'line' | 'start' = 'start';

  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      let from = 0;
      const pass = (to: number) => {
        if (to > from) controller.enqueue(chunk.subarray(from, to));
      };

      for (let index = 0; index < chunk.length; index++) {
        const byte = chunk[index];
        if (place === 'afterComment') {
          place = 'start';
          if (byte === LF) {
            from = index + 1;
            continue;
          }
        }
        if (byte !== LF && byte !== CR) {
          if (place !== 'start') continue;
          place = byte === COLON ? 'comment' : 'line';
          if (place === 'comment') pass(index);
          continue;
        }
        if (place !== 'start') onEvent?.();
        if (place === 'comment') {
          from = index + 1;
          place = byte === CR ? 'afterComment' : 'start';
        } else {
          place = 'start';
        }
      }
      if (place !== 'comment') pass(chunk.length);
    },
  });
};

const observed = (response: Response, onEvent: () => void) =>
  new Response(response.body!.pipeThrough(observeProviderEvents(onEvent)), response);

/**
 * Tells of everything the provider sends in a stream of the Anthropic or the OpenAI SDK, also of
 * what the SDK drops while it parses the stream: a comment, or a `ping`.
 */
export const withProviderEvents = <T>(
  stream: T,
  response: Response | undefined,
  onEvent: (() => void) | undefined,
): T => {
  if (!onEvent || !response?.body) return stream;

  if (stream instanceof AnthropicStream)
    return AnthropicStream.fromSSEResponse(observed(response, onEvent), stream.controller) as T;
  if (stream instanceof OpenAIStream)
    return OpenAIStream.fromSSEResponse(observed(response, onEvent), stream.controller) as T;

  // A client of its own may return something else than the stream of the SDK.
  return stream;
};

/**
 * The same for an SDK that shows no response, but takes a `fetch`. `send` is the one that the
 * client is configured with, if any.
 */
export const fetchWithProviderEvents =
  (onEvent: () => void, send?: typeof fetch): typeof fetch =>
  async (input, init) => {
    const response = await (send ?? fetch)(input, init);
    return response.ok && response.body ? observed(response, onEvent) : response;
  };
