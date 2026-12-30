import { Stream } from '@anthropic-ai/sdk/streaming';

/** Calls back at the end of every server-sent event. Comments between them are none. */
const observeServerSentEvents = (onEvent: () => void) => {
  const decoder = new TextDecoder();
  // What the next chunk goes on with: the start of a line tells what it is, and a final `\r`
  // may be the first half of its end.
  let rest = '';
  let hasContent = false;

  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      const lines = (rest + decoder.decode(chunk, { stream: true })).split(/\r\n|\n|\r(?!$)/);
      const last = lines.pop()!;
      const isCut = last.endsWith('\r');
      rest = last.slice(0, isCut ? -1 : undefined).slice(0, 'event:'.length) + (isCut ? '\r' : '');

      for (const line of lines) {
        if (/^(?:data|event)(?::|$)/.test(line)) hasContent = true;
        if (line || !hasContent) continue;
        hasContent = false;
        onEvent();
      }
      controller.enqueue(chunk);
    },
  });
};

/**
 * Tells of every event the provider sends, also of those the SDK drops while it parses the
 * stream: a `ping` is the only sign of life of a model that thinks in silence. The stream
 * itself stays the same.
 */
export const withProviderEvents = <T>(
  stream: T,
  response: Response | undefined,
  onEvent: (() => void) | undefined,
): T => {
  // A client of its own may return something else than the stream of the SDK.
  if (!onEvent || !response?.body || !(stream instanceof Stream)) return stream;

  return Stream.fromSSEResponse(
    new Response(response.body.pipeThrough(observeServerSentEvents(onEvent)), response),
    stream.controller,
  ) as T;
};
