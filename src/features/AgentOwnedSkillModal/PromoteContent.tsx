'use client';

import type { SkillVisibility } from '@lobechat/types';
import { Button, cssVar, Flexbox, Segmented, Text, toast, useModalContext } from '@lobehub/ui';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { agentOwnedSkillActions } from '@/store/agentOwnedSkill';

export interface PromoteAgentOwnedSkillContentProps {
  agentId: string;
  /** Workspace mode asks who may see the skill; personal mode stores it private. */
  inWorkspace: boolean;
  name: string;
  skillId: string;
}

const PromoteAgentOwnedSkillContent = memo<PromoteAgentOwnedSkillContentProps>(
  ({ agentId, inWorkspace, name, skillId }) => {
    const { t } = useTranslation(['chat', 'common']);
    const { close } = useModalContext();
    const [visibility, setVisibility] = useState<SkillVisibility>('private');
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string>();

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
      } catch (e) {
        // Keep the dialog open so the choice can be retried as-is.
        setError(e instanceof Error ? e.message : t('agentOwnedSkill.promote.error'));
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
          <Button loading={loading} variant={'primary'} onClick={handlePromote}>
            {t('agentOwnedSkill.promote.action')}
          </Button>
        </Flexbox>
      </Flexbox>
    );
  },
);

PromoteAgentOwnedSkillContent.displayName = 'PromoteAgentOwnedSkillContent';

export default PromoteAgentOwnedSkillContent;
