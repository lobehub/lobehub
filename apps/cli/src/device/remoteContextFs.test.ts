import { type ClientSession, FsFileType } from 'boxide';
import { describe, expect, it, vi } from 'vitest';

import { parseFrontmatterFields, readRemoteAgentFilesViaFs } from './remoteContextFs';

const decoder = new TextDecoder();

describe('parseFrontmatterFields', () => {
  it('parses YAML folded/literal multiline descriptions and quoted colons', () => {
    const raw = `---
name: acceptance
description: >-
  Verify delivery outcomes on the real product:
  capture inspected evidence and publish a report.
disable-model-invocation: false
---
# Body
`;
    expect(parseFrontmatterFields(raw)).toEqual({
      description:
        'Verify delivery outcomes on the real product: capture inspected evidence and publish a report.',
      name: 'acceptance',
    });
  });

  it('does not evaluate a code-language frontmatter block', () => {
    const probe = '__remoteContextFrontmatterProbe';
    delete (globalThis as Record<string, unknown>)[probe];

    const raw = `---js
(globalThis.${probe} = true, { name: 'injected', description: 'injected' })
---
# Body
`;

    expect(parseFrontmatterFields(raw)).toEqual({});
    expect((globalThis as Record<string, unknown>)[probe]).toBeUndefined();
  });

  it('respects disable-model-invocation: true', () => {
    const raw = `---
name: internal
description: |
  Line 1
  Line 2
disable-model-invocation: true
---
`;
    expect(parseFrontmatterFields(raw)).toEqual({
      description: 'Line 1\nLine 2',
      disableModelInvocation: true,
      name: 'internal',
    });
  });
});

describe('readRemoteAgentFilesViaFs cross-OS path handling', () => {
  it('preserves Windows remote paths and walks ancestors using win32 semantics on any host OS', async () => {
    const requestedRoots: string[] = [];
    const mockClient = {
      openFs: vi.fn((opts: { root: Uint8Array }) => {
        const root = decoder.decode(opts.root);
        requestedRoots.push(root);
        const isRepoRoot = root === 'C:\\Users\\Alice\\repo';
        return {
          close: vi.fn(),
          mounted: Promise.resolve({ capabilities: [], maxIoBytes: 65_536, root: { ino: 1n } }),
          request: vi.fn(async (req: { case: string; value: { name?: Uint8Array } }) => {
            if (req.case === 'lookup') {
              const name = req.value.name ? decoder.decode(req.value.name) : '';
              if (isRepoRoot && name === '.git') {
                return { case: 'entry', value: { attr: { ino: 2n, kind: FsFileType.DIRECTORY } } };
              }
            }
            return { case: 'error', value: { errno: 2 } };
          }),
        };
      }),
    } as unknown as ClientSession;

    const result = await readRemoteAgentFilesViaFs(mockClient, 'C:\\Users\\Alice\\repo\\pkg');
    expect(requestedRoots).toEqual(['C:\\Users\\Alice\\repo\\pkg', 'C:\\Users\\Alice\\repo']);
    expect(result.dirs).toEqual(['C:\\Users\\Alice\\repo\\pkg', 'C:\\Users\\Alice\\repo']);
  });
});
