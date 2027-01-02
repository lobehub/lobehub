import type { BuiltinToolManifest } from '@lobechat/types';

import { systemPrompt } from '../systemRole';
import { addApis } from './addApis';
import { mutateApis } from './mutateApis';
import { readApis } from './readApis';

export const MemoryIdentifier = 'builtin-user-memory';

/**
 * The identifier the memory tool shipped under before it was renamed. Persisted
 * tool calls, pending approvals and saved agent configs still carry it, so
 * renders, inspectors, executors, the server runtime and identifier checks
 * accept both while new writes use {@link MemoryIdentifier}.
 */
export const LegacyMemoryIdentifier = 'lobe-user-memory';

/** Whether a tool identifier names the user memory tool, under its current or legacy id. */
export const isMemoryIdentifier = (identifier: unknown): boolean =>
  identifier === MemoryIdentifier || identifier === LegacyMemoryIdentifier;

export const MemoryManifest: BuiltinToolManifest = {
  api: [...readApis, ...addApis, ...mutateApis],
  identifier: MemoryIdentifier,
  meta: {
    avatar: '🧠',
    description:
      'Store and recall user preferences, activities, identities, and contexts across conversations',
    title: 'Memory',
  },
  systemRole: systemPrompt,
  type: 'builtin',
};
