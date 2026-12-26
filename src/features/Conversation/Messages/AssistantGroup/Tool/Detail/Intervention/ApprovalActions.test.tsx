/**
 * @vitest-environment happy-dom
 */
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import ApprovalActions from './ApprovalActions';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}));

vi.mock('../../../../../store', () => ({
  useConversationStore: (selector: (s: unknown) => unknown) => selector({ context: {} }),
}));

vi.mock('../../../../../hooks/useConversationResourceAccess', () => ({
  useConversationResourceAccess: () => ({ canUseResource: true }),
}));

const REMEMBER = 'tool.intervention.optionApproveRemember';
const AUTO_RUN = 'tool.intervention.switchToAutoRun';

const show = (identifier: string, apiName: string) =>
  render(
    <ApprovalActions
      apiName={apiName}
      approvalMode="manual"
      identifier={identifier}
      messageId="msg-1"
      toolArgs={{ id: 'kb-1' }}
      toolCallId="call-1"
    />,
  );

afterEach(cleanup);

describe('ApprovalActions', () => {
  // The documents tool has this API only in runs where it covers the knowledge
  // bases, so its static manifest does not list it.
  it.each(['builtin-knowledge-base', 'lobe-agent-documents'])(
    'offers no way to skip the next approval of a knowledge base deletion by %s',
    (identifier) => {
      show(identifier, 'deleteKnowledgeBase');

      expect(screen.getByText('tool.intervention.optionApprove')).toBeTruthy();
      expect(screen.queryByText(REMEMBER)).toBeNull();
      expect(screen.queryByText(AUTO_RUN)).toBeNull();
    },
  );

  it('offers both for a call that may be remembered', () => {
    show('builtin-skill-store', 'importSkill');

    expect(screen.getByText(REMEMBER)).toBeTruthy();
    expect(screen.getByText(AUTO_RUN)).toBeTruthy();
  });
});
