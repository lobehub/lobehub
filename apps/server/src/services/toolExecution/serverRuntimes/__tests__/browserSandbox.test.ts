import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSandboxBrowserRuntime, SandboxBrowser } from '../browserSandbox';

const mocks = vi.hoisted(() => ({
  sandbox: { callTool: vi.fn(), exportAndUploadFile: vi.fn() },
}));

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
while [ $# -gt 0 ]; do case "$1" in
  --session) s="$2"; shift 2;; close) close=1; shift;; *) shift;;
esac; done
if [ -n "$close" ]; then [ -e "$D/$s.sock" ] && echo close >> "$LOG"; rm -f "$D/$s.sock"; exit; fi
if [ ! -e "$D/$s.sock" ]; then echo start >> "$LOG"; touch "$D/$s.sock"; fi
node -e 'const c=JSON.parse(require("fs").readFileSync(0,"utf8"));
console.log(JSON.stringify(c.map((command)=>({command,error:null,success:true,
result:command[0]==="open"?{title:"T",url:command[1]}:command[0]==="snapshot"?{snapshot:"- link"}:{}}))))'
`;

let dir: string;
let context: any;
const log = async () =>
  (await readFile(path.join(dir, 'log'), 'utf8').catch(() => '')).split('\n').filter(Boolean);

beforeEach(async () => {
  vi.clearAllMocks();
  dir = await mkdtemp(path.join(tmpdir(), 'browser-sandbox-'));
  await writeFile(path.join(dir, 'agent-browser'), FAKE_AGENT_BROWSER);
  await chmod(path.join(dir, 'agent-browser'), 0o755);
  context = { serverDB: {}, toolManifestMap: {}, topicId: randomUUID(), userId: 'user-1' };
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
  const browser: any = new SandboxBrowser(mocks.sandbox as any, context);
  await browser.run(`agent-browser --session ${browser.session} close`);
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
