import { describe, expect, it } from 'vitest';

import { parseServiceState, queryRemoteControlService } from '../remoteControlService';

const query = (state: string) => `
SERVICE_NAME: LobeHubRemoteControl
        TYPE               : 10  WIN32_OWN_PROCESS
        STATE              : ${state}
        WIN32_EXIT_CODE    : 0  (0x0)
`;

describe('parseServiceState', () => {
  it('reads the state code, whatever language Windows speaks', () => {
    expect(parseServiceState(query('4  RUNNING'), 0)).toBe('running');
    expect(parseServiceState(query('2  START_PENDING'), 0)).toBe('running');
    expect(parseServiceState(query('1  STOPPED'), 0)).toBe('stopped');
    expect(parseServiceState(query('3  STOP_PENDING'), 0)).toBe('stopped');
  });

  it('knows a service that is not installed by its error number', () => {
    expect(
      parseServiceState(
        '[SC] EnumQueryServicesStatus:OpenService 失败 1060:\r\n\r\n指定的服务未安装。',
        1060,
      ),
    ).toBe('missing');
    expect(parseServiceState('[SC] EnumQueryServicesStatus:OpenService FAILED 1060:', 1060)).toBe(
      'missing',
    );
  });
});

describe('queryRemoteControlService', () => {
  it('asks sc.exe about the service by name', async () => {
    const calls: string[][] = [];
    const state = await queryRemoteControlService(async (file, args) => {
      calls.push([file, ...args]);
      return { exitCode: 0, output: query('4  RUNNING') };
    });

    expect(calls).toEqual([['sc.exe', 'query', 'LobeHubRemoteControl']]);
    expect(state).toBe('running');
  });
});
