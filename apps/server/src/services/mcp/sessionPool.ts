import type { MCPClient } from '@/libs/mcp';

type Entry = {
  client?: MCPClient;
  key: string;
  leases: number;
  ready: Promise<MCPClient>;
};

/** One live session per principal and server, kept until it is known dead: a
 * stdio process and a remote session both hold state the next call relies on.
 * Concurrent connects for the same principal share initialization. A retired
 * session lives only as long as its outstanding calls, including in-progress
 * elicitation. */
export class McpSessionPool {
  private entries = new Map<string, Entry>();
  private ref = new WeakMap<MCPClient, Entry>();

  async acquire(key: string, open: () => Promise<MCPClient>): Promise<MCPClient> {
    let item = this.entries.get(key);
    if (!item) {
      const ready = Promise.resolve().then(open);
      item = { key, leases: 0, ready };
      this.entries.set(key, item);
    }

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
    if (--item.leases || this.entries.get(item.key) === item) return;
    this.ref.delete(client);
    void Promise.resolve(client.disconnect()).catch(() => {});
  }

  *values() {
    for (const item of this.entries.values()) if (item.client) yield item.client;
  }
}
