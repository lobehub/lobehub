import { describe, expect, it } from 'vitest';

import { renderAgentError } from '../replyTemplate';

describe('renderAgentError references', () => {
  it.each([
    ['AgentConcurrencyLimitExceeded', 'C3001', '同时运行的 Agent 太多'],
    ['InsufficientBudgetForAgentRunFee', 'C2004', 'Agent 运行费'],
    ['WorkspaceFrozenByRiskControl', 'C1003', '工作区已被冻结'],
    ['WorkspaceSubscriptionInactive', 'C2005', '工作区订阅已失效'],
    ['DeviceOffline', 'E6006', '无法连接到运行该 Agent 的设备'],
    ['ManagedDeviceUnreachable', 'C6002', '无法启动运行该 Agent 的云端设备'],
    ['ManagedDeviceWakeFailed', 'C6003', '无法启动运行该 Agent 的云端设备'],
    ['ManagedDeviceFundsExhausted', 'C2013', '云端设备时长已用完'],
  ])('names what stopped the run for %s instead of blaming the input', (type, ref, copy) => {
    const output = renderAgentError(type, undefined, 'op-cloud', 'zh-CN');
    expect(output).toContain(copy);
    expect(output).toContain(`错误码: \`${ref}\``);
  });

  it('explains a plan refusal that still carries the numeric 403 type', () => {
    const output = renderAgentError(
      '403',
      'Model "gpt-6-astra" needs a Plus, Pro or Max subscription. Current personal plan: free.',
      'op-plan',
      'zh-CN',
    );
    expect(output).toContain('已达到订阅计划限制');
    expect(output).toContain('错误码: `C2012`');
    expect(output).not.toContain('gpt-6-astra');
  });

  it('quotes the catch-all H number for a CLI Agent failure nothing classified', () => {
    const output = renderAgentError(
      'HeteroAgentRuntimeError',
      'thread-store conflict',
      'op-cli',
      'zh-CN',
      'harness',
    );
    expect(output).toContain('错误码: `H9002`');
    expect(output).toContain('op-cli');
  });
});
