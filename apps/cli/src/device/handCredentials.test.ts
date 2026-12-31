import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ClientSession, StatusCode } from 'boxide';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createDeviceRbepServer } from './execRelay';
import {
  credentialExtensionOf,
  HAND_CREDENTIAL_DEVICE_ENV,
  requestHandCredentials,
  RUN_CREDENTIALS_EXTENSION,
} from './handCredentials';

const mocks = vi.hoisted(() => ({ client: vi.fn(), mint: vi.fn() }));
vi.mock('../api/client', () => ({
  createLambdaClient: (...args: unknown[]) => {
    mocks.client(...args);
    return { device: { mintHandCredentialTicket: { mutate: mocks.mint } } };
  },
}));

const TOKEN = Buffer.from('ab'.repeat(16), 'hex');
const SECRET = 'ghp_synthetic_value_1234567890';
const dirs: string[] = [];

/** A device and a caller joined in memory: the real RBEP server, a real child process. */
const connect = async (redeemCredentials?: (ticket: string) => Promise<any>) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'hand-credentials-'));
  dirs.push(cwd);
  const server = createDeviceRbepServer({
    checkToken: (token) => Buffer.from(token).equals(TOKEN),
    ...(redeemCredentials ? { redeemCredentials } : {}),
    roots: [cwd],
    termGraceMs: 200,
  });
  // eslint-disable-next-line prefer-const
  let client: ClientSession;
  const session = server.session({
    end: () => queueMicrotask(() => client.transportEnded()),
    write: (bytes) => queueMicrotask(() => client.message(bytes)),
  });
  client = new ClientSession({
    capabilities: ['exec', 'exec.pgroup', 'exec.signals.posix'],
    end: () => queueMicrotask(() => session.transportEnded()),
    extensions: [RUN_CREDENTIALS_EXTENSION],
    implementation: { name: 'test', version: '0' },
    token: TOKEN,
    write: (bytes) => queueMicrotask(() => session.message(bytes)),
  });
  await client.connect();

  const run = (
    script: string,
    options: { env?: Record<string, string>; stdin?: string; ticket?: string } = {},
  ) =>
    new Promise<{ code?: number; stderr: string; stdout: string }>((resolve) => {
      let stdout = '';
      let stderr = '';
      let code: number | undefined;
      const { extensions } = credentialExtensionOf(client, options.ticket);
      const handle = client.openExec(
        {
          argv: ['sh', '-c', script],
          clearEnv: false,
          cwd,
          env: options.env ?? {},
          ...(extensions ? { extensions } : {}),
          noStdin: options.stdin === undefined,
        },
        {
          onClose: () => resolve({ code, stderr, stdout }),
          onOutput: ({ body }) => {
            if (body.case === 'stdout') stdout += Buffer.from(body.value).toString();
            if (body.case === 'stderr') stderr += Buffer.from(body.value).toString();
            if (body.case === 'exited' && body.value.status.case === 'code')
              code = body.value.status.value;
          },
        },
      );
      if (options.stdin !== undefined) {
        void handle.sendStdin(Buffer.from(options.stdin));
        void handle.sendStdinEof();
      }
    });
  return { client, cwd, run };
};

