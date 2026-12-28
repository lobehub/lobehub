import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, type MockedObject, vi } from 'vitest';

import type { BrowserSignIns } from '@/business/server/browserSignIn';

import { createSandboxBrowserRuntime } from '../browserSandbox';

const mocks = vi.hoisted(() => ({
  getBrowserSignIns: vi.fn(),
  sandbox: { callTool: vi.fn(), exportAndUploadFile: vi.fn() },
}));

vi.mock('@/business/server/browserSignIn', () => ({ getBrowserSignIns: mocks.getBrowserSignIns }));
vi.mock('../conversationSandbox', () => ({
  openConversationSandbox: async () => ({ sandbox: mocks.sandbox, workspaceId: 'ws-1' }),
}));

/**
 * Stands in for agent-browser, so that the scripts run in a real shell: a session is a file, and
 * every start and close is written to a log.
 */
const FAKE_AGENT_BROWSER = `#!/bin/bash
D="$AGENT_BROWSER_SOCKET_DIR"
if [ "$1 $2" = "session list" ]; then
  printf '{"data":{"sessions":['; ls "$D" | sed -n 's/^\\(.*\\)\\.sock$/"\\1"/p' | paste -sd, -; echo ']}}'; exit
fi
state=
while [ $# -gt 0 ]; do case "$1" in
  --session) s="$2"; shift 2;; --state) state="$2"; shift 2;; close) close=1; shift;; *) shift;;
esac; done
if [ -n "$close" ]; then [ -e "$D/$s.sock" ] && echo close >> "$LOG"; rm -f "$D/$s.sock"; exit; fi
if [ ! -e "$D/$s.sock" ]; then echo "start$([ -n "$state" ] && echo " $(cat "$state")")" >> "$LOG"; touch "$D/$s.sock"; fi
node -e 'const c=JSON.parse(require("fs").readFileSync(0,"utf8"));
console.log(JSON.stringify(c.map((command)=>({command,error:null,success:true,
result:command[0]==="open"?{title:"T",url:command[1]}:command[0]==="snapshot"?{snapshot:"- link"}:{}}))))'
`;

let dir: string;
let context: any;
const log = async () =>
  (await readFile(path.join(dir, 'log'), 'utf8').catch(() => '')).split('\n').filter(Boolean);

const signIns = (
  version: string | undefined,
  over: Partial<MockedObject<BrowserSignIns>> = {},
) => ({
  finish: vi.fn<BrowserSignIns['finish']>(),
  forget: vi.fn<BrowserSignIns['forget']>(),
  version: vi.fn<BrowserSignIns['version']>(async () => version),
  writeState: vi.fn<BrowserSignIns['writeState']>(async ({ path: file, run }) => {
    await run(`printf 'state-${version}' > ${file}`);
  }),
  ...over,
});

beforeEach(async () => {
  vi.clearAllMocks();
  dir = await mkdtemp(path.join(tmpdir(), 'browser-sandbox-'));
  await writeFile(path.join(dir, 'agent-browser'), FAKE_AGENT_BROWSER);
  await chmod(path.join(dir, 'agent-browser'), 0o755);
  context = { serverDB: {}, toolManifestMap: {}, topicId: randomUUID(), userId: 'user-1' };
  mocks.getBrowserSignIns.mockResolvedValue(undefined);
  mocks.sandbox.callTool.mockImplementation(
    (_name: string, { command }: { command: string }) =>
      new Promise((resolve) => {
        execFile(
          'bash',
          ['-c', command],
          {
            env: { ...process.env, LOG: path.join(dir, 'log'), PATH: `${dir}:${process.env.PATH}` },
          },
          (error, stdout, stderr) =>
            // The sandbox does not say with which code a command failed.
            resolve(
              error
                ? { error: { message: stdout || 'Tool execution failed' }, success: false }
                : { result: { exitCode: 0, stderr, stdout }, success: true },
            ),
        );
      }),
  );
});

afterEach(async () => {
  await createSandboxBrowserRuntime(context).forgetSignIns();
  await rm(dir, { force: true, recursive: true });
});

