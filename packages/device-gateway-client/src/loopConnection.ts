import type { GatewayClient } from './client';

/** A rejected ticket is worth a new one soon; the reason is usually a restart or a clock. */
const REJECTED_RETRY = { initial: 5000, max: 5 * 60_000 };
/**
 * The Go gateway keeps one connection per device, so a connection that was taken over belongs to
 * another running process of this machine, such as the desktop app. Taking it back cuts what that
 * process is running, so this only looks once in a while whether it is still needed. Until then
 * the server reaches this process through the device gateway.
 */
const TAKEOVER_RETRY = { initial: 5 * 60_000, max: 60 * 60_000 };

export interface LoopConnection {
  /** For good; a later `start` or `retry` does nothing. */
  close: () => void;
  /** Dial now instead of waiting out a rejection or a takeover; nothing to do otherwise. */
  retry: () => void;
  start: () => void;
}

/**
 * Keeps the Go gateway connection a device holds next to its device gateway connection.
 *
 * Whatever happens to it stays with it: the owner is never told to stop, only the log says so.
 * The client redials by itself after a drop and after a ticket it could not get; this adds the
 * cases where it gives up, a rejected credential and a takeover.
 */
export const keepLoopConnection = (
  client: Pick<GatewayClient, 'connect' | 'disconnect' | 'on' | 'reconnect'>,
  warn: (message: string) => void,
): LoopConnection => {
  let closed = false;
  let connectedAt: number | undefined;
  let rejections = 0;
  let takeovers = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const stopWaiting = () => {
    clearTimeout(timer);
    timer = undefined;
  };
  const dial = (connect: () => Promise<void>) =>
    void connect().catch((error: Error) => warn(`Go gateway connection failed: ${error.message}`));
  const retryLater = (reason: string, attempt: number, delays: typeof REJECTED_RETRY) => {
    if (closed) return;
    const delay = Math.min(delays.initial * 2 ** attempt, delays.max);
    warn(`Go gateway connection ${reason}; trying again in ${Math.round(delay / 1000)}s`);
    stopWaiting();
    timer = setTimeout(() => {
      timer = undefined;
      dial(() => client.reconnect());
    }, delay);
  };

  client.on('connected', () => {
    stopWaiting();
    connectedAt = Date.now();
    rejections = 0;
  });
  // Every dial asks for a new ticket, so an expired one is no different from a rejected one.
  client.on('auth_expired', () => retryLater('expired', rejections++, REJECTED_RETRY));
  client.on('auth_failed', (reason) =>
    retryLater(`was rejected (${reason})`, rejections++, REJECTED_RETRY),
  );
  client.on('replaced', () => {
    if (connectedAt !== undefined && Date.now() - connectedAt > TAKEOVER_RETRY.max) takeovers = 0;
    retryLater('was taken over by another process', takeovers++, TAKEOVER_RETRY);
  });
  // The client logs it and redials. Without a listener the event would end the process.
  client.on('error', () => {});

  return {
    close: () => {
      closed = true;
      stopWaiting();
      void client.disconnect();
    },
    retry: () => {
      if (closed || timer === undefined) return;
      stopWaiting();
      dial(() => client.reconnect());
    },
    start: () => {
      if (!closed) dial(() => client.connect());
    },
  };
};
