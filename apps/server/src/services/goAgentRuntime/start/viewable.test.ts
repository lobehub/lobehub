import { TRPCError } from '@trpc/server';
import { expect, it, vi } from 'vitest';

import { assertCanViewMessageTargets } from '@/server/routers/lambda/_helpers/conversationResourceGuard';

import { mayViewAnswers } from './viewable';

vi.mock('@/server/routers/lambda/_helpers/conversationResourceGuard', () => ({
  assertCanViewMessageTargets: vi.fn(),
}));

const deps = { db: {} as never, userId: 'user', workspaceId: 'workspace' };
const messages = [
  { id: 'question', role: 'user' },
  { children: [{ id: 'step_1' }, { id: 'step_2' }], id: 'step_1', role: 'assistantGroup' },
  { id: 'answer', role: 'assistant' },
] as never;

it('looks at every message that can have a snapshot', async () => {
  await expect(mayViewAnswers(deps, { messages })).resolves.toBe(true);
  const [[scope, ids]] = vi.mocked(assertCanViewMessageTargets).mock.calls;
  expect(scope).toEqual(deps);
  expect(ids).toEqual(expect.arrayContaining(['step_1', 'step_2', 'answer']));
});

it('is false when one of them may not be seen', async () => {
  vi.mocked(assertCanViewMessageTargets).mockRejectedValueOnce(
    new TRPCError({ code: 'NOT_FOUND' }),
  );
  await expect(mayViewAnswers(deps, { messages })).resolves.toBe(false);
});

it('fails when that cannot be told', async () => {
  vi.mocked(assertCanViewMessageTargets).mockRejectedValueOnce(new Error('no connection'));
  await expect(mayViewAnswers(deps, { messages })).rejects.toThrow('no connection');
});