describe('the browser of the sandbox', () => {
  it('keeps one page between calls', async () => {
    const runtime: any = createSandboxBrowserRuntime(context);

    await expect(runtime.navigate({ url: "https://a.com/it's" })).resolves.toMatchObject({
      content: 'Opened https://a.com/it\'s — "T".',
      success: true,
    });
    await expect(runtime.snapshot()).resolves.toMatchObject({ success: true });
    await runtime.navigate({ url: 'https://b.com' });

    expect(await log()).toEqual(['start']);
  });

  it('says that no page is open instead of reading an empty one', async () => {
    const result = await (createSandboxBrowserRuntime(context) as any).snapshot();

    expect(result.success).toBe(false);
    expect(result.content).toContain('Navigate to the page first');
    expect(await log()).toEqual([]);
  });

  it('gives each member of a shared conversation a browser of their own', async () => {
    await (createSandboxBrowserRuntime(context) as any).navigate({ url: 'https://a.com' });

    const other: any = createSandboxBrowserRuntime({ ...context, userId: 'user-2' });
    expect((await other.snapshot()).success).toBe(false);
  });

  it('starts with the saved sign-ins, and again only when they change', async () => {
    const first = signIns('v1');
    mocks.getBrowserSignIns.mockResolvedValue(first);
    const runtime: any = createSandboxBrowserRuntime(context);

    await runtime.navigate({ url: 'https://a.com/x?y=1' });
    await runtime.navigate({ url: 'https://a.com/z' });
    expect(first.writeState).toHaveBeenCalledTimes(1);
    expect(first.writeState).toHaveBeenCalledWith(
      expect.objectContaining({ origin: 'https://a.com' }),
    );
    // The file with the sign-ins does not stay in the sandbox.
    const { path: stateFile } = first.writeState.mock.calls[0][0];
    await expect(readFile(stateFile, 'utf8')).rejects.toThrow();

    mocks.getBrowserSignIns.mockResolvedValue(signIns('v2'));
    await runtime.navigate({ url: 'https://a.com' });
    // Forgotten in another conversation.
    mocks.getBrowserSignIns.mockResolvedValue(signIns(undefined));
    await runtime.navigate({ url: 'https://a.com' });

    expect(await log()).toEqual(['start state-v1', 'close', 'start state-v2', 'close', 'start']);
  });

  it('opens the page signed out, and says so, when the sign-ins cannot be loaded', async () => {
    mocks.getBrowserSignIns.mockResolvedValue(
      signIns('v1', { writeState: vi.fn().mockRejectedValue(new Error('down')) }),
    );
    const runtime: any = createSandboxBrowserRuntime(context);

    const result = await runtime.navigate({ url: 'https://a.com' });
    expect(result.success).toBe(true);
    expect(result.content).toContain('signed out of every site');
    // The page in use is not closed to try again.
    await runtime.navigate({ url: 'https://a.com/2' });
    expect(await log()).toEqual(['start']);
  });

  it('keeps the running browser when the saved sign-ins cannot be checked', async () => {
    mocks.getBrowserSignIns.mockResolvedValue(signIns('v1'));
    const runtime: any = createSandboxBrowserRuntime(context);
    await runtime.navigate({ url: 'https://a.com' });

    mocks.getBrowserSignIns.mockResolvedValue(
      signIns('v1', { version: vi.fn().mockRejectedValue(new Error('down')) }),
    );
    expect((await runtime.navigate({ url: 'https://a.com/2' })).success).toBe(true);
    expect(await log()).toEqual(['start state-v1']);
  });

  it('never carries the sign-ins into a run that answers someone else', async () => {
    mocks.getBrowserSignIns.mockResolvedValue(signIns('v1'));
    const runtime: any = createSandboxBrowserRuntime({ ...context, answersSomeoneElse: true });

    await runtime.navigate({ url: 'https://a.com' });
    expect(mocks.getBrowserSignIns).not.toHaveBeenCalled();
    expect(await log()).toEqual(['start']);
    expect((await runtime.signIn({ reason: '', url: 'https://a.com' })).success).toBe(false);
  });

  it('saves a sign-in the user confirmed, and passes on why it could not', async () => {
    const saved = signIns(undefined);
    mocks.getBrowserSignIns.mockResolvedValue(saved);
    const runtime: any = createSandboxBrowserRuntime(context);

    expect((await runtime.signIn({ reason: '', url: 'https://a.com' })).success).toBe(true);
    expect(saved.finish).toHaveBeenCalledWith('https://a.com');

    saved.finish.mockRejectedValue(new Error('The window was closed'));
    await expect(runtime.signIn({ reason: '', url: 'https://a.com' })).resolves.toMatchObject({
      content: 'The window was closed',
      success: false,
    });
  });

  it('closes the page when the user forgets their sign-ins', async () => {
    mocks.getBrowserSignIns.mockResolvedValue(signIns('v1'));
    const runtime: any = createSandboxBrowserRuntime(context);
    await runtime.navigate({ url: 'https://a.com' });
    await runtime.forgetSignIns();

    expect((await runtime.snapshot()).success).toBe(false);
  });

  it('stores a screenshot without passing it through a command', async () => {
    mocks.sandbox.exportAndUploadFile.mockResolvedValue({
      fileId: 'file-1',
      success: true,
      url: 'https://files/1.png',
    });
    const runtime: any = createSandboxBrowserRuntime(context);
    await runtime.navigate({ url: 'https://a.com' });

    await expect(runtime.screenshot()).resolves.toMatchObject({
      content: expect.stringContaining('file-1'),
      state: { images: [{ fileId: 'file-1' }], url: 'https://files/1.png' },
      success: true,
    });
  });

  it('says so when the sandbox has no browser installed', async () => {
    mocks.sandbox.callTool.mockResolvedValue({
      result: { exitCode: 0, stderr: 'agent-browser: not found', stdout: '\nlobe-exit:127' },
      success: true,
    });
    const result = await (createSandboxBrowserRuntime(context) as any).navigate({
      url: 'https://a.com',
    });

    expect(result.content).toContain('has no browser');
  });

  it('says so when the sandbox did not answer', async () => {
    mocks.sandbox.callTool.mockResolvedValue({
      error: { message: 'Tool execution failed' },
      success: false,
    });
    const result = await (createSandboxBrowserRuntime(context) as any).snapshot();

    expect(result.success).toBe(false);
    expect(result.content).toContain('did not answer in time');
  });
});
