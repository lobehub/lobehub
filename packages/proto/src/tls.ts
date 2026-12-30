import { constants, createPrivateKey, X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { RequestListener } from 'node:http';
import { Agent as HttpsAgent, createServer, type Server } from 'node:https';
import type { Socket } from 'node:net';
import path from 'node:path';
import { createSecureContext, type SecureContextOptions, TLSSocket } from 'node:tls';

import { Agent as Dispatcher, fetch as undiciFetch } from 'undici';

/**
 * How LobeHub's services prove to each other who they are: each has a certificate that names it,
 * shows it when it calls and when it is called, and takes a renewed one without a restart.
 * `go/pkg/mtls` is the same for services in Go.
 */

const CHECK_EVERY_MS = 60_000;
/** An open connection without one holds the exit of the server. Node.js would wait two minutes. */
const HANDSHAKE_TIMEOUT_MS = 5000;

export interface InternalIdentity {
  /** `production` or `staging`. Services of different ones do not accept each other. */
  environment: string;
  /** The name that an `AccessTable` uses. */
  service: string;
}

const IDENTITY = /^URI:spiffe:\/\/([a-z][\da-z-]*)\.lobehub\.internal\/([a-z][\da-z-]{0,30})$/;

/** What a certificate says about its owner, in its only URI. */
const identityOf = ({ subjectAltName = '' }: X509Certificate): InternalIdentity | undefined => {
  // Node quotes a name that contains a separator, so without quotes every separator is a real one.
  if (subjectAltName.includes('"')) return;
  const uris = subjectAltName.split(', ').filter((it) => it.startsWith('URI:'));
  const parts = uris.length === 1 && IDENTITY.exec(uris[0]);
  return parts ? { environment: parts[1], service: parts[2] } : undefined;
};

type Files = [cert: string, key: string, ca: string];

/**
 * Reads until it has seen the same twice: Kubernetes replaces all files at once, possibly between
 * two of them.
 */
const readFiles = (dir: string): Files => {
  const read = () =>
    ['tls.crt', 'tls.key', 'ca.crt'].map((name) =>
      readFileSync(path.join(dir, name), 'utf8'),
    ) as Files;
  let last = read();
  for (let attempt = 0; attempt < 4; attempt++) {
    const now = read();
    if (isSame(now, last)) return now;
    last = now;
  }
  throw new Error('the files keep changing');
};

const isSame = (a: Files, b: Files) => a.every((it, index) => it === b[index]);

/** Node.js would skip a damaged root without a word. */
const parseCertificates = (name: string, pem: string) => {
  const found = pem.match(/-----BEGIN CERTIFICATE-----[\S\s]+?-----END CERTIFICATE-----/g) ?? [];
  if (found.length === 0 || pem.split('-----BEGIN').length - 1 !== found.length)
    throw new Error(`${name} is empty or damaged`);
  return found.map((it) => new X509Certificate(it));
};

const parse = (files: Files) => {
  const [cert, key, ca] = files;
  const [own] = parseCertificates('tls.crt', cert);
  if (!own.checkPrivateKey(createPrivateKey(key)))
    throw new Error('tls.key is not the key of tls.crt');
  const identity = identityOf(own);
  if (!identity) throw new Error('tls.crt does not have exactly one URI that names a service');
  const notAfter = Date.parse(own.validTo);
  if (!(notAfter > Date.now())) throw new Error(`tls.crt has expired at ${own.validTo}`);
  if (!(Date.parse(own.validFrom) <= Date.now()))
    throw new Error(`tls.crt is not valid before ${own.validFrom}`);
  parseCertificates('ca.crt', ca);

  const context: SecureContextOptions = {
    ca,
    cert,
    key,
    minVersion: 'TLSv1.3',
    // A ticket lets a caller back in without a look at its certificate.
    secureOptions: constants.SSL_OP_NO_TICKET,
  };
  // What the server cannot use has to fail here, and not after others already use it.
  createSecureContext(context);
  // Otherwise NODE_TLS_REJECT_UNAUTHORIZED=0 would let anybody be the server.
  const client = { ...context, rejectUnauthorized: true };
  return {
    // Like the global agent of Node.js.
    agent: new HttpsAgent({ ...client, keepAlive: true, scheduling: 'lifo', timeout: 5000 }),
    context,
    dispatcher: new Dispatcher({ connect: client }),
    files,
    identity,
    notAfter,
  };
};

/** Node.js has no public way from a connection to the one below it, which knows the address. */
type RefusedSocket = TLSSocket & { _parent?: Socket };

export interface InternalTls {
  /** For requests with `node:https`. Ask for it each time: a new certificate has a new one. */
  readonly agent: HttpsAgent;
  /**
   * Which service has opened a connection, or `undefined` when it is none of this environment.
   * Hand the name on as it is, never in a header: a caller can write those itself.
   */
  callerOf: (socket: Socket) => string | undefined;
  /** Stops the checks for new files. */
  close: () => void;
  /** A server that lets only callers in that show a certificate of a trusted root. */
  createServer: (listener: RequestListener) => Server;
  /** `fetch` that shows the certificate. */
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  /** The one that this server shows to others. */
  readonly identity: InternalIdentity;
  /** When the certificate in use expires, in milliseconds since 1970. */
  readonly notAfter: number;
  /** Takes new files now. Returns whether there were any that can be used. */
  reload: () => boolean;
  /** How often new files could not be used, and the certificate in memory stayed. */
  readonly reloadFailures: number;
}

/**
 * Reads `tls.crt`, `tls.key` and `ca.crt` of a folder, and throws when they cannot be used. After
 * that it looks for new ones every minute, and keeps what it has when they cannot be used.
 */
export const openInternalTls = (
  dir: string,
  { checkEveryMs = CHECK_EVERY_MS }: { checkEveryMs?: number } = {},
): InternalTls => {
  let current: ReturnType<typeof parse>;
  try {
    current = parse(readFiles(dir));
  } catch (error) {
    throw new Error(`INTERNAL_TLS_DIR: ${(error as Error).message}`, { cause: error });
  }
  let reloadFailures = 0;
  const servers = new Set<Server>();
  const serverContext = (): SecureContextOptions => current.context;

  const reload = () => {
    try {
      const files = readFiles(dir);
      if (isSame(files, current.files)) return false;
      // The old agents are left to themselves: their requests finish, and idle connections close
      // after a few seconds.
      current = parse(files);
    } catch (error) {
      reloadFailures++;
      console.error(
        '[internal-tls] cannot read the certificate, the one in memory stays in use:',
        error,
      );
      return false;
    }
    for (const server of servers) server.setSecureContext(serverContext());
    console.info(
      `[internal-tls] took a new certificate for ${current.identity.service}, valid until ` +
        new Date(current.notAfter).toISOString(),
    );
    return true;
  };
  const timer = setInterval(reload, checkEveryMs);
  timer.unref();

  return {
    get agent() {
      return current.agent;
    },
    callerOf: (socket) => {
      if (!(socket instanceof TLSSocket) || !socket.authorized) return;
      const certificate = socket.getPeerX509Certificate();
      const caller = certificate && identityOf(certificate);
      return caller?.environment === current.identity.environment ? caller.service : undefined;
    },
    close: () => clearInterval(timer),
    createServer: (listener) => {
      const server = createServer(
        {
          ...serverContext(),
          handshakeTimeout: HANDSHAKE_TIMEOUT_MS,
          rejectUnauthorized: true,
          requestCert: true,
        },
        listener,
      );
      servers.add(server);
      server.once('close', () => servers.delete(server));
      // A socket only tells its address after it is gone if somebody has asked before.
      server.on('connection', (socket: Socket) => void socket.remoteAddress);
      server.on('tlsClientError', (error: NodeJS.ErrnoException, socket: RefusedSocket) =>
        console.warn(
          `[internal-tls] refused a connection from ${socket._parent?.remoteAddress}: ` +
            // For a certificate that it does not accept, the error is only ECONNRESET.
            (socket.authorizationError ?? error.code ?? error.message),
        ),
      );
      return server;
    },
    fetch: (url, init) =>
      undiciFetch(url, {
        ...(init as Parameters<typeof undiciFetch>[1]),
        // Not the global fetch: it may come with another version of undici than the dispatcher.
        dispatcher: current.dispatcher,
      }) as unknown as Promise<Response>,
    get identity() {
      return current.identity;
    },
    get notAfter() {
      return current.notAfter;
    },
    reload,
    get reloadFailures() {
      return reloadFailures;
    },
  };
};
