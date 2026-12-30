import { expect, it, vi } from 'vitest';

import { persistSelectedContext } from './persistSelectedContext';

it('persists explicit selections once and keeps an existing persisted body on regeneration', async () => {
  const message = {
    id: 'u1',
    role: 'user',
    content: 'review',
    metadata: { selectedSkillIds: ['review'], selectedToolIds: ['search'] },
  };
  const update = vi.fn(async () => ({ success: true }));
  const options = {
    message,
    update,
    skills: [{ content: 'EXACT SKILL', description: '', identifier: 'review', name: 'Review' }],
    manifests: [
      {
        api: [],
        identifier: 'search',
        meta: {},
        systemRole: 'EXACT TOOL',
        type: 'builtin' as const,
      },
    ],
  };
  await persistSelectedContext(options);
  expect(message.content.match(/EXACT SKILL/g)).toHaveLength(1);
  expect(message.content.match(/EXACT TOOL/g)).toHaveLength(1);
  await persistSelectedContext({
    ...options,
    skills: [{ content: 'CHANGED', description: '', identifier: 'review', name: 'Review' }],
  });
  expect(update).toHaveBeenCalledTimes(1);
  expect(message.content).not.toContain('CHANGED');
});

it('does not update the in-memory input or dispatch after a failed persistence', async () => {
  const message = {
    id: 'u1',
    role: 'user',
    content: 'review',
    metadata: { selectedSkillIds: ['review'] },
  };
  await expect(
    persistSelectedContext({
      message,
      update: async () => ({ success: false }),
      skills: [{ content: 'body', description: '', identifier: 'review', name: 'Review' }],
    }),
  ).rejects.toThrow();
  expect(message.content).toBe('review');
});
