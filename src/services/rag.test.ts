import { expect, it, vi } from 'vitest';

import { lambdaClient } from '@/libs/trpc/client';

import { ragService } from './rag';

vi.mock('@/libs/trpc/client', () => ({
  lambdaClient: { document: { parseFileContent: { mutate: vi.fn() } } },
}));

it('marks only automatic knowledge parses as non-destructive', async () => {
  await ragService.parseKnowledgeFile('attached');
  await ragService.parseFileContent('uploaded');

  expect(vi.mocked(lambdaClient.document.parseFileContent.mutate).mock.calls).toEqual([
    [{ automatic: true, id: 'attached' }],
    [{ id: 'uploaded', skipExist: undefined }],
  ]);
});
