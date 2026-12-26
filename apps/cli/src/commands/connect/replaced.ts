import { CLI_PRIMARY_BIN } from '../../constants/identity';
import type { OtaHandover } from '../../daemon/otaHandover';

/**
 * Another `lh connect` of this install (same persisted connection id) took over. The client does
 * not reconnect by itself, which would make the two trade the connection every second, so this
 * process exits instead of sitting silently offline. The exception is a next daemon of a CLI
 * update that took the connection and is gone: then nobody holds it, and this one takes it back.
 */
export const handleReplaced = ({
  cleanup,
  client,
  error,
  handover,
  info,
}: {
  cleanup: () => void;
  client: { reconnect: () => Promise<void> };
  error: (message: string) => void;
  handover: Pick<OtaHandover, 'onReplaced'> | undefined;
  info: (message: string) => void;
}) => {
  const by = handover?.onReplaced() ?? 'other';
  if (by === 'failed-successor') {
    info('The updated CLI did not keep this connection; taking it back.');
    void client.reconnect();
    return;
  }
  if (by === 'successor') info('The updated CLI took over this connection; stopping.');
  else
    error(
      `Another '${CLI_PRIMARY_BIN} connect' on this machine took over this device's gateway connection. Only one can be connected at a time; stopping this one.`,
    );
  cleanup();
  process.exit(by === 'successor' ? 0 : 1);
};
