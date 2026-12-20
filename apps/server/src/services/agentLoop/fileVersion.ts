import { Code, ConnectError } from '@connectrpc/connect';
import { readBlobWithLimit } from '@lobechat/utils/imageToBase64';
import pMap from 'p-map';
import { z } from 'zod';

import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { deviceProof } from '@/server/modules/AgentLoop/deviceProof';
import type { Proposal } from '@/server/modules/AgentLoop/proto/action_pb';
import type { ToolDefinition } from '@/server/modules/AgentLoop/proto/plan_pb';

import { invalid, type LockedTurn, revoked, sha256 } from './state';
import { assertWorkspaceDeviceGrant } from './workspaceDevice';

const path = z
  .string()
  .min(1)
  .refine((s) => Buffer.byteLength(s) <= 4096 && !s.includes('\0'));
const version = z.string().regex(/^[a-f0-9]{64}$/);
const responseSchema = z.object({ resourceVersion: version }).strict();
const root = z.object({ root: path, path }).strict();
const target = z.discriminatedUnion('api', [
  z.object({ api: z.literal('writeFile'), args: z.object({ path }), __loopDirectory: root }),
  z.object({
    api: z.literal('editFile'),
    args: z.object({ file_path: path }),
    __loopDirectory: root,
  }),
  z.object({
    api: z.literal('moveFiles'),
    args: z.object({
      items: z
        .array(z.object({ oldPath: path, newPath: path }))
        .min(1)
        .max(32),
    }),
    __loopDirectory: root,
  }),
]);
type Probe = {
  actor: { userId: string; workspaceId?: string | null };
  body: string;
  key: string;
  target: { deviceId: string; deviceOwnerId?: string; deviceGrantRevision?: string };
};
type Snapshot = ReadonlyMap<string, string>;

export function requireResourceVersion(value: string | undefined | null) {
  if (!value || !version.safeParse(value).success) revoked();
  return value;
}

/** The first pass only authorizes read-only metadata. It cannot create an
 * approval card. A second pass rechecks the turn, plan, device and request
 * digest after the read, before making an immutable proposal visible. */
export class FileVersionBatch {
  private readonly pending: Probe[] = [];
  constructor(private readonly snapshots?: Snapshot) {}

  async prepare(
    turn: LockedTurn,
    tool: ToolDefinition,
    proposal: Proposal,
    wire: string,
    digest: string,
  ) {
    if (!tool.approvalRequired || !turn.row.userId || !tool.target) revoked();
    if (proposal.deviceOwnerId) await assertWorkspaceDeviceGrant(turn.db, turn.row, tool, proposal);
    const actor = { userId: turn.row.userId, workspaceId: turn.row.workspaceId };
    const device = {
      deviceId: tool.target,
      deviceOwnerId: tool.deviceOwnerId || undefined,
      deviceGrantRevision: tool.deviceGrantRevision || undefined,
    };
    // Strip file content, replacement text, command options and any extra
    // arguments. The device sees only the approved root and exact targets.
    const args: unknown = JSON.parse(wire);
    const parsed = target.safeParse({
      api: tool.apiName,
      args,
      __loopDirectory:
        args && typeof args === 'object' && '__loopDirectory' in args
          ? args.__loopDirectory
          : undefined,
    });
    if (!parsed.success) invalid();
    const body = JSON.stringify(parsed.data);
    if (Buffer.byteLength(body) > 256 * 1024) invalid();
    const key = sha256(JSON.stringify([digest, proposal.actionId, actor, device, body]));
    if (this.snapshots) return requireResourceVersion(this.snapshots.get(key));
    this.pending.push({ actor, body, key, target: device });
  }

  get needed() {
    return this.pending.length > 0;
  }

  async read(config: LoopDeployment): Promise<FileVersionBatch> {
    const url = config.LOOP_DEVICE_GATEWAY_URL;
    if (!url || !config.LOOP_DEVICE_RECEIPT_TOKEN || !this.pending.length) revoked();
    const versions = new Map<string, string>();
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]);
    try {
      await pMap(
        this.pending,
        async (probe) => {
          const token = await deviceProof(
            config,
            'file-version',
            probe.actor,
            probe.target,
            probe.body,
          );
          const result = await fetch(url + '/loop/v1/file-version', {
            method: 'POST',
            body: probe.body,
            headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
            redirect: 'error',
            signal,
          });
          if (result.status !== 200) {
            await result.body?.cancel().catch(() => {});
            throw new Error('Unconfirmed version');
          }
          const bytes = await readBlobWithLimit(result, 1024, 'loopFileVersion');
          const value = responseSchema.parse(JSON.parse(await bytes.text()));
          versions.set(probe.key, value.resourceVersion);
        },
        { concurrency: 4 },
      );
    } catch {
      controller.abort();
      // A timeout, a stale device or a malformed reply cannot downgrade an
      // action to an unversioned write. Never expose paths or gateway text.
      throw new ConnectError('File version unavailable', Code.FailedPrecondition);
    }
    return new FileVersionBatch(versions);
  }
}