describe.skipIf(process.platform === 'win32')('credentials of a command on the Hand', () => {
  beforeEach(() => {
    vi.stubEnv('GITHUB_TOKEN', undefined);
    vi.stubEnv('GH_TOKEN', undefined);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { force: true, recursive: true });
  });

  it('gives them to the command that carries the ticket, and to no other', async () => {
    const redeem = vi.fn(async () => ({ GITHUB_TOKEN: SECRET }));
    const { run } = await connect(redeem);

    expect(await run('test "${#GITHUB_TOKEN}" = 30 && echo set', { ticket: 't1' })).toEqual({
      code: 0,
      stderr: '',
      stdout: 'set\n',
    });
    expect(redeem).toHaveBeenCalledExactlyOnceWith('t1');
    expect((await run('echo "[$GITHUB_TOKEN]"')).stdout).toBe('[]\n');
    expect(redeem).toHaveBeenCalledOnce();
  });

  it('lets git sign in to GitHub with the token', async () => {
    const { cwd, run } = await connect(async () => ({ GITHUB_TOKEN: SECRET }));
    const result = await run(
      'printf "protocol=https\\nhost=github.com\\n\\n" | git credential fill > filled; grep -c "^password=$GITHUB_TOKEN$" filled',
      { ticket: 't1' },
    );
    expect(result.stdout).toBe('1\n');
    expect(fs.readFileSync(path.join(cwd, 'filled'), 'utf8')).toContain('username=x-access-token');
  });

  it('masks the values in the output, also when a chunk splits one', async () => {
    const { run } = await connect(async () => ({ GITHUB_TOKEN: SECRET }));
    const { stderr, stdout } = await run(
      `echo "a $GITHUB_TOKEN b"; printf "${SECRET.slice(0, 12)}"; sleep 0.1; printf "${SECRET.slice(12)} end"; echo "$GITHUB_TOKEN" >&2`,
      { ticket: 't1' },
    );
    expect(stdout).toBe('a [redacted] b\n[redacted] end');
    expect(stderr).toBe('[redacted]\n');
  });

  it('holds nothing back for good, and leaves binary output unchanged', async () => {
    const { run } = await connect(async () => ({ GITHUB_TOKEN: SECRET }));
    expect((await run('printf "ghp"; sleep 0.6; printf " x ghp_"', { ticket: 't' })).stdout).toBe(
      'ghp x ghp_',
    );
    expect((await run("printf '中文 ✓'", { ticket: 't' })).stdout).toBe('中文 ✓');
  });

  it.each([3, 5, 6, 12, 29])(
    'masks a value printed slowly, split after %i characters',
    async (at) => {
      const { run } = await connect(async () => ({ GITHUB_TOKEN: SECRET }));
      const { stdout } = await run(
        `printf "x ${SECRET.slice(0, at)}"; sleep 0.5; printf "${SECRET.slice(at)}"; printf " y"`,
        { ticket: 't' },
      );
      // A few characters may be out by then; they give nothing away.
      expect(stdout).toBe(`x ${at < 6 ? SECRET.slice(0, at) : ''}[redacted] y`);
    },
  );

  it('shows once what only looked like a value, whenever the rest comes', async () => {
    const { run } = await connect(async () => ({ GITHUB_TOKEN: SECRET }));
    expect(
      (
        await run(
          'printf ghp; sleep 0.5; printf _; sleep 0.5; printf synth; sleep 0.5; printf ghp',
          {
            ticket: 't',
          },
        )
      ).stdout,
    ).toBe('ghp_synthghp');
  });

  it("does not replace the caller's GH_TOKEN with the saved GITHUB_TOKEN", async () => {
    const { run } = await connect(async () => ({ GITHUB_TOKEN: SECRET }));
    expect(
      (await run('echo "$GH_TOKEN ${#GITHUB_TOKEN}"', { env: { GH_TOKEN: 'mine' }, ticket: 't' }))
        .stdout,
    ).toBe('mine 30\n');
  });

  it('keeps input that arrives while the ticket is redeemed, and a variable the caller set', async () => {
    const { run } = await connect(async () => {
      await new Promise((resolve) => setTimeout(resolve, 80));
      return { GITHUB_TOKEN: SECRET };
    });
    expect(
      await run('cat; echo "$GITHUB_TOKEN"', {
        env: { GITHUB_TOKEN: 'mine' },
        stdin: 'typed early\n',
        ticket: 't',
      }),
    ).toMatchObject({ code: 0, stdout: 'typed early\nmine\n' });
  });

  it('runs without them and says so when the ticket cannot be redeemed', async () => {
    for (const redeem of [
      async () => undefined,
      async () => {
        throw new Error('down');
      },
    ]) {
      const { run } = await connect(redeem);
      const result = await run('echo ok', { ticket: 't' });
      expect(result).toMatchObject({ code: 0, stdout: 'ok\n' });
      expect(result.stderr).toContain('could not be delivered');
    }
  });

  it('starts nothing when the caller left while the ticket was redeemed', async () => {
    let answer: (value: Record<string, string>) => void = () => {};
    const { client, cwd } = await connect(() => new Promise((resolve) => (answer = resolve)));
    const handle = client.openExec(
      {
        argv: ['sh', '-c', 'touch started'],
        clearEnv: false,
        cwd,
        env: {},
        extensions: { [RUN_CREDENTIALS_EXTENSION]: Buffer.from('t') },
        noStdin: true,
      },
      { onOutput: () => {} },
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    handle.close(StatusCode.OK, 'gone');
    await new Promise((resolve) => setTimeout(resolve, 20));
    answer({ GITHUB_TOKEN: SECRET });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(fs.existsSync(path.join(cwd, 'started'))).toBe(false);
  });

  it('tells the caller when the device is too old to receive them', async () => {
    const { client } = await connect();
    expect(credentialExtensionOf(client, 't').notice).toContain('lh update');
    expect(credentialExtensionOf(client, 't').extensions).toBeUndefined();
    expect(credentialExtensionOf(client, undefined)).toEqual({});
  });
});

describe('requestHandCredentials', () => {
  const auth = { serverUrl: 'https://server', token: 'run-token', tokenType: 'jwt' as const };
  let written = '';

  beforeEach(() => {
    vi.clearAllMocks();
    written = '';
    vi.spyOn(process.stderr, 'write').mockImplementation((text) => {
      written += String(text);
      return true;
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it('asks only for the Hand of a run that has saved credentials', async () => {
    mocks.mint.mockResolvedValue({ ticket: 'ticket-1' });
    expect(await requestHandCredentials(auth, 'hand', {})).toBeUndefined();
    expect(
      await requestHandCredentials(auth, 'other', { [HAND_CREDENTIAL_DEVICE_ENV]: 'hand' }),
    ).toBeUndefined();
    expect(mocks.mint).not.toHaveBeenCalled();

    expect(
      await requestHandCredentials(auth, 'hand', {
        [HAND_CREDENTIAL_DEVICE_ENV]: 'hand',
        LOBEHUB_WORKSPACE_ID: 'ws',
      }),
    ).toBe('ticket-1');
    expect(mocks.client).toHaveBeenCalledWith(auth, 'ws');
    expect(mocks.mint.mock.calls[0][0]).toEqual({ deviceId: 'hand' });
    expect(written).toBe('');
  });

  it('lets the command run and says so when the server gives none', async () => {
    const env = { [HAND_CREDENTIAL_DEVICE_ENV]: 'hand' };
    mocks.mint.mockResolvedValueOnce({ ticket: null });
    expect(await requestHandCredentials(auth, 'hand', env)).toBeUndefined();
    mocks.mint.mockRejectedValueOnce(new Error('404'));
    expect(await requestHandCredentials(auth, 'hand', env)).toBeUndefined();
    expect(written.match(/could not be delivered/g)).toHaveLength(2);
  });
});
