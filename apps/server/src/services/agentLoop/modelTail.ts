import { consumeStreamUntilDone } from '@lobechat/model-runtime';

// Starts at the first provider stop marker, not at request dispatch or the
// last visible token. Keep the ordinary turn deadline throughout generation.
const tailLimitMs = 5000;

export class ModelTailTimeout extends Error {}

export function modelTail(parent: AbortSignal) {
  const controller = new AbortController();
  const signal = AbortSignal.any([parent, controller.signal]);
  const expiry = Promise.withResolvers<never>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;

  const cancel = () => {
    clearTimeout(timer);
    expiry.reject(parent.reason);
  };
  const start = () => {
    if (timer !== undefined || closed || signal.aborted) return;
    parent.addEventListener('abort', cancel, { once: true });
    timer = setTimeout(() => {
      const error = new ModelTailTimeout('Incomplete model response');
      expiry.reject(error);
      controller.abort(error);
    }, tailLimitMs);
  };
  const finish = () => {
    if (closed) return;
    closed = true;
    parent.removeEventListener('abort', cancel);
    clearTimeout(timer);
  };
  const consume = async (response: Promise<Response>) => {
    try {
      // An SDK can deliver callbacks before its response promise resolves.
      // Cancel the reader as well when the upstream ignores the fetch signal.
      await Promise.race([
        response.then((result) => consumeStreamUntilDone(result, signal)),
        expiry.promise,
      ]);
      signal.throwIfAborted();
    } finally {
      finish();
    }
  };
  return { consume, finish, signal, start };
}
