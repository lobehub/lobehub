'use client';

import { Flexbox, Markdown, Text } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import CollapsibleContent from '@/components/CollapsibleContent';

const ORIGINAL_INPUT_MAX_HEIGHT = 200;

interface GoalOriginalInputProps {
  /** What the user typed when creating the goal, as markdown (images and files are links). */
  content: string;
}

/**
 * The user's own words behind the goal — read-only, kept apart from the
 * editable requirement the AI drafted from it, so the original text and its
 * attachments stay reachable after drafting.
 */
const GoalOriginalInput = memo<GoalOriginalInputProps>(({ content }) => {
  const { t } = useTranslation('chat');

  return (
    <Flexbox data-testid="goal-original-input" gap={4} paddingBlock={'4px 0'}>
      <Text fontSize={12} type={'secondary'}>
        {t('goalProcess.originalInput')}
      </Text>
      <CollapsibleContent maxHeight={ORIGINAL_INPUT_MAX_HEIGHT}>
        <Markdown fontSize={14} variant={'chat'}>
          {content}
        </Markdown>
      </CollapsibleContent>
    </Flexbox>
  );
});

GoalOriginalInput.displayName = 'GoalOriginalInput';

export default GoalOriginalInput;
