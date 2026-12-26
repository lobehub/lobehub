import type { ControlMessage } from '@lobechat/electron-client-ipc/streaming';
import type { CursorShape } from '@lobechat/electron-mac-stream';

const POLL_MS = 50;

type CursorMessage = Extract<ControlMessage, { type: 'cursor' }>;

export class CursorWatch {
  private timer?: ReturnType<typeof setInterval>;
  private current?: string;
  private sourceWidth = 0;
  private readonly sent = new Set<string>();

  constructor(
    private readonly read: (knownHash?: string) => CursorShape | null,
    private readonly send: (message: CursorMessage) => void,
  ) {}

  watch(sourceWidth: number) {
    this.sourceWidth = sourceWidth;
    this.current = undefined;
    this.check();
    this.timer ??= setInterval(() => this.check(), POLL_MS);
  }

  stop() {
    clearInterval(this.timer);
    this.timer = undefined;
    this.current = undefined;
  }

  private check() {
    const shape = this.read(this.current);
    if (!shape || shape.hash === this.current) return;
    this.current = shape.hash;
    const known = this.sent.has(shape.hash);
    this.sent.add(shape.hash);
    this.send({
      height: shape.height,
      hotX: shape.hotX,
      hotY: shape.hotY,
      id: shape.hash,
      ...(!known && shape.png && { png: shape.png.toString('base64') }),
      sourceWidth: this.sourceWidth,
      type: 'cursor',
      width: shape.width,
    });
  }
}
