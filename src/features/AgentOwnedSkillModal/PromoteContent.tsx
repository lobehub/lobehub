'use client';

import type { SkillVisibility } from '@lobechat/types';
import { Button, cssVar, Flexbox, Segmented, Text, toast, useModalContext } from '@lobehub/ui';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { agentOwnedSkillActions } from '@/store/agentOwnedSkill';

/** TRPC error code of a failed promote, when the server sent one. */
const errorCode = (error: unknown) => (error as { data?: { code?: string } })?.data?.code;

export interface PromoteAgentOwnedSkillContentProps {
  agentId: string;
  /** Workspace mode asks who may see the skill; personal mode stores it private. */
  inWorkspace: boolean;
  name: string;
  /** Runs once the skill has moved to the library. */
  onPromoted?: () => void;
  skillId: string;
}

const PromoteAgentOwnedSkillContent = memo<PromoteAgentOwnedSkillContentProps>(
  ({ agentId, inWorkspace, name, onPromoted, skillId }) => {
    const { t } = useTranslation(['chat', 'common']);
    const { close } = useModalContext();
    const [visibility, setVisibility] = useState<SkillVisibility>('private');
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string>();
    // The server refused this user on this agent: retrying cannot succeed.
    const [forbidden, setForbidden] = useState(false);

    const handlePromote = async () => {
      setLoading(true);
      setError(undefined);
      try {
        await agentOwnedSkillActions.promoteSkill({
          agentId,
          skillId,
          visibility: inWorkspace ? visibility : 'private',
        });
        toast.success(t('agentOwnedSkill.promote.success', { name }));
        close();
        onPromoted?.();
      } catch (e) {
        // Keep the dialog open so the choice can be retried as-is.
        const code = errorCode(e);
        if (code === 'FORBIDDEN') {
          setForbidden(true);
          setError(t('agentOwnedSkill.promote.forbidden'));
        } else if (code === 'CONFLICT') {
          setError(t('agentOwnedSkill.promote.nameTaken'));
        } else {
          setError(e instanceof Error ? e.message : t('agentOwnedSkill.promote.error'));
        }
      } finally {
        setLoading(false);
      }
    };

    return (
      <Flexbox gap={16}>
        <Text type={'secondary'}>{t('agentOwnedSkill.promote.content', { name })}</Text>
        {inWorkspace && (
          <Flexbox gap={6}>
            <Text>{t('agentOwnedSkill.promote.visibility.label')}</Text>
            <Segmented
              block
              disabled={loading}
              value={visibility}
              options={[
                { label: t('agentOwnedSkill.promote.visibility.private'), value: 'private' },
                { label: t('agentOwnedSkill.promote.visibility.public'), value: 'public' },
              ]}
              onChange={(value) => setVisibility(value as SkillVisibility)}
            />
            <Text fontSize={12} type={'secondary'}>
              {t(
                visibility === 'public'
                  ? 'agentOwnedSkill.promote.visibility.publicHint'
                  : 'agentOwnedSkill.promote.visibility.privateHint',
              )}
            </Text>
          </Flexbox>
        )}
        {error && <Text style={{ color: cssVar.colorError, fontSize: 12 }}>{error}</Text>}
        <Flexbox horizontal gap={8} justify={'flex-end'}>
          <Button disabled={loading} onClick={close}>
            {t('cancel', { ns: 'common' })}
          </Button>
          <Button
            disabled={forbidden}
            loading={loading}
            variant={'primary'}
            onClick={handlePromote}
          >
            {t('agentOwnedSkill.promote.action')}
          </Button>
        </Flexbox>
      </Flexbox>
    );
  },
);

PromoteAgentOwnedSkillContent.displayName = 'PromoteAgentOwnedSkillContent';

export default PromoteAgentOwnedSkillContent;
