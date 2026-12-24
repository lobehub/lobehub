import { describe, expect, it } from 'vitest';

import { renderAgentError } from '../replyTemplate';

describe('renderAgentError references', () => {
  it.each([
    ['AgentConcurrencyLimitExceeded', 'C3901', '同时运行的 Agent 太多'],
    ['InsufficientBudgetForAgentRunFee', 'C2904', 'Agent 运行费'],
    ['WorkspaceFrozenByRiskControl', 'C1903', '工作区已被冻结'],
    ['WorkspaceSubscriptionInactive', 'C2905', '工作区订阅已失效'],
  ])('names what stopped the run for %s instead of blaming the input', (type, ref, copy) => {
    const output = renderAgentError(type, undefined, 'op-cloud', 'zh-CN');
    expect(output).toContain(copy);
    expect(output).toContain(`错误码: \`${ref}\``);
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
