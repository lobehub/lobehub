import { describe, expect, it } from 'vitest';

import { A2uiExecutionRuntime } from './index';

const runtime = new A2uiExecutionRuntime();

describe('A2uiExecutionRuntime.renderUI', () => {
  it('stores a valid card in state and tells the model what it drew', async () => {
    const result = await runtime.renderUI({
      operations: [
        {
          updateComponents: {
            components: [
              { child: 'column', component: 'Card', id: 'root' },
              { children: ['title', 'body'], component: 'Column', id: 'column' },
              { component: 'Text', id: 'title', text: '#### Offsite plan' },
              { component: 'Text', id: 'body', text: 'Hike and a camp dinner' },
            ],
            surfaceId: 'plan',
          },
          version: '1.0',
        },
      ],
    });
    expect(result.success).toBe(true);
    expect(result.state.surface).toMatchObject({ surfaceId: 'plan', title: 'Offsite plan' });
    expect(result.content).toContain('Offsite plan · Hike and a camp dinner');
  });

  it('returns the errors to fix, without state, for an invalid card', async () => {
    const result = await runtime.renderUI({
      operations: [
        {
          updateComponents: { components: [{ component: 'Map', id: 'root' }], surfaceId: 's' },
          version: '1.0',
        },
      ],
    });
    expect(result.success).toBe(false);
    expect(result.state).toBeUndefined();
    expect(result.error.type).toBe('InvalidSurface');
    expect(result.content).toMatch(/Unknown component "Map"/);
  });
});

describe('A2uiExecutionRuntime live surfaces', () => {
  it('returns a clear fallback message when no sandbox delegate is active', async () => {
    const result = await runtime.createLiveSurface({
      operations: [],
      outputSchema: { type: 'object' },
      sandbox: {
        allowedNetworkDomains: [],
        command: ['node', 'fetch.mjs'],
        credentialKeys: [],
        entryFile: 'fetch.mjs',
        files: { 'fetch.mjs': '' },
      },
      title: 'Live Metrics',
    });

    expect(result.success).toBe(false);
    expect(result.content).toMatch(/renderUI/);
  });

  it('returns liveSurfaceId + validated surface state on createLiveSurface success', async () => {
    const delegatedRuntime = new A2uiExecutionRuntime({
      liveSurfaceDelegate: {
        createLiveSurface: async () => ({
          run: {
            createdAt: '2026-12-15T09:00:00.000Z',
            dataHash: 'abc',
            dataModel: { count: '12' },
            id: 'lsr_1',
            scriptHash: 'def',
            status: 'ok',
            surfaceId: 'ls_1',
            trigger: 'initial',
            unchanged: false,
          },
          snapshot: {
            latestOkDataModel: { count: '12' },
            latestOkRun: null,
            latestRun: null,
            runs: [],
            surface: {
              createdAt: '2026-12-15T09:00:00.000Z',
              fallback: 'Weekly PRs: 12',
              id: 'ls_1',
              latestOkRunId: 'lsr_1',
              latestRunId: 'lsr_1',
              operations: [{ createSurface: { surfaceId: 'ls_1' }, version: '1.0' }],
              outputSchema: { type: 'object' },
              sandbox: {
                allowedNetworkDomains: [],
                command: ['node', 'fetch.mjs'],
                credentialKeys: [],
                entryFile: 'fetch.mjs',
                files: { 'fetch.mjs': '' },
                runtime: 'cloud_sandbox',
                scriptHash: 'def',
                timeoutMs: 30_000,
              },
              title: 'Weekly PRs',
              updatedAt: '2026-12-15T09:00:00.000Z',
            },
          },
          success: true,
          surface: {
            createdAt: '2026-12-15T09:00:00.000Z',
            fallback: 'Weekly PRs: 12',
            id: 'ls_1',
            latestOkRunId: 'lsr_1',
            latestRunId: 'lsr_1',
            operations: [{ createSurface: { surfaceId: 'ls_1' }, version: '1.0' }],
            outputSchema: { type: 'object' },
            sandbox: {
              allowedNetworkDomains: [],
              command: ['node', 'fetch.mjs'],
              credentialKeys: [],
              entryFile: 'fetch.mjs',
              files: { 'fetch.mjs': '' },
              runtime: 'cloud_sandbox',
              scriptHash: 'def',
              timeoutMs: 30_000,
            },
            title: 'Weekly PRs',
            updatedAt: '2026-12-15T09:00:00.000Z',
          },
        }),
        repairLiveSurfaceScript: async () => ({
          error: { code: 'SCHEMA_INVALID', message: 'mismatch' },
          logs: { stderr: 'TypeError: bad field', stdout: '' },
          success: false,
        }),
      },
    });

    const created = await delegatedRuntime.createLiveSurface({
      operations: [{ createSurface: { surfaceId: 'ls_1' }, version: '1.0' }],
      outputSchema: { type: 'object' },
      sandbox: {
        allowedNetworkDomains: [],
        command: ['node', 'fetch.mjs'],
        credentialKeys: [],
        entryFile: 'fetch.mjs',
        files: { 'fetch.mjs': '' },
      },
      title: 'Weekly PRs',
    });
    expect(created.success).toBe(true);
    expect(created.state.liveSurfaceId).toBe('ls_1');
    expect(created.state.surface.surfaceId).toBe('ls_1');

    const failedRepair = await delegatedRuntime.repairLiveSurfaceScript({
      sandbox: {
        allowedNetworkDomains: [],
        command: ['node', 'fetch.mjs'],
        credentialKeys: [],
        entryFile: 'fetch.mjs',
        files: { 'fetch.mjs': '' },
      },
      surfaceId: 'ls_1',
    });
    expect(failedRepair.success).toBe(false);
    expect(failedRepair.content).toContain('SCHEMA_INVALID');
    expect(failedRepair.content).toContain('TypeError: bad field');
  });
});
