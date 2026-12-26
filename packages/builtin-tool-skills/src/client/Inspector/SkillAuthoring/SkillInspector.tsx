'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import { SkillsIcon } from '@lobehub/ui/icons';
import { memo, type ReactNode } from 'react';

interface SkillInspectorProps {
  /** The API label, e.g. "Create skill". */
  label: string;
  /** Shimmer the label while arguments stream or the call runs. */
  loading?: boolean;
  /** Trailing metadata such as "v3" or "4 skills". */
  meta?: ReactNode;
  /** The skill the call is about, when known. */
  skillName?: string;
}

/** One header line shared by every skill authoring API: label, skill, metadata. */
export const SkillInspector = memo<SkillInspectorProps>(({ label, loading, meta, skillName }) => (
  <InspectorRow
    active={loading}
    meta={meta}
    subject={skillName}
    subjectIcon={<SkillsIcon size="1em" />}
    title={label}
  />
));

SkillInspector.displayName = 'SkillAuthoringInspector';
