import type { MCPClient } from '@/libs/mcp';

type Entry = {
  client?: MCPClient;
  idle?: ReturnType<typeof setTimeout>;
  key: string;
  leases: number;
  ready: Promise<MCPClient>;
};

/** Never mutate a live connection into a new user's session. Concurrent connects
 * for the *same* principal share initialization. Retired sessions live only as
 * long as their outstanding calls, including in-progress elicitation. */
export class McpSessionPool {
  private entries = new Map<string, Entry>();
  private ref = new WeakMap<MCPClient, Entry>();

  constructor(
    private readonly limit = 128,
    private readonly idleMs = 30_000,
  ) {}

  async acquire(key: string, open: () => Promise<MCPClient>): Promise<MCPClient> {
    let item = this.entries.get(key);
    if (!item) {
      if (this.entries.size >= this.limit) {
        const idle = [...this.entries.values()].find((entry) => !entry.leases);
        if (!idle) throw new Error('MCP connection limit reached');
        this.close(idle);
      }
      const ready = Promise.resolve().then(open);
      item = { key, leases: 0, ready };
      this.entries.set(key, item);
    }

    clearTimeout(item.idle);
    item.leases++;
    try {
      const client = await item.ready;
      item.client = client;
      this.ref.set(client, item);
      return client;
    } catch (error) {
      if (this.entries.get(key) === item) this.entries.delete(key);
      throw error;
    }
  }

  release(client: MCPClient, retire = false) {
    const item = this.ref.get(client);
    if (!item || !item.leases) return;
    if (retire && this.entries.get(item.key) === item) this.entries.delete(item.key);
    if (--item.leases) return;
    if (this.entries.get(item.key) !== item) {
      this.close(item);
      return;
    }
    item.idle = setTimeout(() => this.close(item), this.idleMs);
    item.idle.unref?.();
  }

  *values() {
    for (const item of this.entries.values()) if (item.client) yield item.client;
  }

  private close(item: Entry) {
    if (item.leases) return;
    clearTimeout(item.idle);
    if (this.entries.get(item.key) === item) this.entries.delete(item.key);
    if (!item.client || !this.ref.delete(item.client)) return;
    void Promise.resolve(item.client.disconnect()).catch(() => {});
  }
}
