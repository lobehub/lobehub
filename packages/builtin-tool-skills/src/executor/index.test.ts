import type { BuiltinToolContext, ToolAfterCallContext } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { SkillsExecutionRuntime } from '../ExecutionRuntime';
import { SkillsApiName, SkillsIdentifier } from '../types';
import { SkillsExecutor } from './index';

const onSkillWritten = vi.fn();
const written = { agentId: 'agent-1', files: [], id: 'skl_1', name: 'weekly-report', version: 2 };

const serverResult = (over: Partial<ToolAfterCallContext> = {}): ToolAfterCallContext => ({
  agentId: 'run-agent',
  apiName: SkillsApiName.updateSkill,
  identifier: SkillsIdentifier,
  params: { name: 'weekly-report' },
  result: { content: '', state: written, success: true },
  ...over,
});

beforeEach(() => {
  onSkillWritten.mockReset();
  onSkillWritten.mockResolvedValue(undefined);
});

describe('SkillsExecutor skill writes', () => {
  const executor = new SkillsExecutor({} as SkillsExecutionRuntime, { onSkillWritten });

  it.each([SkillsApiName.createSkill, SkillsApiName.updateSkill])(
    'reports the skill %s wrote on the server',
    async (apiName) => {
      await executor.onAfterCall(serverResult({ apiName }));

      expect(onSkillWritten).toHaveBeenCalledExactlyOnceWith({
        agentId: 'agent-1',
        skillId: 'skl_1',
      });
    },
  );

  it("uses the run's agent when the result carries no state", async () => {
    await executor.onAfterCall(serverResult({ result: { content: 'Updated', success: true } }));

    expect(onSkillWritten).toHaveBeenCalledExactlyOnceWith({
      agentId: 'run-agent',
      skillId: undefined,
    });
  });

  it('reports nothing for a failed write or a read', async () => {
    await executor.onAfterCall(serverResult({ result: { content: '', success: false } }));
    await executor.onAfterCall(serverResult({ apiName: SkillsApiName.listSkills }));

    expect(onSkillWritten).not.toHaveBeenCalled();
  });

  it('reports a write made by the client runtime, and a failed refresh keeps its result', async () => {
    onSkillWritten.mockRejectedValue(new Error('offline'));
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const createSkill = vi.fn().mockResolvedValue({ content: 'ok', state: written, success: true });
    const client = new SkillsExecutor({ createSkill } as unknown as SkillsExecutionRuntime, {
      onSkillWritten,
    });

    const result = await client.createSkill(
      {
        body: 'b',
        description: 'd',
        name: 'weekly-report',
        note: 'n',
        summary: 'what changes for you',
      },
      { agentId: 'agent-1', messageId: 'msg-1' } as BuiltinToolContext,
    );

    expect(result).toMatchObject({ state: written, success: true });
    expect(onSkillWritten).toHaveBeenCalledExactlyOnceWith({
      agentId: 'agent-1',
      skillId: 'skl_1',
    });
    await vi.waitFor(() => expect(consoleError).toHaveBeenCalled());
  });
});
