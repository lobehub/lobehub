import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { readMachOUuids, rewriteMachOUuids, uniquifyAppExecutableUuids } from '../machoUuid.mjs';

const LC_SEGMENT_64 = 0x19;
const LC_UUID = 0x1b;

const thinMachO = (uuidByte, { withUuid = true } = {}) => {
  const segment = Buffer.alloc(72);
  segment.writeUInt32LE(LC_SEGMENT_64, 0);
  segment.writeUInt32LE(72, 4);
  const commands = [segment];
  if (withUuid) {
    const uuid = Buffer.alloc(24);
    uuid.writeUInt32LE(LC_UUID, 0);
    uuid.writeUInt32LE(24, 4);
    uuid.fill(uuidByte, 8);
    commands.push(uuid);
  }
  const body = Buffer.concat(commands);
  const header = Buffer.alloc(32);
  header.writeUInt32LE(0xfe_ed_fa_cf, 0);
  header.writeUInt32LE(commands.length, 16);
  header.writeUInt32LE(body.length, 20);
  return Buffer.concat([header, body, Buffer.alloc(64)]);
};

const fatMachO = (slices) => {
  const headerSize = 8 + slices.length * 20;
  const align = 4096;
  let offset = Math.ceil(headerSize / align) * align;
  const header = Buffer.alloc(headerSize);
  header.writeUInt32BE(0xca_fe_ba_be, 0);
  header.writeUInt32BE(slices.length, 4);
  const parts = [];
  slices.forEach((slice, index) => {
    const at = 8 + index * 20;
    header.writeUInt32BE(offset, at + 8);
    header.writeUInt32BE(slice.length, at + 12);
    header.writeUInt32BE(12, at + 16);
    parts.push({ offset, slice });
    offset = Math.ceil((offset + slice.length) / align) * align;
  });
  const out = Buffer.alloc(offset);
  header.copy(out, 0);
  for (const part of parts) part.slice.copy(out, part.offset);
  return out;
};

const ELECTRON_UUID = '4C4C448F-5555-3144-A1AB-F1A26EB65237';

describe('rewriteMachOUuids', () => {
  it('gives a thin binary a new UUID derived from the seed and keeps every other byte', () => {
    const original = thinMachO(0xaa);
    const patched = Buffer.from(original);

    const [change] = rewriteMachOUuids(patched, 'com.example.app');

    expect(change.from).toBe('AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA');
    expect(change.to).not.toBe(change.from);
    expect(readMachOUuids(patched)).toEqual([change.to]);
    const differing = [...patched.keys()].filter((index) => patched[index] !== original[index]);
    expect(Math.min(...differing)).toBeGreaterThanOrEqual(32 + 72 + 8);
    expect(Math.max(...differing)).toBeLessThan(32 + 72 + 24);
  });

  it('is deterministic per seed and differs between seeds', () => {
    const a = Buffer.from(thinMachO(0xaa));
    const b = Buffer.from(thinMachO(0xaa));
    const c = Buffer.from(thinMachO(0xaa));

    rewriteMachOUuids(a, 'com.example.app');
    rewriteMachOUuids(b, 'com.example.app');
    rewriteMachOUuids(c, 'com.other.app');

    expect(readMachOUuids(a)).toEqual(readMachOUuids(b));
    expect(readMachOUuids(a)).not.toEqual(readMachOUuids(c));
  });

  it('writes an RFC 4122 shaped UUID', () => {
    const binary = Buffer.from(thinMachO(0xaa));
    rewriteMachOUuids(binary, 'seed');
    expect(readMachOUuids(binary)[0]).toMatch(
      /^[\dA-F]{8}-[\dA-F]{4}-4[\dA-F]{3}-[89AB][\dA-F]{3}-[\dA-F]{12}$/,
    );
  });

  it('rewrites every slice of a universal binary to a distinct UUID', () => {
    const binary = fatMachO([thinMachO(0x11), thinMachO(0x22)]);

    const changes = rewriteMachOUuids(binary, 'com.example.app');

    expect(changes.map((change) => change.from)).toEqual([
      '11111111-1111-1111-1111-111111111111',
      '22222222-2222-2222-2222-222222222222',
    ]);
    const after = readMachOUuids(binary);
    expect(after).toEqual(changes.map((change) => change.to));
    expect(new Set(after).size).toBe(2);
  });

  it('refuses a binary without LC_UUID, which local network privacy cannot identify', () => {
    expect(() => rewriteMachOUuids(thinMachO(0, { withUuid: false }), 'seed')).toThrow(/LC_UUID/);
  });

  it('refuses data that is not a Mach-O file', () => {
    expect(() => rewriteMachOUuids(Buffer.from('#!/bin/sh\n'), 'seed')).toThrow(/Mach-O/);
  });
});

describe('uniquifyAppExecutableUuids', () => {
  let root;
  afterEach(async () => {
    if (root) await fs.rm(root, { force: true, recursive: true });
  });

  const writeExecutable = async (relative, uuidByte) => {
    const file = path.join(root, relative);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, thinMachO(uuidByte));
  };

  it('rewrites the main executable and the Electron helpers, and leaves other bundles alone', async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'macho-uuid-'));
    const app = 'LobeHub.app';
    await writeExecutable(`${app}/Contents/MacOS/LobeHub`, 0x01);
    await writeExecutable(
      `${app}/Contents/Frameworks/LobeHub Helper.app/Contents/MacOS/LobeHub Helper`,
      0x02,
    );
    await writeExecutable(
      `${app}/Contents/Frameworks/LobeHub Helper (Renderer).app/Contents/MacOS/LobeHub Helper (Renderer)`,
      0x03,
    );
    await writeExecutable(`${app}/Contents/Library/Helpers/Other.app/Contents/MacOS/Other`, 0x04);
    await writeExecutable(`${app}/Contents/Frameworks/Sparkle.framework/Versions/B/Sparkle`, 0x05);

    const changed = await uniquifyAppExecutableUuids(
      path.join(root, app),
      'com.lobehub.lobehub-desktop@2.3.11',
    );

    expect(changed.map((entry) => entry.file).sort()).toEqual([
      'Contents/Frameworks/LobeHub Helper (Renderer).app/Contents/MacOS/LobeHub Helper (Renderer)',
      'Contents/Frameworks/LobeHub Helper.app/Contents/MacOS/LobeHub Helper',
      'Contents/MacOS/LobeHub',
    ]);
    const untouched = await fs.readFile(
      path.join(root, app, 'Contents/Library/Helpers/Other.app/Contents/MacOS/Other'),
    );
    expect(readMachOUuids(untouched)).toEqual(['04040404-0404-0404-0404-040404040404']);
    const main = await fs.readFile(path.join(root, app, 'Contents/MacOS/LobeHub'));
    expect(readMachOUuids(main)[0]).not.toBe(ELECTRON_UUID);
    expect(readMachOUuids(main)).toEqual([
      changed.find((e) => e.file === 'Contents/MacOS/LobeHub').changes[0].to,
    ]);
  });
});
