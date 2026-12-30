import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { zstdDecompress } from 'node:zlib';

import { sha256File } from '../coreOta/manifest';
import type { OtaFetch } from '../ota/feed';
import { readDirNames, resolveInside, runPool } from '../ota/fsUtils';
import { isSafeVersion } from '../ota/version';
import { type CliManifest, cliManifestSchema } from './manifest';

const zstdDecompressAsync = promisify(zstdDecompress);
const DIR_MODE = 0o700;
const MAX_FILE = 64 * 1024 ** 2;

/**
 * Installed CLI versions, one immutable dir each under `versions/<version>`. The bundle is a
 * single file of a few MB, so a version is fetched whole instead of patched; a dir is only
 * ever created by rename, so a reader sees a complete version or none.
 */
export class CliStore {
  private readonly versionsDir: string;

  constructor(
    otaRoot: string,
    private readonly fetchImpl: OtaFetch,
  ) {
    this.versionsDir = path.join(otaRoot, 'versions');
  }

  dirOf(version: string) {
    return resolveInside(this.versionsDir, version);
  }

  async readManifest(version: string): Promise<CliManifest | null> {
    try {
      const raw = JSON.parse(
        await readFile(path.join(this.dirOf(version), 'manifest.json'), 'utf8'),
      );
      return cliManifestSchema.parse(raw);
    } catch {
      return null;
    }
  }

  async install(remote: CliManifest): Promise<{ bytes: number; dir: string }> {
    if (!isSafeVersion(remote.version)) throw new Error(`Unsafe version: ${remote.version}`);
    const finalDir = this.dirOf(remote.version);
    if (await this.isIntact(remote)) return { bytes: 0, dir: finalDir };
    const tmpDir = `${finalDir}.tmp`;
    let bytes = 0;
    await rm(tmpDir, { force: true, recursive: true });
    await mkdir(tmpDir, { mode: DIR_MODE, recursive: true });
    try {
      await runPool(
        remote.tree,
        async (file) => {
          if (file.size > MAX_FILE) throw new Error(`CLI file too large: ${file.path}`);
          const res = await this.fetchImpl(`${remote.objectsBaseUrl}/${file.sha256}.zst`);
          if (!res.ok) throw new Error(`CLI object fetch failed (${res.status}): ${file.path}`);
          const raw = Buffer.from(await res.arrayBuffer());
          bytes += raw.byteLength;
          const content = Buffer.from(
            await zstdDecompressAsync(raw, { maxOutputLength: file.size + 1 }),
          );
          if (content.byteLength !== file.size || sha256File(content) !== file.sha256)
            throw new Error(`CLI object integrity mismatch: ${file.path}`);
          const target = resolveInside(tmpDir, file.path);
          await mkdir(path.dirname(target), { mode: DIR_MODE, recursive: true });
          await writeFile(target, content);
        },
        4,
      );
      await writeFile(path.join(tmpDir, 'manifest.json'), JSON.stringify(remote));
      await rm(finalDir, { force: true, recursive: true });
      await rename(tmpDir, finalDir);
      return { bytes, dir: finalDir };
    } catch (error) {
      await rm(tmpDir, { force: true, recursive: true });
      throw error;
    }
  }

  /**
   * Running processes have already read their whole bundle, and every new invocation goes
   * through the entry, which only resolves `current`; so removing any other version is safe.
   */
  async gc(keep: string[]) {
    for (const name of await readDirNames(this.versionsDir)) {
      if (keep.includes(name) && !name.endsWith('.tmp')) continue;
      await rm(path.join(this.versionsDir, name), { force: true, recursive: true });
    }
  }

  private async isIntact(remote: CliManifest) {
    const installed = await this.readManifest(remote.version);
    if (!installed || JSON.stringify(installed) !== JSON.stringify(remote)) return false;
    try {
      for (const file of remote.tree) {
        const content = await readFile(resolveInside(this.dirOf(remote.version), file.path));
        if (sha256File(content) !== file.sha256) return false;
      }
      return true;
    } catch {
      return false;
    }
  }
}
