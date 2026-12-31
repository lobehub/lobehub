import { runCredentialSpawnEnv } from '@lobechat/device-control/run-credentials';
import { type ClientSession, type ExecHost, type ExecOutput, StatusCode } from 'boxide';

import { createLambdaClient } from '../api/client';
import { SecretText, secretValuesOf } from '../utils/secretText';

/**
 * RBEP extension on an exec stream: a one-use ticket the device redeems for the saved credentials
 * the run's requester allowed. The caller only relays it and never sees a value.
 */
export const RUN_CREDENTIALS_EXTENSION = 'lobehub.run-credentials-v1';

/** Set on a Brain-Hand run that has saved credentials: the device its commands get them on. */
export const HAND_CREDENTIAL_DEVICE_ENV = 'LOBEHUB_HAND_CREDENTIAL_DEVICE';

/** A ticket is a nicety of the command, which must not hang on a server that does not answer. */
const TICKET_TIMEOUT_MS = 8000;
/** Output that could be the start of a secret waits this long for the rest, then goes out. */
const HELD_OUTPUT_MS = 300;

const MISSING_NOTICE =
  "lh: this run's saved credentials could not be delivered; the command runs without them.\n";
const OUTDATED_NOTICE =
  "lh: this device's LobeHub is too old to receive this run's saved credentials; the command runs without them. Run `lh update` there.\n";

export type RedeemHandCredentials = (ticket: string) => Promise<Record<string, string> | undefined>;

type ExecStart = Parameters<ExecHost['open']>[0];
type StreamContext = Parameters<ExecHost['open']>[1];
type StreamHandler = ReturnType<ExecHost['open']>;
type StreamFrame = Parameters<StreamHandler['frame']>[0];
type ClosedReason = Parameters<StreamHandler['closed']>[0];
type FrameBody = Parameters<StreamContext['send']>[0];

/** What a frame says about the command, when it is about its output. */
const outputOf = (body: FrameBody) =>
  body?.case === 'execOutput' ? (body.value as ExecOutput | undefined)?.body : undefined;

const outputFrame = (name: 'stderr' | 'stdout', value: Uint8Array): FrameBody => ({
  case: 'execOutput',
  value: { body: { case: name, value } },
});

/**
 * The ticket for one command this Brain-Hand run sends to `deviceId`, or undefined when the run has
 * no saved credentials there. A failure is said on stderr and leaves the command without them.
 */
export async function requestHandCredentials(
  auth: Parameters<typeof createLambdaClient>[0],
  deviceId: string,
  env: Record<string, string | undefined> = process.env,
): Promise<string | undefined> {
  if (env[HAND_CREDENTIAL_DEVICE_ENV] !== deviceId) return;
  try {
    const { ticket } = await createLambdaClient(
      auth,
      env.LOBEHUB_WORKSPACE_ID,
    ).device.mintHandCredentialTicket.mutate(
      { deviceId },
      { signal: AbortSignal.timeout(TICKET_TIMEOUT_MS) },
    );
    if (ticket) return ticket;
  } catch {
    // Said below; the command itself can still work.
  }
  process.stderr.write(MISSING_NOTICE);
}

/** What to send along with a command that has a ticket, or what to tell when the device is too old. */
export const credentialExtensionOf = (
  client: Pick<ClientSession, 'extensions'>,
  ticket: string | undefined,
): { extensions?: Record<string, Uint8Array>; notice?: string } => {
  if (!ticket) return {};
  return client.extensions?.has(RUN_CREDENTIALS_EXTENSION)
    ? { extensions: { [RUN_CREDENTIALS_EXTENSION]: Buffer.from(ticket) } }
    : { notice: OUTDATED_NOTICE };
};

/** Masks secrets in one output stream, whose chunks may split a value. */
class OutputMasker {
  private held = '';
  private readonly secrets: SecretText;

  constructor(values: string[]) {
    // One character per byte, so output that is not UTF-8 passes unchanged.
    this.secrets = new SecretText(
      values.map((value) => Buffer.from(value, 'utf8').toString('latin1')),
    );
  }

