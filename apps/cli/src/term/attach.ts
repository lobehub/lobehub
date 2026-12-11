import { openRequest, TermClientError, type TermClientOptions } from './client';
import type { AttachFrame, TermSessionInfo } from './protocol';

/** Ctrl-], the telnet escape: detaches and leaves the session running. */
export const DETACH_KEY = '\u001D';

/**
 * Undo display modes a full-screen program may have left on: the program keeps
 * running on detach and never sends its own teardown to this terminal. Leaves
 * the alternate screen, shows the cursor, resets colors, and turns off mouse
 * tracking, bracketed paste and application cursor keys.
 */
export const TERMINAL_RESTORE_SEQUENCE =
  '\u001B[?1049l\u001B[?25h\u001B[0m\u001B[?1000l\u001B[?1002l\u001B[?1003l\u001B[?1006l\u001B[?2004l\u001B[?1l';

export interface AttachIo {
  stderr: NodeJS.WriteStream;
  stdin: NodeJS.ReadStream;
  stdout: NodeJS.WriteStream;
}

/**
 * Attach this terminal to a session until the person detaches (Ctrl-]) or the
 * program exits. Resolves with the exit status for this command: the
 * program's exit code when it ended, 0 on detach.
 */
export const attachSession = async (
  name: string,
  options: TermClientOptions = {},
  io: AttachIo = { stderr: process.stderr, stdin: process.stdin, stdout: process.stdout },
): Promise<number> => {
  if (!io.stdin.isTTY || !io.stdout.isTTY) {
    throw new Error(
      'lh term attach needs an interactive terminal. From another machine use `lh device exec -t <deviceId> -- lh term attach <name>`; an agent reads with `lh term read` and types with `lh term send`.',
    );
  }

  const { response, rest, socket } = await openRequest(
    { cols: io.stdout.columns, name, op: 'attach', rows: io.stdout.rows },
    options,
  );
  if (!response.ok) {
    socket.destroy();
    throw new TermClientError(response.code, response.error);
  }
  const session = response.result as TermSessionInfo;
  io.stderr.write(`[attached to ${session.name}; Ctrl-] detaches]\r\n`);

  return new Promise<number>((resolve) => {
    let exitCode: number | undefined;
    let detached = false;
    let pending = rest;

    const send = (frame: AttachFrame) => {
      if (!socket.destroyed) socket.write(`${JSON.stringify(frame)}\n`);
    };

    const onInput = (chunk: Buffer | string) => {
      const data = chunk.toString();
      const detachAt = data.indexOf(DETACH_KEY);
      if (detachAt === -1) return send({ d: data, t: 'i' });
      if (detachAt > 0) send({ d: data.slice(0, detachAt), t: 'i' });
      detached = true;
      socket.end();
    };
    const onResize = () => send({ cols: io.stdout.columns, rows: io.stdout.rows, t: 'r' });

    const handleFrames = () => {
      let newline = pending.indexOf('\n');
      while (newline !== -1) {
        const line = pending.slice(0, newline);
        pending = pending.slice(newline + 1);
        try {
          const frame = JSON.parse(line) as AttachFrame;
          if (frame.t === 'o') io.stdout.write(frame.d);
          else if (frame.t === 'x') exitCode = frame.code ?? 0;
        } catch {
          // Skip a malformed frame.
        }
        newline = pending.indexOf('\n');
      }
    };

    io.stdin.setRawMode(true);
    io.stdin.resume();
    io.stdin.on('data', onInput);
    io.stdout.on('resize', onResize);
    socket.on('data', (chunk: string) => {
      pending += chunk;
      handleFrames();
    });
    handleFrames();

    socket.once('close', () => {
      io.stdin.off('data', onInput);
      io.stdout.off('resize', onResize);
      io.stdin.setRawMode(false);
      io.stdin.pause();
      // An exited program has already torn its modes down itself.
      if (exitCode === undefined) io.stdout.write(TERMINAL_RESTORE_SEQUENCE);
      if (detached) io.stderr.write(`\r\n[detached from ${session.name}; it keeps running]\r\n`);
      else if (exitCode !== undefined)
        io.stderr.write(`\r\n[${session.name} exited with code ${exitCode}]\r\n`);
      else io.stderr.write(`\r\n[connection to the term host closed]\r\n`);
      resolve(detached ? 0 : (exitCode ?? 1));
    });
  });
};
