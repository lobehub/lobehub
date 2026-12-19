import type { McpDispatch } from '@/libs/mcp/catalog';

/** The worker owns the action's durable lifecycle. Progress is advisory,
 * coalesced under backpressure and never accompanied by provider metadata. */
export class ToolProgress {
  private notify?: () => void;
  private closed = false;
  private latest?: string;
  private highest = -1;

  report: NonNullable<McpDispatch['onProgress']> = ({ progress, total }) => {
    if (this.closed || !Number.isFinite(progress) || progress < 0 || progress <= this.highest)
      return;
    if (total !== undefined && (!Number.isFinite(total) || total < progress)) return;
    this.highest = progress;
    this.latest = JSON.stringify({ progress, total });
    this.notify?.();
  };

  close() {
    this.closed = true;
    this.notify?.();
  }

  async *read() {
    while (!this.closed || this.latest !== undefined) {
      if (this.latest === undefined) {
        await new Promise<void>((resolve) => {
          this.notify = resolve;
        });
        this.notify = undefined;
      }
      const progress = this.latest;
      this.latest = undefined;
      if (progress !== undefined) yield progress;
    }
  }
}