  get isHolding() {
    return this.held !== '';
  }

  push(chunk: Uint8Array): Uint8Array {
    const { held, ready } = this.secrets.scan(this.held + Buffer.from(chunk).toString('latin1'));
    this.held = held;
    return Buffer.from(ready, 'latin1');
  }

  flush(): Uint8Array {
    const { held } = this;
    this.held = '';
    return Buffer.from(this.secrets.mask(held), 'latin1');
  }
}

/** The context an exec stream writes to, with the values masked before they leave the device. */
const maskOutput = (context: StreamContext, values: string[]): StreamContext => {
  const maskers = { stderr: new OutputMasker(values), stdout: new OutputMasker(values) };
  let timer: ReturnType<typeof setTimeout> | undefined;

  const send = async (name: keyof typeof maskers, value: Uint8Array) => {
    if (value.length > 0) await context.send(outputFrame(name, value));
  };
  const flush = () => {
    clearTimeout(timer);
    return Promise.all([
      send('stdout', maskers.stdout.flush()),
      send('stderr', maskers.stderr.flush()),
    ]);
  };

  return {
    close: (code, message) => context.close(code, message),
    extensions: context.extensions,
    granted: context.granted,
    id: context.id,
    ownFrameLimit: context.ownFrameLimit,
    peerFrameLimit: context.peerFrameLimit,
    send: async (body, extensions) => {
      const output = outputOf(body);
      if (output?.case === 'stdout' || output?.case === 'stderr') {
        clearTimeout(timer);
        const sent = send(output.case, maskers[output.case].push(output.value));
        if (maskers.stdout.isHolding || maskers.stderr.isHolding) {
          timer = setTimeout(() => void flush().catch(() => {}), HELD_OUTPUT_MS);
          timer.unref?.();
        }
        return sent;
      }
      if (output?.case === 'exited') await flush();
      return context.send(body, extensions);
    },
  };
};

/** The context an exec stream writes to, saying `notice` on stderr once the command has started. */
const withNotice = (context: StreamContext, notice: string): StreamContext => ({
  close: (code, message) => context.close(code, message),
  extensions: context.extensions,
  granted: context.granted,
  id: context.id,
  ownFrameLimit: context.ownFrameLimit,
  peerFrameLimit: context.peerFrameLimit,
  send: async (body, extensions) => {
    await context.send(body, extensions);
    if (outputOf(body)?.case === 'started')
      await context.send(outputFrame('stderr', Buffer.from(notice)));
  },
});

/**
 * Starts a command once its ticket is redeemed, with the credentials in its environment only and
 * masked in its output. What the caller sends meanwhile waits; a variable the caller set itself wins.
 */
export const openExecWithCredentials = (
  host: Pick<ExecHost, 'open'>,
  start: ExecStart,
  context: StreamContext,
  redeem: () => Promise<Record<string, string> | undefined>,
): StreamHandler => {
  const pending: StreamFrame[] = [];
  let handler: StreamHandler | undefined;
  let closed: ClosedReason | undefined;

  void (async () => {
    const credentials = await redeem().catch(() => undefined);
    // The caller gave up while the ticket was redeemed: nothing may start any more.
    if (closed) return;
    if (credentials) {
      const own = Object.entries(credentials).filter(([name]) => !(name in start.env));
      const inherited = { ...process.env, ...start.env };
      const env = runCredentialSpawnEnv('', Object.fromEntries(own), inherited);
      handler = host.open(
        { ...start, env: { ...start.env, ...env } },
        maskOutput(context, secretValuesOf(env)),
      );
    } else {
      handler = host.open(start, withNotice(context, MISSING_NOTICE));
    }
    for (const frame of pending.splice(0)) handler.frame(frame);
  })().catch(() => context.close(StatusCode.INTERNAL, 'the command could not be started'));

  return {
    closed: (reason) => {
      closed = reason;
      handler?.closed(reason);
    },
    frame: (frame) => {
      if (handler) handler.frame(frame);
      else pending.push(frame);
    },
  };
};
