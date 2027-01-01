'use client';

import { Button, Center, Empty } from '@lobehub/ui';
import { FileWarningIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import ArticleSketch from '@/components/Skeleton/Sketch/Article';
import SkillViewer from '@/features/SkillViewer';
import {
  type LocalFilePreviewTarget,
  useLocalFilePreview,
  useLocalFilePreviewStore,
} from '@/store/localFilePreview';

export interface ProjectSkillModalContentProps {
  /** Where the skill's `SKILL.md` lives: this machine, or a bound device. */
  target: LocalFilePreviewTarget;
}

/**
 * The `SKILL.md` of a filesystem skill, read through the same cached preview
 * the file viewer uses, so a skill opened before paints at once.
 */
const ProjectSkillModalContent = ({ target }: ProjectSkillModalContentProps) => {
  const { t } = useTranslation(['chat', 'common']);
  const { isLoading, isValidating } = useLocalFilePreviewStore((s) => s.useFetchPreview)(target);
  const refreshPreview = useLocalFilePreviewStore((s) => s.refreshPreview);
  const preview = useLocalFilePreview(target);

  if (preview?.type === 'text')
    return (
      <SkillViewer
        content={preview.content}
        // The canvas reloads only when this changes, and the cached text can be
        // replaced by a newer read while the modal is open.
        entityId={`project-skill:${target.filePath}:${preview.content}`}
      />
    );

  if (isLoading) return <ArticleSketch />;

  return (
    <Center flex={1} gap={12}>
      <Empty description={t('agentSkillModal.loadFailed')} icon={FileWarningIcon} />
      <Button loading={isValidating} onClick={() => void refreshPreview(target)}>
        {t('retry', { ns: 'common' })}
      </Button>
    </Center>
  );
};

export default ProjectSkillModalContent;
